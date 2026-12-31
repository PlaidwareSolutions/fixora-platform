import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_INVALID_RESPONSE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { latestClosedCallRead, readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { FollowUp } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  type TestApplication as CommerceApplication,
  approveChange,
  clockWasAhead,
  composeFor,
  followUpOf,
  keptByOldVersion,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  sweepLater,
  usd,
} from './application.test-support.js';
import { unsettledHoldsOf } from './several-holds.js';

/**
 * G-COM-005-44: a first hold, a new hold in place of another, a charge or a release that the provider answered with
 * "pending" and never reported on. A person asks what became of it, by the provider's own number; what that
 * settles, a person confirms. A charge and a release are read by the same hold, so what an answer means goes by the
 * request.
 */
const WINDOW = 23 * 3_600;
const RAISED = usd(15_000n);
const AT = new Date('2026-11-27T09:59:58.000Z');

type Operation = 'authorize' | 'replaceAuthorization' | 'capture' | 'releaseAuthorization';

interface Asked {
  readonly operation: Operation;
  readonly job: Job;
  readonly id: string;
  readonly amount: Money;
  /** The hold of the request: the one that it made, is charged on, or frees. */
  readonly hold: string;
  /** The hold before the new one. */
  readonly earlier: string | null;
  readonly ask: FollowUp;
}

