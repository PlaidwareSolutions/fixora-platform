import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  forgetAnswerAmounts,
  lapseTestPaymentCall,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  FollowUp,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { compareOnResolvedIntent } from './advance.js';
import {
  closeAlert,
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  failingDatabase,
  followUpOf,
  newWorld,
  person,
  racedDatabase,
  runtimeFor,
  seedJob,
  seedPayeeReference,
  seedProfile,
  sweepLater,
  usd,
  seenUnpaid,
  type TestApplication as CommerceApplication,
  SETTLER,
} from './application.test-support.js';

/**
 * G-COM-005-13: a refund whose request was closed without a result and which the provider paid after
 * all (ADR-0019 PC-5, second amendment of 2026-12-24), on a real PostgreSQL with the scripted
 * provider. The rule every test serves: only what the provider's own record shows, confirmed by a
 * person who saw it, records the refund, and it is recorded once. Test amounts and references only.
 */
const ANSWERED = new Date('2026-11-27T09:59:58.000Z');
const REPORTED = new Date('2026-11-27T09:59:59.000Z');
const FIFTY = usd(5_000n);
const ROUNDS = 12;

const answer = (
  status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
  reference: string | null,
  amount: Money | null,
) => succeed({ status, providerReference: reference, amount, occurredAt: ANSWERED });

interface Asked {
  readonly job: Job;
  readonly paymentId: string;
  readonly refundId: string;
  readonly ask: FollowUp;
  readonly charge: string;
  /** The provider's reference of the refund; unique, so no other test's report can match it. */
  readonly reference: string;
}

describe('G-COM-005-13: a refund paid after its request was closed', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let appended: CommerceOutboxEventInput[];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const versionOf = async (id: string) => (await paymentOf(id)).version;
  const refundOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).refunds.find((r) => r.id === of.refundId);
  const intentOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).intents.find((i) => i.operation_id === of.ask.operationId);
  const readOf = async (of: Asked) => (await intentOf(of))?.provider_read;
  const kindsOf = async (of: Asked) =>
    (await paymentOf(of.paymentId)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();
  const completions = () =>
    appended.filter((e) => e.event_type === 'fixora.commerce.refund_completed');

  /** A refund of 50.00 on a captured payment of 125.50, asked and not sent yet. */
  async function asked(): Promise<Asked> {
    const job = seedJob(world);
    const charge = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', charge, job.price));
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    fake.scripts.capture.script(answer('SUCCEEDED', charge, job.price));
    const heldVersion = await versionOf(payment.id);
    const charged = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: heldVersion,
        reason: 'the work is done',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(charged))).toMatchObject({ kind: 'APPLIED' });
    const chargedVersion = await versionOf(payment.id);
    await inTx((tx) => seenUnpaid(tx, payment.id));
    const refund = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: chargedVersion,
        amount: { amount_minor: 5_000, currency: 'USD' },
        reason: 'part of the work was not done',
      }),
    );
    return {
      job,
      paymentId: payment.id,
      refundId: String(refund.data.refund_id),
      ask: followUpOf(refund),
      charge,
      reference: `re_${randomUUID().slice(0, 12)}`,
    };
  }

  /** The provider declined it, so its request is closed with a person. */
  async function declined(): Promise<Asked> {
    const of = await asked();
    fake.scripts.refund.script(answer('DECLINED', of.reference, null));
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({
      reconciliationKind: 'PROVIDER_DECLINED',
      resolved: true,
    });
    return of;
  }

  const shows = (
    of: Asked,
    status: 'SUCCEEDED' | 'DECLINED' | 'PENDING' = 'SUCCEEDED',
    over: { readonly reference?: string; readonly amount?: Money | null } = {},
  ) =>
    succeed({
      found: true,
      subject: 'REFUND',
      status,
      providerReference: over.reference ?? of.reference,
      amount: over.amount === undefined ? FIFTY : over.amount,
      occurredAt: REPORTED,
    });

  interface Over {
    readonly actor?: string;
    readonly readId?: string;
    readonly version?: number;
  }
  async function reconcile(of: Asked, action: 'READ' | 'CONFIRM', over: Over = {}) {
    const version = over.version ?? (await versionOf(of.paymentId));
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(over.actor ?? STAFF),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action,
        reason: 'looked at the provider',
        expectedVersion: version,
        ...(over.readId === undefined ? {} : { providerReadId: over.readId }),
      }),
    );
  }
  /** A staff READ, run as the route runs it: the command, then the read after its commit. */
  async function look(of: Asked, actor = STAFF) {
    const result = await reconcile(of, 'READ', { actor });
    return app.providerCalls.advance(followUpOf(result), { resolverUserId: actor });
  }
  async function seenPaid(of: Asked): Promise<string> {
    fake.scripts.getPaymentStatus.script(shows(of));
    await look(of);
    const read = await readOf(of);
    expect(read?.found).toBe('SUCCEEDED');
    return String(read?.id);
  }
  /** The same, and the provider keeps no other refund of the charge. */
  async function seenPaidAlone(of: Asked): Promise<string> {
    fake.scripts.listRefunds.script(
      succeed({
        complete: true,
        refunds: [{ providerReference: of.reference, status: 'SUCCEEDED', amount: FIFTY }],
      }),
    );
    return seenPaid(of);
  }
  const confirm = (of: Asked, readId: string, over: Over = {}) =>
    reconcile(of, 'CONFIRM', { ...over, readId });

  /**
   * G-COM-005-20: something said otherwise. Nobody confirms it while the provider's list of refunds was not read,
   * nor whoever asked; another person does.
   */
  async function settledByTwo(of: Asked): Promise<void> {
    const alone = await seenPaid(of);
    for (const actor of [STAFF, OTHER_STAFF]) {
      expect(await refused(of, () => confirm(of, alone, { actor }))).toEqual(
        notApplicable('NOTHING_TO_CONFIRM'),
      );
    }
    const readId = await seenPaidAlone(of);
    expect(await refused(of, () => confirm(of, readId))).toEqual(
      notApplicable('SECOND_PERSON_NEEDED'),
    );
    await confirm(of, readId, { actor: OTHER_STAFF });
    expect((await refundOf(of))?.status).toBe('COMPLETED');
    expect(completions()).toHaveLength(1);
  }

  /** A refused step records nothing. */
  async function refused(of: Asked, step: () => Promise<unknown>) {
    const before = await kindsOf(of);
    const error = await appRejection(step());
    expect((await refundOf(of))?.status).toBe('REQUESTED');
    expect(await kindsOf(of)).toEqual(before);
    expect(completions()).toEqual([]);
    return { code: error.code, details: error.details };
  }
  const notApplicable = (reason: string) => ({
    code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
    details: { reason },
  });

  async function report(
    of: Asked,
    outcome: 'CONFIRMED' | 'DECLINED',
    over: {
      readonly reference?: string;
      readonly amount?: Money | null;
      readonly settles?: boolean;
    } = {},
  ) {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'REFUND',
        outcome,
        providerReference: over.reference ?? of.reference,
        amount: over.amount === undefined ? FIFTY : over.amount,
        occurredAt: REPORTED,
        operationId: of.ask.operationId,
      }),
    );
    const delivery = await inTx((tx) => readPaymentWebhook(tx, verified, fake.providers.provider));
    if (over.settles === true) {
      expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
    }
    return inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      return app.providerWebhooks.record(tx, delivery);
    });
  }

  async function closeItems(of: Asked, actor: string): Promise<void> {
    for (const item of (await paymentOf(of.paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN') continue;
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }

  describe('a refund the provider shows as paid', () => {
    test('the read and the alert about it are kept together: when the alert fails, neither is, and asking again works', async () => {
      const of = await declined();
      const failing = failingDatabase(db(), 'ITEM');
      const ask = followUpOf(await reconcile(of, 'READ'));
      fake.scripts.getPaymentStatus.script(shows(of), shows(of));
      failing.arm();
      await expect(
        composeFor(failing.database, world, fake.providers, { outbox }).providerCalls.advance(ask, {
          resolverUserId: STAFF,
        }),
      ).rejects.toThrow('the database failed');
      expect(await readOf(of)).toBeNull();
      expect(await kindsOf(of)).toEqual(['PROVIDER_DECLINED:OPEN']);
      await app.providerCalls.advance(ask, { resolverUserId: STAFF });
      expect(await readOf(of)).toMatchObject({ found: 'SUCCEEDED' });
      expect(await kindsOf(of)).toEqual(['CONFIRMATION_REQUIRED:OPEN', 'PROVIDER_DECLINED:OPEN']);
    });

    test('neither the payer nor a member of the company being paid may ask for the record', async () => {
      const of = await declined();
      const member = randomUUID();
      world.memberships.set(member, [of.job.payeeOrganizationId]);
      for (const actor of [of.job.payerUserId, member]) {
        expect(await refused(of, () => reconcile(of, 'READ', { actor }))).toMatchObject({
          code: 'COMMERCE_ACTOR_NOT_PERMITTED',
        });
      }
      expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
      expect((await reconcile(of, 'READ')).outcome).toBe('unchanged');
    });

    test('READ moves nothing; CONFIRM records it once, closes its item and publishes it', async () => {
      const of = await declined();
      const before = await paymentOf(of.paymentId);
      fake.scripts.getPaymentStatus.script(shows(of));
      expect(await look(of)).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'CONFIRMATION_REQUIRED',
      });
      expect(await paymentOf(of.paymentId)).toMatchObject({
        version: before.version,
        state: 'CAPTURED',
      });
      expect((await refundOf(of))?.status).toBe('REQUESTED');
      // the item that says "declined" tells nobody that it was paid, so another one does; asked again,
      // it is not repeated
      const telling = ['CONFIRMATION_REQUIRED:OPEN', 'PROVIDER_DECLINED:OPEN'];
      expect(await kindsOf(of)).toEqual(telling);
      fake.scripts.getPaymentStatus.script(shows(of));
      await look(of);
      expect(await kindsOf(of)).toEqual(telling);

      const readId = String((await readOf(of))?.id);
      expect(await confirm(of, readId)).toMatchObject({
        outcome: 'changed',
        data: { result: 'APPLIED', payment: { state: 'PARTIALLY_REFUNDED' } },
      });
      expect((await refundOf(of))?.status).toBe('COMPLETED');
      // every open item about the request is closed, not one of them
      expect(await kindsOf(of)).toEqual([
        'CONFIRMATION_REQUIRED:RESOLVED',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
      expect(completions()).toHaveLength(1);
      expect(fake.scripts.refund.callCount).toBe(1);
      // the request keeps how it was closed, and nothing is left to ask or to confirm
      expect((await intentOf(of))?.resolution).toBe('RECONCILIATION');
      const over = notApplicable('RESOLVED');
      expect(await appRejection(reconcile(of, 'READ'))).toMatchObject(over);
      expect(await appRejection(confirm(of, readId))).toMatchObject(over);
    });

    test('is read by its own reference; without one, by its id on the same account and payment', async () => {
      const known = await declined();
      await seenPaid(known);
      const of = await asked();
      await inTx((tx) => seedPayeeReference(tx, of.job, fake.providers.provider));
      fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
      await app.providerCalls.advance(of.ask);
      const readId = await seenPaid(of);
      const [first, second] = fake.sentInputs('getPaymentStatus');
      expect(first).toEqual({ providerReference: known.reference, subject: 'REFUND' });
      expect(second).toMatchObject({
        operationId: of.ask.operationId,
        accountReference: expect.any(String) as unknown,
        paymentReference: of.charge,
      });
      await confirm(of, readId);
      expect((await refundOf(of))?.status).toBe('COMPLETED');
    });

    test('is audited: who asked, what the record said, and who confirmed', async () => {
      const of = await declined();
      fake.scripts.getPaymentStatus.script(shows(of));
      await look(of, OTHER_STAFF);
      const readId = String((await readOf(of))?.id);
      await confirm(of, readId);
      const about = async (actorId: string, action: string) =>
        (await readAuditEvents(db(), { actorId })).filter(
          (r) => r.resource_id === of.paymentId && r.action === action,
        );
      expect(await about(OTHER_STAFF, 'payment.reconcile.read')).toMatchObject([
        { reason: 'looked at the provider' },
      ]);
      const said = { provider_read: 'SUCCEEDED', provider_read_id: readId };
      expect(await about(OTHER_STAFF, 'payment.reconcile.read-result')).toMatchObject([
        { after_summary: said },
      ]);
      expect(await about(STAFF, 'payment.reconcile.confirm')).toMatchObject([
        {
          reason: 'looked at the provider',
          after_summary: {
            operation_id: of.ask.operationId,
            refund_id: of.refundId,
            confirmed_by_user_id: STAFF,
            ...said,
          },
        },
      ]);
    });

    test('with every item closed already, READ opens one for the confirmation', async () => {
      const of = await declined();
      await closeItems(of, OTHER_STAFF);
      const readId = await seenPaid(of);
      expect(await kindsOf(of)).toEqual([
        'CONFIRMATION_REQUIRED:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
      await confirm(of, readId);
      expect(await kindsOf(of)).toEqual([
        'CONFIRMATION_REQUIRED:RESOLVED',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
    });
  });

  describe('what does not count', () => {
    test.each([
      ['another amount', { amount: usd(4_999n) }],
      ['no amount', { amount: null }],
      ['another refund', { reference: 're_not_this_one' }],
    ] as const)('a paid refund with %s', async (_name, over) => {
      const of = await declined();
      fake.scripts.getPaymentStatus.script(shows(of, 'SUCCEEDED', over));
      await look(of);
      const read = await readOf(of);
      expect(read?.found).toBe('NOTHING');
      expect(await refused(of, () => confirm(of, String(read?.id)))).toEqual(
        notApplicable('NOTHING_TO_CONFIRM'),
      );
      // the money may have gone back: a person is told, and no other refund goes out meanwhile
      expect(await kindsOf(of)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:OPEN',
      ]);
      fake.scripts.getPaymentStatus.script(shows(of, 'SUCCEEDED', over));
      await look(of);
      expect(await kindsOf(of)).toHaveLength(2);
    });

    test('still pending: nothing to confirm, and a person is told', async () => {
      const of = await declined();
      fake.scripts.getPaymentStatus.script(shows(of, 'PENDING'));
      expect(await look(of)).toMatchObject({ reconciliationKind: 'CONFIRMATION_REQUIRED' });
      expect((await readOf(of))?.found).toBe('NOTHING');
    });

    test('shown as not paid, or a read the provider did not answer', async () => {
      const of = await declined();
      for (const [shown, found] of [
        [shows(of, 'DECLINED'), 'DECLINED'],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), 'NOTHING'],
      ] as const) {
        fake.scripts.getPaymentStatus.script(shown);
        expect(await look(of)).toEqual({ kind: 'RESOLVED', resolution: 'RECONCILIATION' });
        const read = await readOf(of);
        expect(read?.found).toBe(found);
        expect(await refused(of, () => confirm(of, String(read?.id)))).toEqual(
          notApplicable('NOTHING_TO_CONFIRM'),
        );
      }
      expect(await kindsOf(of)).toEqual(['PROVIDER_DECLINED:OPEN']);
    });

    test('nothing asked yet, no read named, or a read named with READ', async () => {
      const of = await declined();
      expect(await refused(of, () => confirm(of, randomUUID()))).toEqual(
        notApplicable('NOTHING_TO_CONFIRM'),
      );
      const readId = await seenPaid(of);
      const invalid = {
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['provider_read_id'] },
      };
      expect(await refused(of, () => reconcile(of, 'CONFIRM'))).toMatchObject(invalid);
      expect(await refused(of, () => reconcile(of, 'READ', { readId }))).toMatchObject(invalid);
    });
  });

  describe('shown as paid and not recorded yet', () => {
    const more = async (of: Asked, amount = 5_000) => {
      const expectedVersion = await versionOf(of.paymentId);
      await inTx((tx) => seenUnpaid(tx, of.paymentId));
      return inTx((tx) =>
        app.commands.refundPayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          expectedVersion,
          amount: { amount_minor: amount, currency: 'USD' },
          reason: 'the customer still waits for it',
        }),
      );
    };
    const undecided = {
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'EARLIER_REQUEST_UNDECIDED' },
    };

    test('no other refund of the payment is asked for, whoever asks, until it is recorded', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      expect(await refused(of, () => more(of))).toEqual(undecided);
      // a later read that finds nothing does not make the money come back
      fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await look(of);
      expect(await refused(of, () => more(of))).toEqual(undecided);
      expect(await refused(of, () => confirm(of, readId))).toEqual(notApplicable('READ_REPLACED'));
      expect(fake.scripts.refund.callCount).toBe(1);
      await confirm(of, await seenPaid(of));
      expect((await more(of)).outcome).toBe('changed');
    });

    test('one the provider then shows as not paid holds nothing back', async () => {
      const of = await declined();
      await seenPaid(of);
      fake.scripts.getPaymentStatus.script(shows(of, 'DECLINED'));
      await look(of);
      expect((await more(of)).outcome).toBe('changed');
    });

    // G-COM-002-23 leaves a refund that took nothing out of the sum; one the record shows as paid is not that
    describe('a refund the provider refused to take, and paid after all: 50.00 of 125.50 are back', () => {
      const refusedToTake = async () => {
        const of = await asked();
        fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
        expect(await app.providerCalls.advance(of.ask)).toMatchObject({
          reconciliationKind: 'PROVIDER_NOT_APPLIED',
        });
        return of;
      };
      const ask = async (of: Asked, minor: number) => {
        const version = await versionOf(of.paymentId);
        await inTx((tx) => seenUnpaid(tx, of.paymentId));
        return inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            expectedVersion: version,
            amount: { amount_minor: minor, currency: 'USD' },
            reason: 'the rest comes back too',
          }),
        );
      };

      test('once recorded it counts: 75.51 more is refused, 75.50 is not', async () => {
        const of = await refusedToTake();
        await confirm(of, await seenPaid(of));
        expect((await refundOf(of))?.status).toBe('COMPLETED');
        expect(await appRejection(ask(of, 7_551))).toMatchObject({
          details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' },
        });
        expect((await ask(of, 7_550)).outcome).toBe('changed');
      });

      test('one of 100.00 that staff asked for before is not sent once the first is recorded', async () => {
        const of = await refusedToTake();
        const second = followUpOf(await ask(of, 10_000));
        await confirm(of, await seenPaid(of));
        expect(await app.providerCalls.advance(second)).toMatchObject({
          reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        });
        expect(fake.scripts.refund.callCount).toBe(1);
      });
    });

    test('another refund asked before the read is not sent, also once the first is recorded; asked again, it is', async () => {
      const of = await declined();
      const second = followUpOf(await more(of));
      const readId = await seenPaid(of);
      fake.scripts.refund.script(answer('SUCCEEDED', 're_second', FIFTY));
      expect(await app.providerCalls.advance(second)).toEqual({
        kind: 'WAITING',
        reason: 'IN_PROGRESS',
      });
      expect(fake.scripts.refund.callCount).toBe(1);
      await confirm(of, readId);
      // it was asked for on the word that the first took nothing, and that word was wrong
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await app.providerCalls.advance(followUpOf(await more(of)))).toMatchObject({
        kind: 'APPLIED',
      });
      expect(fake.scripts.refund.callCount).toBe(2);
    });

    test('the item that says so cannot be closed instead; the declined one can', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const items = (await paymentOf(of.paymentId)).reconciliation_items;
      const close = async (kind: string) => {
        const item = items.find((i) => i.kind === kind);
        if (item === undefined) throw new Error(`no ${kind}`);
        return inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            reason: 'looked at it',
            expectedVersion: item.version,
          }),
        );
      };
      await close('PROVIDER_DECLINED');
      expect(await refused(of, () => close('CONFIRMATION_REQUIRED'))).toEqual(
        notApplicable('CONFIRMATION_WAITING'),
      );
      await confirm(of, readId);
    });

    test('one refund at the provider is recorded for one refund here only', async () => {
      const of = await asked();
      await inTx((tx) => seedPayeeReference(tx, of.job, fake.providers.provider));
      const lost = scriptedFailure(PROVIDER_REJECTED, 'refund');
      fake.scripts.refund.script(lost);
      await app.providerCalls.advance(of.ask);
      const again = await more(of);
      const second = { ...of, refundId: String(again.data.refund_id), ask: followUpOf(again) };
      fake.scripts.refund.script(lost);
      await app.providerCalls.advance(second.ask);
      // neither call holds a reference, so both are looked up by their ids; both show the same refund
      await confirm(of, await seenPaid(of));
      appended.length = 0;
      const readId = await seenPaid(second);
      expect(await refused(second, () => confirm(second, readId, { actor: OTHER_STAFF }))).toEqual(
        notApplicable('NOTHING_TO_CONFIRM'),
      );
    });
  });

  describe('something changed between the read and the confirmation', () => {
    test('a newer read, whatever it found, refuses the one the person saw', async () => {
      const of = await declined();
      const old = await seenPaid(of);
      const last = await seenPaid(of);
      expect(await refused(of, () => confirm(of, old))).toEqual(notApplicable('READ_REPLACED'));
      fake.scripts.getPaymentStatus.script(shows(of, 'DECLINED'));
      await look(of);
      expect(await refused(of, () => confirm(of, last))).toEqual(notApplicable('READ_REPLACED'));
    });

    test('a report that it was not paid stops the confirmation, until the provider is asked again', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      await report(of, 'DECLINED');
      expect(await refused(of, () => confirm(of, readId))).toEqual(
        notApplicable('REPORT_DISAGREES'),
      );
      await confirm(of, await seenPaid(of));
      expect((await refundOf(of))?.status).toBe('COMPLETED');
    });

    test.each([
      ['another amount', { amount: usd(4_000n) }],
      ['another refund', { reference: 're_another_one' }],
      ['another refund, without an amount,', { reference: 're_another_one', amount: null }],
    ] as const)('a report that %s was paid: two people settle it', async (_name, over) => {
      const of = await declined();
      await report(of, 'CONFIRMED', over);
      await settledByTwo(of);
    });

    test('two people settle it, and another refund is reported without an amount in between: the provider is asked again first', async () => {
      const of = await declined();
      await report(of, 'CONFIRMED', { reference: 're_another_one' });
      await seenPaid(of);
      const readId = await seenPaidAlone(of);
      await report(of, 'CONFIRMED', { reference: 're_a_third_one', amount: null });
      expect(await refused(of, () => confirm(of, readId, { actor: OTHER_STAFF }))).toEqual(
        notApplicable('REPORT_DISAGREES'),
      );
      await confirm(of, await seenPaidAlone(of), { actor: OTHER_STAFF });
      expect((await refundOf(of))?.status).toBe('COMPLETED');
    });

    test('a payment that moved meanwhile is a stale version', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const version = (await versionOf(of.paymentId)) - 1;
      expect(await refused(of, () => confirm(of, readId, { version }))).toMatchObject({
        code: 'VERSION_CONFLICT',
      });
    });

    test('a payment that moves just before the confirmation takes its lock is a stale version', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const version = await versionOf(of.paymentId);
      let moved = false;
      const raced = racedDatabase(
        db(),
        /commerce\.payments[\s\S]*FOR (NO KEY )?UPDATE/,
        async () => {
          if (moved) return;
          moved = true;
          await inTx((tx) =>
            tx.query('UPDATE commerce.payments SET version = version + 1 WHERE id = $1', [
              of.paymentId,
            ]),
          );
        },
      );
      const step = () =>
        raced.transaction((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId: of.paymentId,
            operationId: of.ask.operationId,
            action: 'CONFIRM',
            reason: 'looked at the provider',
            expectedVersion: version,
            providerReadId: readId,
          }),
        );
      expect(await refused(of, step)).toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(moved).toBe(true);
    });
  });

  describe("the call's own answer said something else than the read", () => {
    /** A report says "not paid" and closes the request, and perhaps the call, first; then the call answers. */
    async function answeredLate(
      own: (of: Asked) => ReturnType<typeof answer>,
      { stops = false, settles = false }: { stops?: boolean; settles?: boolean } = {},
    ) {
      const of = await asked();
      const failing = failingDatabase(db(), 'STOP');
      let answerNow: () => void = () => undefined;
      let started: () => void = () => undefined;
      const gate = new Promise<void>((done) => (answerNow = done));
      const sending = new Promise<void>((done) => (started = done));
      const { gateway, payouts } = fake.providers;
      const slow = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          refund: async (...args: Parameters<typeof gateway.refund>) => {
            started();
            await gate;
            return gateway.refund(...args);
          },
        }),
        payouts,
      });
      fake.scripts.refund.script(own(of));
      const sent = composeFor(failing.database, world, slow, { outbox })
        .providerCalls.advance(of.ask)
        .catch(() => undefined);
      await sending;
      await report(of, 'DECLINED', { settles });
      if (stops) failing.arm();
      answerNow();
      await sent;
      return of;
    }
    const FORTY = usd(4_000n);

    test.each([
      [
        'the only answer',
        async () => {
          const of = await asked();
          fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FORTY));
          await app.providerCalls.advance(of.ask);
          expect(await kindsOf(of)).toEqual(['PROVIDER_FACT_REFUSED:OPEN']);
          return of;
        },
      ],
      ['after a report', () => answeredLate((of) => answer('SUCCEEDED', of.reference, FORTY))],
      [
        'after a report, and nobody compared it yet',
        () => answeredLate((of) => answer('SUCCEEDED', of.reference, FORTY), { stops: true }),
      ],
      [
        'after a report that settled the call',
        () => answeredLate((of) => answer('SUCCEEDED', of.reference, FORTY), { settles: true }),
      ],
      [
        'after a report that settled the call, for another refund',
        () =>
          answeredLate(() => answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, FIFTY), {
            settles: true,
          }),
      ],
      [
        'after a report that settled the call, for another refund that is still on its way',
        () =>
          answeredLate(() => answer('PENDING', `re_${randomUUID().slice(0, 12)}`, FIFTY), {
            settles: true,
          }),
      ],
    ] as const)(
      'another amount or refund: one person cannot confirm it, two people can: %s',
      async (_name, attempt) => settledByTwo(await attempt()),
    );

    test.each(['SUCCEEDED', 'PENDING'] as const)(
      'an answer that names another refund (%s): what the read shows is not taken as this one',
      async (state) => {
        const of = await answeredLate(() =>
          answer(state, `re_${randomUUID().slice(0, 12)}`, FIFTY),
        );
        fake.scripts.getPaymentStatus.script(shows(of));
        await look(of);
        const read = await readOf(of);
        expect(read?.found).toBe('NOTHING');
        expect(await refused(of, () => confirm(of, String(read?.id)))).toMatchObject({
          code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        });
      },
    );

    test.each([
      ['that settled the call: its record still names the amount', false],
      ['that contradicts what settled it: nobody can tell the amount', true],
    ] as const)(
      'an answer saved before its amount was kept, %s: two people settle it',
      async (_name, settles) => {
        const of = await answeredLate((asked) => answer('SUCCEEDED', asked.reference, FORTY), {
          settles,
        });
        await inTx((tx) => forgetAnswerAmounts(tx, of.ask.operationId));
        await settledByTwo(of);
      },
    );

    test.each([false, true])(
      'the same amount and refund does not, also when a report had settled the call (%s): what the read shows is recorded once',
      async (settles) => {
        const of = await answeredLate((asked) => answer('SUCCEEDED', asked.reference, FIFTY), {
          settles,
        });
        await confirm(of, await seenPaid(of));
        expect((await refundOf(of))?.status).toBe('COMPLETED');
        expect(completions()).toHaveLength(1);
      },
    );
  });

  describe('who may confirm', () => {
    test('never the payer and never a member of the company being paid', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const member = randomUUID();
      world.memberships.set(member, [of.job.payeeOrganizationId]);
      const denied = { code: 'COMMERCE_ACTOR_NOT_PERMITTED' };
      expect(
        await refused(of, () => confirm(of, readId, { actor: of.job.payerUserId })),
      ).toMatchObject(denied);
      expect(await refused(of, () => confirm(of, readId, { actor: member }))).toMatchObject(denied);
    });

    test('whoever closed an alert about conflicting answers is refused; a colleague is not', async () => {
      const of = await declined();
      await closeItems(of, OTHER_STAFF);
      // paid, although it was declined: with its own item closed, the report opens an alert
      expect(await report(of, 'CONFIRMED')).toMatchObject({ disposition: 'RECONCILIATION' });
      expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      await closeItems(of, STAFF);
      const readId = await seenPaid(of);
      // two people ended it, and both judged it
      for (const actor of [STAFF, SETTLER]) {
        expect(await refused(of, () => confirm(of, readId, { actor }))).toEqual(
          notApplicable('SECOND_PERSON_NEEDED'),
        );
      }
      // closing the declined item was no judgement about conflicting answers
      await confirm(of, readId, { actor: OTHER_STAFF });
      expect((await refundOf(of))?.status).toBe('COMPLETED');
    });

    test('an alert still open is answered by the confirmation, which closes it', async () => {
      const of = await declined();
      await closeItems(of, OTHER_STAFF);
      await report(of, 'CONFIRMED');
      await confirm(of, await seenPaid(of));
      expect(await kindsOf(of)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:RESOLVED',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
    });
  });

  describe('news after the confirmation', () => {
    async function confirmed(): Promise<Asked> {
      const of = await declined();
      await confirm(of, await seenPaid(of));
      return of;
    }

    test('a late report that it was paid changes nothing and opens nothing, however often it comes', async () => {
      const of = await confirmed();
      const before = await paymentOf(of.paymentId);
      for (let i = 0; i < 2; i += 1) {
        expect(await report(of, 'CONFIRMED')).toMatchObject({ disposition: 'ALREADY_APPLIED' });
      }
      expect(await paymentOf(of.paymentId)).toEqual(before);
      expect(completions()).toHaveLength(1);
    });

    test('a late report that it was not paid moves nothing and reaches a person', async () => {
      const of = await confirmed();
      expect(await report(of, 'DECLINED')).toMatchObject({ disposition: 'RECONCILIATION' });
      expect((await refundOf(of))?.status).toBe('COMPLETED');
      expect(await kindsOf(of)).toEqual([
        'CONFIRMATION_REQUIRED:RESOLVED',
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
    });

    test('a report kept since before the call, which the sweep joins only now, is compared: no second item', async () => {
      const of = await asked();
      expect(await report(of, 'CONFIRMED')).toMatchObject({ disposition: 'HELD' });
      fake.scripts.refund.script(answer('DECLINED', of.reference, null));
      await app.providerCalls.advance(of.ask);
      await confirm(of, await seenPaid(of));
      const [items, refunded] = [await kindsOf(of), await refundOf(of)];
      const swept = await app.jobs.reconcileProviderFacts({
        now: new Date(world.now.getTime() + 60_000),
        factBatch: 1_000,
        intentBatch: 1_000,
      });
      expect(swept.outcomes).toMatchObject({ fact_already_applied: 1 });
      expect(await kindsOf(of)).toEqual(items);
      expect(await refundOf(of)).toEqual(refunded);
    });

    test.each([
      ['the same refund opens nothing', undefined, false, false],
      ['another refund reaches a person', 're_a_different_one', true, false],
      ['the same refund, compared by the next check after a stop', undefined, false, true],
      ['another refund, compared by the next check after a stop', 're_a_different_one', true, true],
    ] as const)(
      "the call's own late answer that it was made: %s",
      async (_name, reference, conflict, stops) => {
        const failing = failingDatabase(db(), 'STOP');
        const of = await asked();
        let answerNow: () => void = () => undefined;
        let started: () => void = () => undefined;
        const gate = new Promise<void>((done) => (answerNow = done));
        const sending = new Promise<void>((done) => (started = done));
        const { gateway, payouts } = fake.providers;
        const slow = registerPaymentProviders({
          gateway: Object.freeze({
            ...gateway,
            refund: async (...args: Parameters<typeof gateway.refund>) => {
              started();
              await gate;
              return gateway.refund(...args);
            },
          }),
          payouts,
        });
        fake.scripts.refund.script(answer('SUCCEEDED', reference ?? of.reference, FIFTY));
        const sent = composeFor(failing.database, world, slow, { outbox })
          .providerCalls.advance(of.ask)
          .then(
            () => 'finished',
            () => 'stopped',
          );
        await sending;
        if (stops) failing.arm();
        await report(of, 'DECLINED');
        await inTx((tx) => lapseTestPaymentCall(tx, of.ask.operationId));
        await confirm(of, await seenPaid(of));
        const before = await kindsOf(of);
        answerNow();
        expect(await sent).toBe(stops ? 'stopped' : 'finished');
        if (stops) {
          // G-COM-002-13: the answer is kept, and the next run compares it once
          expect(await kindsOf(of)).toEqual(before);
          world.now = sweepLater();
          for (let i = 0; i < 2; i += 1) {
            await app.jobs.reconcilePayments({ now: world.now, batch: 1_000 });
          }
        }
        expect(await kindsOf(of)).toEqual(
          conflict ? [...before, 'PROVIDER_ANSWER_CONFLICT:OPEN'].sort() : before,
        );
        expect((await refundOf(of))?.status).toBe('COMPLETED');
      },
    );

    test("the call's own late refusal is compared with the recorded refund and reaches a person", async () => {
      const of = await confirmed();
      const runtime = runtimeFor(db(), world, fake.providers);
      await inTx(async (tx) => {
        const intent = await runtime.intents.lockIntent(tx, of.ask.operationId);
        if (intent === undefined) throw new Error('no intent');
        await compareOnResolvedIntent(
          runtime,
          tx,
          intent,
          {
            kind: 'RESULT',
            result: { status: 'NOT_APPLIED', code: 'PROVIDER_REJECTED', retryable: false },
            replayed: false,
            conflict: false,
          } as never,
          { actor: { type: 'system', id: 'commerce.provider-answer' } },
        );
      });
      expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    });
  });

  describe('two at once', () => {
    const BOTH_OPEN = ['CONFIRMATION_REQUIRED:OPEN', 'PROVIDER_DECLINED:OPEN'];

    test('two confirmations of one read: one records the refund, the other is refused', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await declined();
        const readId = await seenPaid(of);
        const version = await versionOf(of.paymentId);
        appended.length = 0;
        const done = await Promise.allSettled([
          confirm(of, readId, { version }),
          confirm(of, readId, { version, actor: OTHER_STAFF }),
        ]);
        expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(completions()).toHaveLength(1);
        expect((await refundOf(of))?.status).toBe('COMPLETED');
      }
    });

    test('a confirmation and a new refund of everything that was free before: never more than was charged', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await declined();
        const newRefund = async (amount: bigint, version: number) =>
          inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: person(OTHER_STAFF),
              paymentId: of.paymentId,
              expectedVersion: version,
              amount: { amount_minor: Number(amount), currency: 'USD' },
              reason: 'nothing of the work was done',
            }),
          );
        const readId = await seenPaid(of);
        const version = await versionOf(of.paymentId);
        const rest = of.job.price.amountMinor - FIFTY.amountMinor;
        expect((await appRejection(newRefund(rest, version))).details).toEqual({
          precondition: 'EARLIER_REQUEST_UNDECIDED',
        });
        const [confirmed, asked] = await Promise.allSettled([
          confirm(of, readId, { version }),
          newRefund(rest, version),
        ]);
        // the refund shown as paid holds the new one back until it is recorded
        expect([confirmed.status, asked.status]).toEqual(['fulfilled', 'rejected']);
        const recorded = await versionOf(of.paymentId);
        await appRejection(newRefund(rest + 1n, recorded));
        await expect(newRefund(rest, recorded)).resolves.toBeDefined();
        const refunds = (await paymentOf(of.paymentId)).refunds;
        expect(refunds.reduce((sum, r) => sum + r.amount.amount_minor, 0)).toBe(
          Number(of.job.price.amountMinor),
        );
      }
    });

    test('a colleague confirms while the provider is asked again: nothing is left to confirm', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const { gateway, payouts } = fake.providers;
      const during = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          getPaymentStatus: async (...args: Parameters<typeof gateway.getPaymentStatus>) => {
            await confirm(of, readId, { actor: OTHER_STAFF });
            return gateway.getPaymentStatus(...args);
          },
        }),
        payouts,
      });
      const asked = followUpOf(await reconcile(of, 'READ'));
      fake.scripts.getPaymentStatus.script(shows(of));
      const result = await composeFor(db(), world, during, { outbox }).providerCalls.advance(
        asked,
        {
          resolverUserId: STAFF,
        },
      );
      expect(result).toEqual({ kind: 'ALREADY_APPLIED' });
      expect((await kindsOf(of)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
      expect(completions()).toHaveLength(1);
    });

    test('a confirmation and a report that it was not paid: never both without a person seeing it', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const of = await declined();
        const readId = await seenPaid(of);
        const version = await versionOf(of.paymentId);
        const [confirmed] = await Promise.allSettled([
          confirm(of, readId, { version }),
          report(of, 'DECLINED'),
        ]);
        const paid = (await refundOf(of))?.status === 'COMPLETED';
        expect(paid).toBe(confirmed.status === 'fulfilled');
        // confirmed first: the report opened an alert; reported first: the confirmation was refused,
        // and what the read had shown stays open for a person beside the decline
        if (paid) expect(await kindsOf(of)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
        else expect(await kindsOf(of)).toEqual(BOTH_OPEN);
      }
    });

    test('the report first: the confirmation is refused, nothing is recorded as paid, both items stay open', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const version = await versionOf(of.paymentId);
      appended.length = 0;
      expect(await report(of, 'DECLINED')).toMatchObject({ disposition: 'KEPT' });
      const error = await appRejection(confirm(of, readId, { version }));
      expect({ code: error.code, details: error.details }).toEqual(
        notApplicable('REPORT_DISAGREES'),
      );
      expect((await refundOf(of))?.status).toBe('REQUESTED');
      expect(completions()).toEqual([]);
      expect(await kindsOf(of)).toEqual(BOTH_OPEN);
    });
  });

  test('while the refund is still on its way, nobody asks about it, although a report closed its request', async () => {
    const of = await asked();
    let started: () => void = () => undefined;
    let answerNow: () => void = () => undefined;
    const sending = new Promise<void>((done) => (started = done));
    const gate = new Promise<void>((done) => (answerNow = done));
    const { gateway, payouts } = fake.providers;
    const paused = registerPaymentProviders({
      gateway: Object.freeze({
        ...gateway,
        refund: async (...args: Parameters<typeof gateway.refund>) => {
          started();
          await gate;
          return gateway.refund(...args);
        },
      }),
      payouts,
    });
    fake.scripts.refund.script(answer('DECLINED', of.reference, null));
    const sent = composeFor(db(), world, paused, { outbox }).providerCalls.advance(of.ask);
    await sending;
    await report(of, 'DECLINED');
    expect((await intentOf(of))?.resolution).toBe('RECONCILIATION');
    const whileOut = await refused(of, () => reconcile(of, 'READ'));
    // the read's own step, had it been asked for a moment earlier, asks the provider nothing either
    await app.providerCalls.advance({ ...of.ask, read: true }, { resolverUserId: STAFF });
    answerNow();
    await sent;
    expect(whileOut).toEqual(notApplicable('OPEN'));
    expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
    await confirm(of, await seenPaid(of));
    expect((await refundOf(of))?.status).toBe('COMPLETED');
  });

  describe('a declined refund that may be sent again', () => {
    const again = async (of: Asked) => {
      const version = await versionOf(of.paymentId);
      await inTx((tx) => seenUnpaid(tx, of.paymentId));
      return inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          refundId: of.refundId,
          expectedVersion: version,
          reason: 'the account works again',
        }),
      );
    };
    // the stored statuses: the staff screen shows a failed refund as asked for
    const statuses = (of: Asked) =>
      inTx(async (tx) =>
        (await runtimeFor(db(), world, fake.providers).payments.listRefunds(tx, of.paymentId))
          .map((r) => r.status)
          .sort(),
      );

    test('is not sent again once the record showed it paid, whatever a later read says; recorded, it is over', async () => {
      const of = await declined();
      const readId = await seenPaid(of);
      const paid = {
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'REFUND_REPORTED_PAID' },
      };
      expect(await refused(of, () => again(of))).toEqual(paid);
      await confirm(of, readId);
      await appRejection(again(of));
      expect(await statuses(of)).toEqual(['COMPLETED']);
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('sent again already: the read of the first one stops the second before the send, and the first is recorded', async () => {
      const of = await declined();
      const second = await again(of);
      expect(await statuses(of)).toEqual(['FAILED', 'REQUESTED']);
      const readId = await seenPaid(of);
      expect(await statuses(of)).toEqual(['REQUESTED', 'REQUESTED']);
      expect(await app.providerCalls.advance(followUpOf(second))).toMatchObject({
        kind: 'RECONCILIATION',
      });
      expect(fake.scripts.refund.callCount).toBe(1);
      await confirm(of, readId);
      expect((await refundOf(of))?.status).toBe('COMPLETED');
      expect(completions()).toHaveLength(1);
    });

    test('sent again and paid as well: both were paid, so both are recorded, each once', async () => {
      const of = await declined();
      const second = await again(of);
      fake.scripts.refund.script(answer('SUCCEEDED', `${of.reference}_2`, FIFTY));
      await app.providerCalls.advance(followUpOf(second));
      expect(await statuses(of)).toEqual(['COMPLETED', 'FAILED']);
      await confirm(of, await seenPaid(of));
      expect(await statuses(of)).toEqual(['COMPLETED', 'COMPLETED']);
      expect(completions()).toHaveLength(2);
    });
  });

  test('a refund whose answer was lost keeps the ordinary way: its request is open, and its CONFIRM names no read', async () => {
    const of = await asked();
    fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
    await app.providerCalls.advance(of.ask);
    fake.scripts.getPaymentStatus.script(shows(of));
    await look(of);
    expect(await readOf(of)).toBeNull();
    expect(await refused(of, () => confirm(of, randomUUID()))).toEqual(
      notApplicable('READ_REPLACED'),
    );
    await reconcile(of, 'CONFIRM');
    expect((await refundOf(of))?.status).toBe('COMPLETED');
  });
});