describe('a hold, a charge or a release that the provider answered with "pending"', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    // more approved work is held with a new hold, as in every environment today
    // a provider of its own per test: the regular check frees the holds of every payment of its provider
    fake = createScriptedPaymentProvider({
      provider: `test-${randomUUID().slice(0, 8)}`,
      raisesHolds: false,
    });
    app = composeFor(db(), world, fake.providers);
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const rows = <R>(sql: string, params: readonly unknown[]): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const stateOf = async (id: string) =>
    (await rows<{ state: string }>('SELECT state FROM commerce.payments WHERE id = $1', [id]))[0]
      ?.state;
  const resolutionOf = async (of: Asked) =>
    (
      await inTx((tx) =>
        runtimeFor(db(), world, fake.providers).intents.loadIntent(tx, of.ask.operationId),
      )
    )?.resolution;
  const captured = async (id: string) =>
    (
      await rows<{ amount: string }>(
        'SELECT amount_minor::text AS amount FROM commerce.payment_captures WHERE payment_id = $1',
        [id],
      )
    ).map((one) => BigInt(one.amount));
  const openItems = async (id: string) =>
    (await paymentOf(id)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind)
      .sort();
  /** What the record of a confirmation says that the provider had shown of the hold. */
  const auditedAs = async (id: string) =>
    [
      ...(await readAuditEvents(db(), { actorId: OTHER_STAFF })),
      ...(await readAuditEvents(db(), { actorId: STAFF })),
    ]
      .filter((row) => row.resource_id === id && row.action === 'payment.reconcile.confirm')
      .map((row) => (row.after_summary as Record<string, unknown> | null)?.hold_shown);
  const refusalOf = async (act: Promise<unknown>) => (await appRejection(act)).details;
  const answered = (status: 'SUCCEEDED' | 'PENDING', reference: string, amount: Money) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const later = (seconds = 1) => {
    world.now = new Date(world.now.getTime() + seconds * 1_000);
  };

  async function newPayment(job: Job): Promise<string> {
    const created = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return created.data.payment.id;
  }
  const versionOf = async (id: string) => (await paymentOf(id)).version;
  const askHold = async (job: Job, id: string) => {
    const expectedVersion = await versionOf(id);
    return followUpOf(
      await inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: id,
          expectedVersion,
          paymentMethodReference: 'pm_test_1',
        }),
      ),
    );
  };
  const askNewHold = async (job: Job, id: string) => {
    const expectedVersion = await versionOf(id);
    return followUpOf(
      await inTx((tx) =>
        app.commands.adjustAuthorization(tx, {
          actor: person(job.payerUserId),
          paymentId: id,
          expectedVersion,
          scopeVersionId: world.scopes.get(job.workOrderId)?.current?.scopeVersionId,
        }),
      ),
    );
  };
  const askCharge = async (id: string) => {
    const expectedVersion = await versionOf(id);
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: id,
          expectedVersion,
          reason: 'the work is done',
        }),
      ),
    );
  };
  const cancelJob = (job: Job) => {
    const scope = world.scopes.get(job.workOrderId);
    if (scope === undefined) throw new Error('no job');
    world.scopes.set(job.workOrderId, {
      ...scope,
      workOrderState: 'CANCELLED',
      workStart: 'NOT_STARTED',
    });
  };
  /** The regular check: it asks for the release of the hold of an ended job, and of a replaced hold, and sends it. */
  const checkHolds = () => app.jobs.releaseHolds({ now: world.now });
  const releaseOf = async (id: string, command: string) => {
    const [found] = await rows<{ operation_id: string }>(
      'SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1 AND command = $2',
      [id, command],
    );
    if (found === undefined) throw new Error(`no ${command}`);
    return found.operation_id;
  };

  /** A request that the provider took and answered with "pending"; no answer can come any more. */
  async function pending(operation: Operation | 'freeReplaced'): Promise<Asked> {
    const job = seedJob(world);
    const first = `pi_${randomUUID().slice(0, 12)}`;
    const second = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const id = await newPayment(job);
    let ask = await askHold(job, id);
    let of: Omit<Asked, 'ask'>;
    if (operation === 'authorize') {
      of = { operation, job, id, amount: job.price, hold: first, earlier: null };
    } else {
      fake.scripts.authorize.script(answered('SUCCEEDED', first, job.price));
      await app.providerCalls.advance(ask);
      later();
      of = {
        operation: operation === 'freeReplaced' ? 'releaseAuthorization' : operation,
        job,
        id,
        amount: job.price,
        hold: first,
        earlier: null,
      };
      if (operation === 'capture') ask = await askCharge(id);
      if (operation === 'replaceAuthorization' || operation === 'freeReplaced') {
        approveChange(world, job, RAISED);
        ask = await askNewHold(job, id);
        if (operation === 'replaceAuthorization') {
          of = { ...of, amount: RAISED, hold: second, earlier: first };
        } else {
          fake.scripts.replaceAuthorization.script(answered('SUCCEEDED', second, RAISED));
          await app.providerCalls.advance(ask);
          later();
        }
      }
    }
    fake.scripts[of.operation].script(answered('PENDING', of.hold, of.amount));
    if (of.operation === 'releaseAuthorization') {
      if (operation === 'releaseAuthorization') cancelJob(job);
      await checkHolds();
      const command = operation === 'freeReplaced' ? 'ReleaseReplacedHold' : 'ReleaseAuthorization';
      ask = { ...ask, operationId: await releaseOf(id, command), read: false };
    } else {
      expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'WAITING' });
    }
    expect(fake.scripts[of.operation].callCount).toBeGreaterThan(0);
    await inTx((tx) => ageTestPaymentCall(tx, ask.operationId, WINDOW + 1));
    later();
    return { ...of, ask };
  }

  // what the provider shows of a hold when it is asked about a charge of it
  const stands = (amount: Money, raisedBy?: string) =>
    succeed({
      found: false as const,
      holdStands: true as const,
      heldAmount: amount,
      ...(raisedBy === undefined ? {} : { raisedBy }),
    });
  const shown = (
    of: Asked,
    status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
    amount: Money | null = null,
    subject: 'CAPTURE' | 'AUTHORIZATION' = 'CAPTURE',
  ) =>
    succeed({
      found: true as const,
      subject,
      status,
      providerReference: of.hold,
      amount,
      occurredAt: AT,
    });
  const cancelled = (of: Asked) => [shown(of, 'DECLINED')];
  /** Neither charged nor held nor cancelled, and the hold itself says that it was never completed. */
  const unfinished = (of: Asked) => [
    succeed({ found: false as const }),
    shown(of, 'DECLINED', null, 'AUTHORIZATION'),
  ];
  const charged = (of: Asked, amount = of.amount) => [shown(of, 'SUCCEEDED', amount)];

  async function decide(
    of: Asked,
    action: 'READ' | 'CONFIRM' | 'SEND_AGAIN',
    actor: string,
    providerReadId?: string | null,
  ) {
    const expectedVersion = await versionOf(of.id);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action,
        reason: 'what became of it',
        expectedVersion,
        ...(providerReadId === undefined || providerReadId === null ? {} : { providerReadId }),
      }),
    );
  }
  /** One person's question, answered in this order. Every answer is used, and nothing that moves money is sent. */
  async function look(of: Asked, shows: readonly unknown[], actor = STAFF) {
    const moves = () =>
      (['authorize', 'replaceAuthorization', 'capture', 'releaseAuthorization'] as const).map(
        (name) => fake.scripts[name].callCount,
      );
    const sent = moves();
    const before = fake.scripts.getPaymentStatus.callCount;
    fake.scripts.getPaymentStatus.script(...(shows as never[]));
    const outcome = await app.providerCalls.advance(followUpOf(await decide(of, 'READ', actor)), {
      resolverUserId: actor,
    });
    expect(moves()).toEqual(sent);
    expect(fake.scripts.getPaymentStatus.callCount - before).toBe(shows.length);
    later();
    return outcome;
  }
  const latestRead = (of: Asked) => inTx((tx) => latestClosedCallRead(tx, of.ask.operationId));
  const confirm = async (of: Asked, actor = OTHER_STAFF) =>
    decide(of, 'CONFIRM', actor, (await latestRead(of))?.id);

  async function report(data: Omit<Parameters<typeof paymentWebhookData>[0], 'occurredAt'>) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({ ...data, occurredAt: AT }),
    );
    await inTx(async (tx) => {
      await app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      );
    });
    later();
  }
  const SUBJECT = {
    authorize: 'AUTHORIZATION',
    replaceAuthorization: 'AUTHORIZATION_REPLACEMENT',
    capture: 'CAPTURE',
    releaseAuthorization: 'AUTHORIZATION_RELEASE',
  } as const;
  const reported = (of: Asked, outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED') =>
    report({
      subject: SUBJECT[of.operation],
      outcome,
      providerReference: of.hold,
      amount: outcome === 'CONFIRMED' ? of.amount : null,
      operationId: of.ask.operationId,
    });
  const chargeReported = (of: Asked) =>
    report({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: of.hold,
      amount: of.amount,
    } as never);
  const disputeReported = (of: Asked) =>
    report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      dispute: { stage: 'OPENED', disputedReference: of.hold },
      amount: of.amount,
    } as never);

  /** A report that names only the hold: somebody acted at the provider by hand, or the request's key is missing. */
  const keyless = (of: Asked, what: 'made' | 'cancelled' | 'failed') =>
    report({
      subject: 'AUTHORIZATION',
      outcome: what === 'failed' ? 'DECLINED' : 'CONFIRMED',
      providerReference: of.hold,
      // somebody cancelled it: the report names no amount, so that no rule applies it
      amount: what === 'made' ? of.amount : null,
    });

  const HOLDS = ['authorize', 'replaceAuthorization'] as const;
  const ALL = [...HOLDS, 'capture', 'releaseAuthorization'] as const;

  describe.each(HOLDS)('%s', (operation) => {
    const waiting = operation === 'authorize' ? 'AUTHORIZATION_PENDING' : 'AUTHORIZED';

    test('it was made: one person confirms that, once, and the late report changes nothing', async () => {
      const of = await pending(operation);
      expect(await look(of, [stands(of.amount)])).toMatchObject({
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      // asked by the provider's own number of the hold
      expect(fake.sentInputs('getPaymentStatus').at(-1)).toEqual({
        subject: 'CAPTURE',
        providerReference: of.hold,
      });
      // kept as a value of its own: "succeeded" would say that the hold was charged
      expect(await latestRead(of)).toMatchObject({
        finding: 'NOTHING',
        ofHold: 'HELD',
        holdShown: 'MADE',
      });
      expect(await stateOf(of.id)).toBe(waiting);
      const both = await Promise.allSettled([confirm(of), confirm(of, STAFF)]);
      expect(both.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
      const after = await paymentOf(of.id);
      expect(after.state).toBe('AUTHORIZED');
      expect(after.authorizations.map((a) => a.amount.amount_minor)).toEqual(
        [...(of.earlier === null ? [] : [of.job.price]), of.amount].map((m) =>
          Number(m.amountMinor),
        ),
      );
      expect(await resolutionOf(of)).toBe('APPLIED');
      expect(await auditedAs(of.id)).toEqual(['MADE']);
      expect(await openItems(of.id)).toEqual([]);
      await reported(of);
      expect((await paymentOf(of.id)).version).toBe(after.version);
      expect(await openItems(of.id)).toEqual([]);
    });

    test('made, and the work is done: one charge, of that hold, and an earlier one is freed once', async () => {
      const of = await pending(operation);
      await look(of, [stands(of.amount)]);
      await confirm(of);
      fake.scripts.releaseAuthorization.script(
        succeed({
          status: 'SUCCEEDED' as const,
          providerReference: of.earlier ?? '',
          amount: of.job.price,
          occurredAt: AT,
          holdAlreadyEnded: false,
        } as never),
      );
      await checkHolds();
      await checkHolds();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(of.earlier === null ? 0 : 1);
      if (of.earlier !== null) {
        expect(fake.sentInputs('releaseAuthorization')[0]).toMatchObject({
          authorizationReference: of.earlier,
        });
      }
      fake.scripts.capture.script(answered('SUCCEEDED', of.hold, of.amount));
      await app.providerCalls.advance(await askCharge(of.id));
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(fake.sentInputs('capture')[0]).toMatchObject({ authorizationReference: of.hold });
      expect(await captured(of.id)).toEqual([of.amount.amountMinor]);
    });

    test('made, and the job was cancelled meanwhile: the regular check frees it at once', async () => {
      const of = await pending(operation);
      cancelJob(of.job);
      await checkHolds();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      await look(of, [stands(of.amount)]);
      await confirm(of);
      const freed = (reference: string, amount: Money) =>
        succeed({
          status: 'SUCCEEDED' as const,
          providerReference: reference,
          amount,
          occurredAt: AT,
          holdAlreadyEnded: false,
        } as never);
      fake.scripts.releaseAuthorization.script(
        ...(of.earlier === null ? [] : [freed(of.earlier, of.job.price)]),
        freed(of.hold, of.amount),
      );
      await checkHolds();
      await checkHolds();
      expect(
        fake
          .sentInputs('releaseAuthorization')
          .map((input) => (input as { authorizationReference: string }).authorizationReference)
          .sort(),
      ).toEqual([of.hold, ...(of.earlier === null ? [] : [of.earlier])].sort());
      expect(await stateOf(of.id)).toBe('VOIDED');
    });

    test('made, and its time has run out when a person confirms it: it is recorded with its real age and goes on as every old hold', async () => {
      const of = await pending(operation);
      later(8 * 24 * 3_600);
      await look(of, [stands(of.amount)]);
      await confirm(of);
      const { authorizations } = await paymentOf(of.id);
      expect(authorizations.at(-1)?.amount.amount_minor).toBe(Number(of.amount.amountMinor));
      const held = await rows<{ since_request: boolean }>(
        `SELECT a.authorized_at = i.asked_at AS since_request FROM commerce.payment_authorizations a
           JOIN commerce.provider_call_intents i ON i.operation_id = $2
          WHERE a.payment_id = $1 ORDER BY a.sequence_number DESC LIMIT 1`,
        [of.id, of.ask.operationId],
      );
      // since it was asked for, never since the look: it would seem chargeable for a week more
      expect(held[0]?.since_request).toBe(true);
      const { payment } = await app.queries.getPaymentStatus(
        { kind: 'payer', userId: of.job.payerUserId },
        of.job.workOrderId,
      );
      // the homeowner is asked for a new hold, or the job's end frees this one
      expect(payment?.hold_replacement).toMatchObject({ standing: 'NEEDED' });
      cancelJob(of.job);
      fake.scripts.releaseAuthorization.script(
        ...[...(of.earlier === null ? [] : [of.earlier]), of.hold].map((reference) =>
          succeed({
            status: 'SUCCEEDED' as const,
            providerReference: reference,
            amount: reference === of.hold ? of.amount : of.job.price,
            occurredAt: AT,
            holdAlreadyEnded: true,
          } as never),
        ),
      );
      await checkHolds();
      await checkHolds();
      expect(await stateOf(of.id)).toBe('VOIDED');
    });

    test.each([
      ['cancelled', cancelled, 'CANCELED'],
      ['never completed', unfinished, 'UNFINISHED'],
    ] as const)('%s: a person confirms that there is no hold', async (_name, shows, kept) => {
      const of = await pending(operation);
      expect(await look(of, shows(of))).toMatchObject({
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      expect(await latestRead(of)).toMatchObject({ finding: 'DECLINED', holdShown: kept });
      const request = (await paymentOf(of.id)).intents.find(
        (i) => i.operation_id === of.ask.operationId,
      );
      expect(request?.provider_read).toMatchObject({ found: 'DECLINED', hold_shown: kept });
      await confirm(of);
      expect(await auditedAs(of.id)).toEqual([kept]);
      expect(await openItems(of.id)).toEqual([]);
      if (operation === 'authorize') {
        // the homeowner enters a card again, and nothing of the old payment is in the way
        expect(await stateOf(of.id)).toBe('AUTH_FAILED');
        const next = await newPayment(of.job);
        fake.scripts.authorize.script(answered('SUCCEEDED', 'pi_next', of.job.price));
        await app.providerCalls.advance(await askHold(of.job, next));
        expect(await stateOf(next)).toBe('AUTHORIZED');
      } else {
        // the payment stands on the earlier hold, and a new one can be asked for again
        const payment = await paymentOf(of.id);
        expect(payment.state).toBe('AUTHORIZED');
        expect(payment.authorizations).toHaveLength(1);
        fake.scripts.replaceAuthorization.script(answered('SUCCEEDED', 'pi_next', RAISED));
        await app.providerCalls.advance(await askNewHold(of.job, of.id));
        expect((await paymentOf(of.id)).authorizations).toHaveLength(2);
      }
    });

    test('"not held" was confirmed, and a report that names only the hold tells of it: the payment gets one item', async () => {
      const of = await pending(operation);
      await look(of, unfinished(of));
      await confirm(of);
      await keyless(of, 'made');
      expect(await openItems(of.id)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      await keyless(of, 'made');
      expect(await openItems(of.id)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect((await paymentOf(of.id)).authorizations).toHaveLength(of.earlier === null ? 0 : 1);
    });

    test('"not held" was confirmed, and the hold is reported all the same: a person is told', async () => {
      const of = await pending(operation);
      await look(of, unfinished(of));
      await confirm(of);
      expect(await openItems(of.id)).toEqual([]);
      await reported(of);
      expect(await openItems(of.id)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      // the same report again shares the item
      await reported(of);
      expect(await openItems(of.id)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    });

    // whatever became of the one hold then says nothing about the other
    test.each(['CONFIRMED', 'DECLINED'] as const)(
      'another hold is reported as %s for this request: the read of this one settles nothing',
      async (outcome) => {
        const of = await pending(operation);
        await look(of, [stands(of.amount)]);
        const other = { ...of, hold: `pi_${randomUUID().slice(0, 12)}` };
        await reported(other, outcome);
        expect(await refusalOf(confirm(of))).toBeDefined();
        const after = await paymentOf(of.id);
        expect(after.authorizations.map((a) => a.amount.amount_minor)).not.toContain(
          operation === 'authorize' ? Number(of.amount.amountMinor) : Number(RAISED.amountMinor),
        );
        expect((await openItems(of.id)).length).toBeGreaterThan(0);
      },
    );

    test.each([
      ['another amount', () => [stands(usd(1n))]],
      ['the amount, and names a raise', (of: Asked) => [stands(of.amount, randomUUID())]],
      [
        'nothing at all',
        () => [succeed({ found: false as const }), succeed({ found: false as const })],
      ],
      ['that it is still pending', (of: Asked) => [shown(of, 'PENDING')]],
      [
        'an answer nobody can read',
        () => [
          scriptedFailure(PROVIDER_INVALID_RESPONSE, 'getPaymentStatus', fake.providers.provider),
        ],
      ],
    ] as const)(
      'the provider shows %s: nothing is settled, and nothing is sent',
      async (_name, shows) => {
        const of = await pending(operation);
        await look(of, (shows as (one: Asked) => readonly unknown[])(of));
        expect(await latestRead(of)).toMatchObject({ finding: 'NOTHING', holdShown: null });
        expect(await refusalOf(confirm(of))).toMatchObject({ reason: 'NOTHING_TO_CONFIRM' });
        expect(await refusalOf(decide(of, 'SEND_AGAIN', STAFF))).toBeDefined();
        expect(await stateOf(of.id)).toBe(waiting);
        expect(await resolutionOf(of)).toBeNull();
      },
    );

    test('it was charged, which Fixora never asked for: two people record that, never "held"', async () => {
      const of = await pending(operation);
      await look(of, charged(of));
      expect(await latestRead(of)).toMatchObject({ ofHold: 'CHARGED', holdShown: null });
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      await confirm(of);
      const after = await paymentOf(of.id);
      expect(after.state).toBe('CAPTURED');
      expect(await captured(of.id)).toEqual([of.amount.amountMinor]);
    });
  });

  describe('between the read and the confirmation', () => {
    test.each(HOLDS)('%s: a report that it failed', async (operation) => {
      const of = await pending(operation);
      await look(of, [stands(of.amount)]);
      await reported(of, 'DECLINED');
      const before = (await paymentOf(of.id)).authorizations.length;
      expect(await refusalOf(confirm(of))).toBeDefined();
      expect((await paymentOf(of.id)).authorizations).toHaveLength(before);
    });

    test.each(HOLDS)('%s: a report that it was made settles it, once', async (operation) => {
      const of = await pending(operation);
      await look(of, [stands(of.amount)]);
      await reported(of);
      expect(await stateOf(of.id)).toBe('AUTHORIZED');
      const before = (await paymentOf(of.id)).authorizations.length;
      expect(await refusalOf(confirm(of))).toBeDefined();
      expect((await paymentOf(of.id)).authorizations).toHaveLength(before);
    });

    test.each(
      HOLDS.flatMap((operation) =>
        (
          [
            ['made', (of: Asked) => [stands(of.amount)]],
            ['cancelled', cancelled],
          ] as const
        ).flatMap(([what, shows]) =>
          (
            [
              ['a charge', chargeReported],
              ['a dispute', disputeReported],
            ] as const
          ).map(([news, tell]) => [operation, what, news, shows, tell] as const),
        ),
      ),
    )(
      '%s, read as %s: %s of it is reported, so nobody confirms the read',
      async (operation, _what, _news, shows, tell) => {
        const of = await pending(operation);
        await look(of, shows(of));
        const before = await stateOf(of.id);
        await tell(of);
        expect(await refusalOf(confirm(of))).toMatchObject({ reason: 'CHARGE_REPORTED' });
        expect(await stateOf(of.id)).toBe(before);
      },
    );

    test.each([
      ['authorize', 'made', 'cancelled', 'REFUSED'],
      ['authorize', 'made', 'failed', 'REFUSED'],
      // a first hold is found by its name, so the report itself records it
      ['authorize', 'made', 'made', 'REFUSED'],
      ['authorize', 'not held', 'cancelled', 'CONFIRMED'],
      ['authorize', 'not held', 'failed', 'REFUSED'],
      ['authorize', 'not held', 'made', 'REFUSED'],
      ['replaceAuthorization', 'made', 'cancelled', 'REFUSED'],
      ['replaceAuthorization', 'made', 'failed', 'REFUSED'],
      ['replaceAuthorization', 'made', 'made', 'CONFIRMED'],
      ['replaceAuthorization', 'not held', 'cancelled', 'CONFIRMED'],
      ['replaceAuthorization', 'not held', 'failed', 'CONFIRMED'],
      ['replaceAuthorization', 'not held', 'made', 'REFUSED'],
    ] as const)(
      '%s, seen as %s, and a report that names only the hold says %s: %s',
      async (operation, seen, said, ends) => {
        const of = await pending(operation);
        await look(of, seen === 'made' ? [stands(of.amount)] : unfinished(of));
        await keyless(of, said);
        const before = await paymentOf(of.id);
        if (ends === 'CONFIRMED') {
          await confirm(of);
          const holds = (of.earlier === null ? 0 : 1) + (seen === 'made' ? 1 : 0);
          expect((await paymentOf(of.id)).authorizations).toHaveLength(holds);
          return;
        }
        const why = await refusalOf(confirm(of));
        if (operation === 'replaceAuthorization' || (seen === 'made' && said === 'cancelled')) {
          expect(why).toEqual({ reason: 'REPORT_DISAGREES' });
        }
        const after = await paymentOf(of.id);
        expect(after).toMatchObject({ state: before.state, version: before.version });
        expect(after.authorizations).toHaveLength(before.authorizations.length);
        // the earlier, good hold is not freed
        await checkHolds();
        expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
        if (operation !== 'replaceAuthorization') return;
        // a new look knows more than the report
        await look(of, said === 'made' ? [stands(of.amount)] : cancelled(of));
        await confirm(of);
        expect((await paymentOf(of.id)).authorizations).toHaveLength(said === 'made' ? 2 : 1);
      },
    );

    test.each(['cancelled', 'failed'] as const)(
      'a new hold that a report without its request called %s before the look: the look is newer, and a person confirms it',
      async (said) => {
        const of = await pending('replaceAuthorization');
        await keyless(of, said);
        await look(of, [stands(of.amount)]);
        await confirm(of);
        expect((await paymentOf(of.id)).authorizations).toHaveLength(2);
      },
    );

    test.each([
      ['made', 'cancelled'],
      ['made', 'failed'],
      ['not held', 'made'],
    ] as const)(
      'G-COM-005-39: a new hold is seen as %s, the clock is set back, and a report that names only the hold says %s: the read does not count',
      async (seen, said) => {
        const of = await pending('replaceAuthorization');
        await look(of, seen === 'made' ? [stands(of.amount)] : cancelled(of));
        await inTx((tx) => clockWasAhead(tx, of.id));
        await keyless(of, said);
        expect(await refusalOf(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
        // and the other way round: the next look is newer, although the clock says the report is
        await inTx((tx) => clockWasAhead(tx, of.id));
        await look(of, said === 'made' ? [stands(of.amount)] : cancelled(of));
        await confirm(of);
        expect((await paymentOf(of.id)).authorizations).toHaveLength(said === 'made' ? 2 : 1);
      },
    );

    test.each(HOLDS)(
      'G-COM-005-39: %s: a look that the version before the counter makes during a deploy ends the one before it, and nobody confirms it',
      async (operation) => {
        const of = await pending(operation);
        const holds = (await paymentOf(of.id)).authorizations.length;
        for (const shows of [[stands(of.amount)], cancelled(of)]) {
          await look(of, [stands(of.amount)]);
          expect(await latestRead(of)).toMatchObject({ holdShown: 'MADE' });
          await look(of, shows);
          await inTx((tx) => keptByOldVersion(tx, { operationId: of.ask.operationId }));
          expect(await latestRead(of)).toMatchObject({ finding: 'NOTHING', holdShown: null });
          expect(await refusalOf(confirm(of))).toEqual({ reason: 'READ_REPLACED' });
          expect((await paymentOf(of.id)).authorizations).toHaveLength(holds);
        }
        await look(of, [stands(of.amount)]);
        await confirm(of);
        expect((await paymentOf(of.id)).authorizations).toHaveLength(holds + 1);
      },
    );

    test.each(ALL)('%s: a newer read takes its place', async (operation) => {
      const of = await pending(operation);
      await look(of, cancelled(of));
      const first = (await latestRead(of))?.id;
      await look(
        of,
        [succeed({ found: false as const }), succeed({ found: false as const })].slice(
          0,
          HOLDS.includes(operation as never) ? 2 : 1,
        ),
      );
      expect(await refusalOf(decide(of, 'CONFIRM', OTHER_STAFF, first))).toEqual({
        reason: 'READ_REPLACED',
      });
    });
  });

  describe('a charge', () => {
    test('it was made: one person confirms that, and the late report changes nothing', async () => {
      const of = await pending('capture');
      expect(await look(of, charged(of))).toMatchObject({
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      expect((await latestRead(of))?.holdShown).toBeNull();
      await confirm(of);
      const after = await paymentOf(of.id);
      expect(after.state).toBe('CAPTURED');
      expect(await captured(of.id)).toEqual([of.amount.amountMinor]);
      expect(after.fee_splits).toHaveLength(1);
      await reported(of);
      expect(await captured(of.id)).toHaveLength(1);
      expect(await openItems(of.id)).toEqual([]);
    });

    test('its hold still stands: the charge may still come, and no second one goes out', async () => {
      const of = await pending('capture');
      await look(of, [stands(of.amount)]);
      expect(await latestRead(of)).toMatchObject({ finding: 'NOTHING', holdShown: null });
      expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      expect(await refusalOf(decide(of, 'SEND_AGAIN', STAFF))).toBeDefined();
      expect(await stateOf(of.id)).toBe('CAPTURE_PENDING');
    });

    test('its hold was cancelled: it was not charged, the payment ends, and it is never "freed"', async () => {
      const of = await pending('capture');
      await look(of, cancelled(of));
      await confirm(of);
      expect(await stateOf(of.id)).toBe('AUTH_FAILED');
      expect(await captured(of.id)).toEqual([]);
      expect(await openItems(of.id)).toEqual([]);
    });
  });

  describe('a release', () => {
    test('the hold is gone: a person confirms that it is freed, and the late report changes nothing', async () => {
      const of = await pending('releaseAuthorization');
      expect(await look(of, cancelled(of))).toMatchObject({
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      await confirm(of);
      expect(await stateOf(of.id)).toBe('VOIDED');
      expect(await resolutionOf(of)).toBe('APPLIED');
      expect(await captured(of.id)).toEqual([]);
      await reported(of);
      expect(await stateOf(of.id)).toBe('VOIDED');
      expect(await openItems(of.id)).toEqual([]);
    });

    test('the hold was charged: two people record the charge, and it never counts as freed', async () => {
      const of = await pending('releaseAuthorization');
      await look(of, charged(of));
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      expect(await stateOf(of.id)).toBe('VOID_PENDING');
      await confirm(of);
      const after = await paymentOf(of.id);
      expect(after.state).toBe('CAPTURED');
      expect(await captured(of.id)).toEqual([of.amount.amountMinor]);
      // nobody knows which fee was taken, so none is recorded
      expect(after.fee_splits).toEqual([]);
      expect(await resolutionOf(of)).toBe('RECONCILIATION');
    });

    test('the hold still stands: nothing is settled, and no second release goes out', async () => {
      const of = await pending('releaseAuthorization');
      const sent = fake.scripts.releaseAuthorization.callCount;
      await look(of, [stands(of.amount)]);
      expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      await checkHolds();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(sent);
      expect(await stateOf(of.id)).toBe('VOID_PENDING');
    });

    test('a report since the read says that it was refused: nobody confirms "freed"', async () => {
      const of = await pending('releaseAuthorization');
      await look(of, cancelled(of));
      await reported(of, 'DECLINED');
      expect(await refusalOf(confirm(of))).toBeDefined();
      expect(await stateOf(of.id)).toBe('VOID_PENDING');
    });
  });

  describe('the release of a hold that a new one took the place of', () => {
    test('gone: a person confirms that it is freed, and the payment does not move', async () => {
      const of = await pending('freeReplaced');
      const freed = async () => (await paymentOf(of.id)).replaced_hold_releases.map((r) => r.freed);
      expect(await freed()).toEqual([false]);
      await look(of, cancelled(of));
      await confirm(of);
      expect(await freed()).toEqual([true]);
      expect(await stateOf(of.id)).toBe('AUTHORIZED');
      expect(await openItems(of.id)).toEqual([]);
    });

    test('still there: nobody can confirm that it is freed', async () => {
      const of = await pending('freeReplaced');
      await look(of, [stands(of.amount)]);
      expect(await refusalOf(confirm(of))).toBeDefined();
      expect((await paymentOf(of.id)).replaced_hold_releases.map((r) => r.freed)).toEqual([false]);
    });

    test('a refusal of the release is reported after the look: that look is not confirmed', async () => {
      const of = await pending('freeReplaced');
      await look(of, cancelled(of));
      await reported(of, 'DECLINED');
      expect(await refusalOf(confirm(of))).toBeDefined();
      expect((await paymentOf(of.id)).replaced_hold_releases.map((r) => r.freed)).toEqual([false]);
    });

    test.each([
      ['a charge', 'BEFORE', chargeReported],
      ['a charge', 'AFTER', chargeReported],
      ['a dispute', 'BEFORE', disputeReported],
      ['a dispute', 'AFTER', disputeReported],
    ] as const)(
      '%s of it is reported %s the look: nobody confirms that it is freed',
      async (_news, when, tell) => {
        const of = await pending('freeReplaced');
        if (when === 'BEFORE') await tell(of);
        await look(of, cancelled(of));
        if (when === 'AFTER') await tell(of);
        expect(await refusalOf(confirm(of))).toEqual({ reason: 'CHARGE_REPORTED' });
        expect((await paymentOf(of.id)).replaced_hold_releases.map((r) => r.freed)).toEqual([
          false,
        ]);
      },
    );

    test('charged: it is never freed, and the charge of the payment waits for people', async () => {
      const of = await pending('freeReplaced');
      expect(await look(of, charged(of))).toMatchObject({
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
      });
      expect(await refusalOf(confirm(of))).toBeDefined();
      const after = await paymentOf(of.id);
      expect(after.replaced_hold_releases.map((r) => r.freed)).toEqual([false]);
      expect(after.reported_charge?.operation_id).toBeDefined();
      expect(await openItems(of.id)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      await expect(askCharge(of.id)).rejects.toBeDefined();
    });
  });

  test.each([...HOLDS, 'releaseAuthorization'] as const)(
    '%s: whoever confirmed that the hold is gone does not confirm the alert that says otherwise, whatever item was open',
    async (operation) => {
      const of = await pending(operation);
      if (operation !== 'releaseAuthorization') {
        // first a hold for another amount: the item that the confirmation closes is no CONFIRMATION_REQUIRED
        await look(of, [stands(usd(1n))]);
        expect(await openItems(of.id)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      }
      await look(of, cancelled(of));
      await confirm(of);
      expect(await openItems(of.id)).toEqual([]);
      // the hold is there after all, or its release was refused
      await reported(of, operation === 'releaseAuthorization' ? 'DECLINED' : 'CONFIRMED');
      const item = (await paymentOf(of.id)).reconciliation_items.find((i) => i.status === 'OPEN');
      expect(item).toMatchObject({
        kind: 'PROVIDER_ANSWER_CONFLICT',
        outside: { statement: null },
      });
      const settle = (
        userId: string,
        more: {
          readonly action: string;
          readonly finding?: string;
          readonly statementId?: unknown;
        },
      ) =>
        inTx((tx) =>
          app.commands.settleReconciliationItemOutside(tx, {
            actor: person(userId),
            reconciliationItemId: item?.id,
            expectedVersion: item?.version,
            reason: 'looked at both at the provider',
            ...more,
          }),
        );
      const stated = await settle(randomUUID(), { action: 'STATE', finding: 'REPORT_WAS_WRONG' });
      const statementId = stated.data.reconciliation_item.statement?.id;
      expect(await refusalOf(settle(OTHER_STAFF, { action: 'CONFIRM', statementId }))).toEqual({
        reason: 'OWN_ACT',
      });
      await settle(randomUUID(), { action: 'CONFIRM', statementId });
      expect(await openItems(of.id)).toEqual([]);
    },
  );

  describe('G-COM-005-48: replaceAuthorization: another hold was named for this request before anybody looked', () => {
    let of: Asked;
    let other: Asked;
    const sees = (hold: Asked, ...shows: unknown[]) => look(hold, shows);
    const settle = async (hold: Asked) => {
      expect((await order())[0].hold).toBe(hold.hold);
      await sees(hold, ...cancelled(hold));
      expect(await refusalOf(confirm(hold, STAFF))).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await confirm(hold);
    };
    const staffView = async () => (await paymentOf(of.id)).reported_charge;

    beforeEach(async () => {
      of = await pending('replaceAuthorization');
      other = { ...of, hold: `pi_${randomUUID().slice(0, 12)}`, amount: usd(1n) };
      await reported(other);
    });

    test('both are gone: each is asked about by itself, two people settle each, and the request ends', async () => {
      const before = await paymentOf(of.id);
      expect(await staffView()).toMatchObject({ holds_to_settle: 2 });
      const [first, second] = await order();
      await settle(first);
      expect(await staffView()).toMatchObject({ holds_to_settle: 1 });
      expect(await resolutionOf(of)).not.toBe('APPLIED');
      await settle(second);
      const after = await paymentOf(of.id);
      expect(after.state).toBe('AUTHORIZED');
      expect(after.authorizations).toEqual(before.authorizations);
      expect(await openItems(of.id)).toEqual([]);
      // and the homeowner can go on
      await askNewHold(of.job, of.id);
    });

    test('one of them stands, with exactly the amount asked for: nothing is recorded, and nobody can confirm it', async () => {
      const [first] = await order();
      await sees(first, stands(of.amount));
      expect(await refusalOf(confirm(first))).toBeDefined();
      const after = await paymentOf(of.id);
      expect(after.state).toBe('AUTHORIZED');
      expect(after.authorizations).toHaveLength(1);
      await checkHolds();
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
      // the other one comes next, and after that this one again
      const [next, last] = await order();
      expect(next.hold).not.toBe(first.hold);
      await settle(next);
      await settle(last);
      expect(await resolutionOf(of)).not.toBeNull();
    });

    test('a report after one was settled: that one is asked about again', async () => {
      const [first] = await order();
      await settle(first);
      await reported(other);
      expect(await staffView()).toMatchObject({ holds_to_settle: 2 });
      expect(await stateOf(of.id)).toBe('AUTHORIZED');
    });

    test.each([
      ['one of them stands after all', () => other.hold],
      ['a third one, which nobody looked at, stands', () => `pi_${randomUUID().slice(0, 12)}`],
    ] as const)(
      'both are settled, and then it is reported that %s: nobody asks for a new hold until a person has looked',
      async (_what, hold) => {
        const [first, second] = await order();
        await settle(first);
        await settle(second);
        await reported({ ...other, hold: hold() });
        // it comes up again on the staff page
        expect((await staffView())?.holds_to_settle).toBeGreaterThan(0);
        await appRejection(askNewHold(of.job, of.id));
      },
    );

    test('one of them was charged: two people record that', async () => {
      const [first] = await order();
      await sees(first, ...charged(first, of.amount));
      expect(await refusalOf(confirm(first, STAFF))).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await confirm(first);
      expect(await captured(of.id)).toEqual([of.amount.amountMinor]);
    });

    /** The holds in the order in which staff are asked to look at them. */
    const order = async (): Promise<[Asked, Asked]> => {
      const next = await inTx(async (tx) => {
        const runtime = runtimeFor(db(), world, fake.providers);
        const payment = await runtime.payments.loadPayment(tx, of.id);
        const intent = await runtime.intents.loadIntent(tx, of.ask.operationId);
        if (intent === undefined) throw new Error('no request');
        return (await unsettledHoldsOf(runtime, tx, payment, intent))[0]?.reference;
      });
      return next === of.hold ? [of, other] : [other, of];
    };
  });

  // of a first hold the homeowner's whole list says what became of each, as for a request that is closed (G-COM-005-15)
  describe('G-COM-005-48: authorize: another hold was named for this request before anybody looked', () => {
    let of: Asked;
    let other: Asked;
    const requestOf = async () =>
      (await paymentOf(of.id)).intents.find((i) => i.operation_id === of.ask.operationId);
    const inList = (
      hold: string,
      gone = true,
      operationId: string | null = of.ask.operationId,
    ) => ({
      providerReference: hold,
      operationId,
      gone,
    });
    const reconcile = async (action: 'READ' | 'CONFIRM_NOT_TAKEN', actor: string) => {
      const readId = (await requestOf())?.not_taken?.read?.id;
      const expectedVersion = await versionOf(of.id);
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId: of.id,
          operationId: of.ask.operationId,
          action,
          reason: 'what became of it',
          expectedVersion,
          ...(action === 'READ' || readId === undefined ? {} : { providerReadId: readId }),
        }),
      );
    };
    const lookAtAll = async (...holds: readonly ReturnType<typeof inList>[]) => {
      const sent = fake.scripts.authorize.callCount;
      fake.scripts.listHolds.script(succeed({ complete: true as const, holds }));
      await app.providerCalls.advance(followUpOf(await reconcile('READ', STAFF)), {
        resolverUserId: STAFF,
      });
      expect(fake.scripts.listHolds.remaining).toBe(0);
      expect(fake.scripts.authorize.callCount).toBe(sent);
      later();
      return (await requestOf())?.not_taken?.read;
    };

    beforeEach(async () => {
      of = await pending('authorize');
      other = { ...of, hold: `pi_${randomUUID().slice(0, 12)}`, amount: usd(1n) };
      await reported(other);
    });

    test('the list shows both gone: a second person ends the payment, and a new card is taken', async () => {
      expect((await requestOf())?.not_taken).toMatchObject({ every_hold: true, read: null });
      expect(await lookAtAll(inList(of.hold), inList(other.hold))).toMatchObject({
        nothing_taken: true,
        hold_gone: true,
      });
      expect(await refusalOf(reconcile('CONFIRM_NOT_TAKEN', STAFF))).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await reconcile('CONFIRM_NOT_TAKEN', OTHER_STAFF);
      expect(await stateOf(of.id)).toBe('AUTH_FAILED');
      expect(await openItems(of.id)).toEqual([]);
      await askHold(of.job, await newPayment(of.job));
    });

    test.each([
      ['one still stands', () => [inList(of.hold), inList(other.hold, false)]],
      ['one is not in it', () => [inList(of.hold)]],
      [
        'another one names nobody',
        () => [inList(of.hold), inList(other.hold), inList('pi_x', true, null)],
      ],
    ] as const)('%s: nobody can confirm it', async (_what, holds) => {
      expect(await lookAtAll(...holds())).toMatchObject({ nothing_taken: false });
      expect(await refusalOf(reconcile('CONFIRM_NOT_TAKEN', OTHER_STAFF))).toMatchObject({
        reason: 'NOTHING_TO_CONFIRM',
      });
      expect(await stateOf(of.id)).toBe('AUTHORIZATION_PENDING');
    });

    test('one named hold and nothing else keeps its short way: that hold is looked at, and one person ends it', async () => {
      const single = await pending('authorize');
      const request = async () =>
        (await paymentOf(single.id)).intents.find((i) => i.operation_id === single.ask.operationId);
      expect((await request())?.not_taken).toBeNull();
      expect((await paymentOf(single.id)).reported_charge).toBeNull();
      const lists = fake.scripts.listHolds.callCount;
      await look(single, cancelled(single));
      expect((await request())?.not_taken).toBeNull();
      await confirm(single, STAFF);
      expect(await stateOf(single.id)).toBe('AUTH_FAILED');
      expect(fake.scripts.listHolds.callCount).toBe(lists);
    });

    describe('or one was reported that names no request of Fixora', () => {
      beforeEach(async () => {
        of = await pending('authorize');
        // with its own hold alone that one is asked about by its name
        expect((await requestOf())?.not_taken).toBeNull();
        await report({
          subject: 'AUTHORIZATION',
          outcome: 'CONFIRMED',
          providerReference: other.hold,
          amount: null,
        } as never);
      });

      test('it is not in the list of this homeowner, so it is of somebody else: two people end the payment', async () => {
        expect((await requestOf())?.not_taken).toMatchObject({ every_hold: true, read: null });
        expect(await lookAtAll(inList(of.hold))).toMatchObject({ nothing_taken: true });
        await reconcile('CONFIRM_NOT_TAKEN', OTHER_STAFF);
        expect(await stateOf(of.id)).toBe('AUTH_FAILED');
      });

      test('it is in the list of this homeowner: nobody can confirm it', async () => {
        const shown = await lookAtAll(inList(of.hold), inList(other.hold, true, null));
        expect(shown).toMatchObject({ nothing_taken: false });
        expect(await stateOf(of.id)).toBe('AUTHORIZATION_PENDING');
      });
    });

    test('within 23 hours of the request the look does not count yet', async () => {
      await lookAtAll(inList(of.hold), inList(other.hold));
      await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, WINDOW - 600));
      expect(await refusalOf(reconcile('CONFIRM_NOT_TAKEN', OTHER_STAFF))).toMatchObject({
        reason: 'TOO_EARLY',
      });
      expect(await stateOf(of.id)).toBe('AUTHORIZATION_PENDING');
    });

    test('the first one is reported as made since the look: that look ends nothing', async () => {
      await lookAtAll(inList(of.hold), inList(other.hold));
      await reported(of);
      await appRejection(reconcile('CONFIRM_NOT_TAKEN', OTHER_STAFF));
      expect(await stateOf(of.id)).not.toBe('AUTH_FAILED');
    });

    test('one of them is said to be charged: each is asked about by itself, and two people settle it', async () => {
      await chargeReported(other);
      expect((await paymentOf(of.id)).reported_charge).toMatchObject({ holds_to_settle: 2 });
      await look(other, charged(other));
      expect(await refusalOf(confirm(other, STAFF))).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await confirm(other);
      expect(await captured(of.id)).toEqual([other.amount.amountMinor]);
    });
  });

  test.each(ALL)(
    '%s: the regular checks ask nothing and settle nothing by themselves',
    async (operation) => {
      const of = await pending(operation);
      const before = await stateOf(of.id);
      const reads = fake.scripts.getPaymentStatus.callCount;
      const now = sweepLater();
      await app.jobs.reconcilePayments({ now, batch: 1000 });
      await app.jobs.reconcileProviderFacts({ now, factBatch: 1000, intentBatch: 1000 });
      expect(await stateOf(of.id)).toBe(before);
      expect(await openItems(of.id)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      expect(fake.scripts.getPaymentStatus.callCount).toBe(reads);
    },
  );
});
