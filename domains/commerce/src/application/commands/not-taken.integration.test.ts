import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook, registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceOutboxEventInput, FollowUp } from '../../contracts/application.js';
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
  approveChange,
  clockWasAhead,
  keptByOldVersion,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  sweepLater,
  seenUnpaid,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * G-COM-002-16 (FIX-COM-005 box 2): the answer to a request was lost and the provider knows nothing about it.
 * Nothing sends it a second time. Once it cannot arrive any more, one person reads the provider's own record and
 * another confirms that it shows that nothing was taken; only then can the card, the raise, the charge or the
 * refund be asked for again.
 */
const WINDOW = 23 * 3_600;
const RAISED = 15_000n;
const REFUNDED = 6_000n;
const AT = new Date('2026-11-27T09:59:58.000Z');
const THIRD_STAFF = randomUUID();
const OPERATIONS = ['authorize', 'adjustAuthorization', 'capture', 'refund'] as const;
type Operation = (typeof OPERATIONS)[number];

interface Asked {
  readonly operation: Operation;
  readonly job: Job;
  readonly id: string;
  readonly hold: string;
  readonly ask: FollowUp;
  readonly amount: Money;
}

const NOT_FOUND = succeed({ found: false as const });
const NO_ANSWER = scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus');

describe('G-COM-002-16: a request whose answer was lost and that never arrived', () => {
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
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
  });

  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const requestOf = async (of: Asked) => {
    const found = (await paymentOf(of.id)).intents.find(
      (i) => i.operation_id === of.ask.operationId,
    );
    if (found === undefined) throw new Error('the request is not shown');
    return found;
  };
  const itemsOf = async (id: string) =>
    (await paymentOf(id)).reconciliation_items.map((i) => `${i.kind}:${i.status}`);
  const age = (of: Asked, seconds: number) =>
    inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, seconds));
  const done = (reference: string, amount: Money) =>
    succeed({ status: 'SUCCEEDED' as const, providerReference: reference, amount, occurredAt: AT });

  async function newPayment(job: Job) {
    return (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment.id;
  }

  /** What each kind of request is asked for by, the first time and again. */
  async function askFor(operation: Operation, job: Job, id: string, actor = STAFF) {
    const { version } = await paymentOf(id);
    const of = { paymentId: id, expectedVersion: version };
    const asked = await inTx((tx) => {
      switch (operation) {
        case 'authorize':
          return app.commands.authorizePayment(tx, {
            ...of,
            actor: person(job.payerUserId),
            paymentMethodReference: 'pm_test_1',
          });
        case 'adjustAuthorization':
          return app.commands.adjustAuthorization(tx, { ...of, actor: person(job.payerUserId) });
        case 'capture':
          return app.commands.capturePayment(tx, {
            ...of,
            actor: person(actor),
            reason: 'the work is done',
          });
        case 'refund':
          return app.commands.refundPayment(tx, {
            ...of,
            actor: person(actor),
            amount: { amount_minor: Number(REFUNDED), currency: 'USD' },
            reason: 'the customer gets it back',
          });
      }
    });
    return followUpOf(asked);
  }

  /** A request whose answer was lost. */
  async function lost(
    operation: Operation,
    failure: typeof PROVIDER_OUTCOME_UNKNOWN = PROVIDER_OUTCOME_UNKNOWN,
  ): Promise<Asked> {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const id = await newPayment(job);
    if (operation !== 'authorize') {
      fake.scripts.authorize.script(done(hold, job.price));
      await app.providerCalls.advance(await askFor('authorize', job, id));
    }
    if (operation === 'adjustAuthorization') approveChange(world, job, usd(RAISED));
    if (operation === 'refund') {
      fake.scripts.capture.script(done(hold, job.price));
      await app.providerCalls.advance(await askFor('capture', job, id));
    }
    const ask = await askFor(operation, job, id);
    fake.scripts[operation].script(scriptedFailure(failure, operation));
    expect(await app.providerCalls.advance(ask)).toMatchObject({ resolved: false });
    const amount =
      operation === 'adjustAuthorization'
        ? usd(RAISED)
        : operation === 'refund'
          ? usd(REFUNDED)
          : job.price;
    return { operation, job, id, hold, ask, amount };
  }

  /** What the provider shows of a hold: it still stands, and how much it keeps. */
  const held = (amount: Money) =>
    succeed({ found: false as const, holdStands: true as const, heldAmount: amount });
  /** The hold was cancelled or ran out, and was never charged. */
  const gone = (of: Asked) =>
    succeed({
      found: true as const,
      subject: 'CAPTURE' as const,
      status: 'DECLINED' as const,
      providerReference: of.hold,
      amount: null,
      occurredAt: AT,
    });

  /** The provider's own record when this request never arrived. */
  function untouched(of: Asked) {
    switch (of.operation) {
      case 'authorize':
      case 'refund':
        return succeed({ found: false as const, nothingTaken: true as const });
      case 'adjustAuthorization':
      case 'capture':
        return held(of.job.price);
    }
  }

  async function reconcile(
    of: Asked,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM_NOT_TAKEN',
    actor: string,
    providerReadId?: string,
  ) {
    const { version } = await paymentOf(of.id);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.id,
        operationId: of.ask.operationId,
        action,
        reason: 'what became of it',
        expectedVersion: version,
        ...(providerReadId === undefined ? {} : { providerReadId }),
      }),
    );
  }

  /** One person's question; `null`: too early, so the provider is not asked for the proof. */
  async function look(of: Asked, shows: unknown = untouched(of), actor = STAFF) {
    // the request is asked about first, and for a charge or a raise its hold is read for a result to confirm
    const others = of.operation === 'capture' || of.operation === 'adjustAuthorization' ? 2 : 1;
    fake.scripts.getPaymentStatus.script(
      ...(Array.from({ length: others }, () => NOT_FOUND) as never[]),
      ...(shows === null ? [] : [shows as never]),
    );
    if (of.operation === 'refund' && shows !== null) {
      fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
    }
    const sent = fake.scripts[of.operation].callCount;
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', actor)), {
      resolverUserId: actor,
    });
    expect(fake.scripts[of.operation].callCount).toBe(sent);
    return (await requestOf(of)).not_taken?.read ?? null;
  }

  const confirm = async (of: Asked, actor = OTHER_STAFF) =>
    reconcile(of, 'CONFIRM_NOT_TAKEN', actor, (await requestOf(of)).not_taken?.read?.id);
  /** The charge asked for once more, by this person. */
  const chargeAgain = async (of: Asked, actor: string) => {
    const { version } = await paymentOf(of.id);
    return inTx((tx) =>
      app.commands.retryDeclinedCapture(tx, {
        actor: person(actor),
        paymentId: of.id,
        expectedVersion: version,
        reason: 'the card was not charged',
      }),
    );
  };
  const closeConflict = async (of: Asked) => {
    const item = (await paymentOf(of.id)).reconciliation_items.find(
      (i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && i.status === 'OPEN',
    );
    if (item === undefined) throw new Error('no conflict is open');
    await inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(OTHER_STAFF),
        paymentId: of.id,
        reconciliationItemId: item.id,
        reason: 'looked at the provider',
        expectedVersion: item.version,
      }),
    );
  };
  const refusalOf = async (act: Promise<unknown>) => (await appRejection(act)).details;

  async function report(data: Omit<Parameters<typeof paymentWebhookData>[0], 'occurredAt'>) {
    const eventId = `evt_${randomUUID()}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({ ...data, occurredAt: AT }),
    );
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      await app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      );
    });
  }

  describe('a first hold that did arrive and is cancelled at the provider, while nothing told of it (G-COM-005-46)', () => {
    const cancelled = (of: Asked) => succeed({ found: false as const, holdGone: of.hold });
    const holdReported = (of: Asked, providerReference: string) =>
      report({
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference,
        amount: of.amount,
        operationId: of.ask.operationId,
      });

    test('two people end it, never earlier than for one that did not arrive, and a new card is taken', async () => {
      const appended: CommerceOutboxEventInput[] = [];
      const announced = (paymentId: string) =>
        appended.filter((e) => e.aggregate_id === paymentId).map((e) => e.event_type);
      app = composeFor(db(), world, fake.providers, {
        outbox: {
          async append(tx, input) {
            await tx.query('SELECT 1');
            appended.push(input);
            return input;
          },
        },
      });
      const of = await lost('authorize');
      expect(await look(of, null)).toBeNull();
      await age(of, WINDOW + 1);
      const read = await look(of, cancelled(of));
      expect(read).toMatchObject({ nothing_taken: true, hold_gone: true, read_by_user_id: STAFF });
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      await confirm(of);
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect(await itemsOf(of.id)).toEqual(['PROVIDER_OUTCOME_UNKNOWN:RESOLVED']);
      // no card was declined, so nothing is announced that counts against the homeowner
      expect(announced(of.id)).not.toContain('fixora.commerce.payment_authorization_failed');
      const next = await newPayment(of.job);
      fake.scripts.authorize.script(done('pi_next', of.job.price));
      await app.providerCalls.advance(await askFor('authorize', of.job, next));
      expect((await paymentOf(next)).state).toBe('AUTHORIZED');
      expect(announced(next)).toContain('fixora.commerce.payment_authorized');
    });

    test('a report of another hold since the look: that look is not confirmed', async () => {
      const of = await lost('authorize');
      await age(of, WINDOW + 1);
      await look(of, cancelled(of));
      await holdReported(of, 'pi_another');
      expect(await refusalOf(confirm(of))).toBeDefined();
      expect((await paymentOf(of.id)).state).not.toBe('AUTH_FAILED');
    });

    test('the look keeps which hold it saw, and the confirmation is of that very look', async () => {
      const of = await lost('authorize');
      await age(of, WINDOW + 1);
      const first = await look(of, cancelled(of));
      const seen = async () =>
        inTx(async (tx) =>
          (
            await tx.query<{ hold: string }>(
              `SELECT h.provider_reference AS hold FROM commerce.not_taken_read_holds h
                 JOIN commerce.not_taken_reads r ON r.id = h.read_id WHERE r.operation_id = $1`,
              [of.ask.operationId],
            )
          ).rows.map((row) => row.hold),
        );
      expect(await seen()).toEqual([of.hold]);
      // a newer look that shows nothing clear, for example a second hold beside it, takes its place
      const unclear = scriptedFailure(PROVIDER_INVALID_RESPONSE, 'getPaymentStatus');
      expect(await look(of, unclear)).toMatchObject({ nothing_taken: false, hold_gone: false });
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, first?.id))).toEqual({
        reason: 'READ_REPLACED',
      });
      expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      expect((await paymentOf(of.id)).state).toBe('AUTHORIZATION_PENDING');
    });

    describe('reports about the very hold that the look showed gone, after the end', () => {
      const ended = async () => {
        const of = await lost('authorize');
        await age(of, WINDOW + 1);
        await look(of, cancelled(of));
        await confirm(of);
        return of;
      };
      const tell = (of: Asked, over: Partial<Parameters<typeof report>[0]>) =>
        report({
          subject: 'AUTHORIZATION',
          outcome: 'CONFIRMED',
          providerReference: of.hold,
          amount: null,
          ...over,
        } as never);
      const newCard = async (of: Asked) => askFor('authorize', of.job, await newPayment(of.job));

      test.each([
        ['without our request', false],
        ['with our request too', true],
      ])(
        'it only says that the hold is gone, %s: no item, and a new card is taken',
        async (_what, named) => {
          const of = await ended();
          const before = await itemsOf(of.id);
          await tell(of, {});
          await tell(of, { outcome: 'DECLINED' });
          if (named) await tell(of, { outcome: 'DECLINED', operationId: of.ask.operationId });
          await app.jobs.reconcileProviderFacts({ now: sweepLater(), factBatch: 1000 });
          expect(await itemsOf(of.id)).toEqual(before);
          const unmatched = await inTx(async (tx) =>
            (
              await tx.query<{ outcome: string }>(
                `SELECT s.outcome FROM commerce.provider_event_fact_sweeps s
                   JOIN commerce.provider_events e ON e.id = s.provider_event_id
                  WHERE e.provider_object_reference = $1`,
                [of.hold],
              )
            ).rows.map((row) => row.outcome),
          );
          expect(unmatched).not.toContain('AWAITING_PERSON');
          expect(unmatched.length).toBeGreaterThan(0);
          await newCard(of);
        },
      );

      test.each([
        ['it stands', 'AUTHORIZATION'],
        ['it was charged', 'CAPTURE'],
      ] as const)(
        'it says that %s: a person is told, and no new card is taken',
        async (_what, subject) => {
          const of = await ended();
          // a charge made by hand at the provider names no request
          const named = subject === 'CAPTURE' ? {} : { operationId: of.ask.operationId };
          await tell(of, { subject, amount: of.amount, ...named });
          expect(await itemsOf(of.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
          await appRejection(newCard(of));
        },
      );

      test('it is about another hold of our request, also without an amount: a person is told', async () => {
        const of = await ended();
        await tell(of, { providerReference: 'pi_another', operationId: of.ask.operationId });
        expect(await itemsOf(of.id)).toContain('PROVIDER_OUTCOME_UNKNOWN:OPEN');
      });
    });

    test('another hold is reported after the end: a person is told', async () => {
      const of = await lost('authorize');
      await age(of, WINDOW + 1);
      await look(of, cancelled(of));
      await confirm(of);
      await holdReported(of, 'pi_another');
      expect(await itemsOf(of.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    });
  });

  describe.each(OPERATIONS)('%s', (operation) => {
    test('two people end it, nothing is sent meanwhile, and then it can be asked for again', async () => {
      const of = await lost(operation);
      // it may still arrive: the question sends nothing, and there is nothing to confirm
      expect(await look(of, null)).toBeNull();
      const early = (await requestOf(of)).not_taken;
      expect(Date.parse(early?.possible_from ?? '')).toBeGreaterThan(Date.now());
      expect(await refusalOf(reconcile(of, 'SEND_AGAIN', STAFF))).toMatchObject({
        reason: 'NOTHING_TO_SEND',
      });
      expect(
        await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, randomUUID())),
      ).toEqual({ reason: 'READ_REPLACED' });
      if (operation !== 'capture') {
        // the dead end that this test is about
        await appRejection(askFor(operation, of.job, of.id, THIRD_STAFF));
      }

      await age(of, WINDOW + 1);
      const read = await look(of);
      expect(read).toMatchObject({ nothing_taken: true, read_by_user_id: STAFF });
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      expect((await requestOf(of)).resolution).toBeNull();
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });

      const after = await requestOf(of);
      expect(after).toMatchObject({ resolution: 'RECONCILIATION', not_taken: null });
      expect(after.not_taken_at).not.toBeNull();
      expect((await itemsOf(of.id)).sort()).toEqual(
        operation === 'capture' || operation === 'refund'
          ? ['PROVIDER_NOT_APPLIED:OPEN', 'PROVIDER_OUTCOME_UNKNOWN:RESOLVED']
          : ['PROVIDER_OUTCOME_UNKNOWN:RESOLVED'],
      );
      const audit = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (row) => row.resource_id === of.id && row.action === 'payment.reconcile.confirm-not-taken',
      );
      expect(audit).toMatchObject([
        { after_summary: { operation_id: of.ask.operationId, read_by_user_id: STAFF } },
      ]);
      // once only
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', THIRD_STAFF, read?.id))).toEqual({
        reason: 'RESOLVED',
      });

      await again(of);
      // what was still owed is asked for, so nothing says so any more
      expect(await itemsOf(of.id)).not.toContain('PROVIDER_NOT_APPLIED:OPEN');
    });

    test('a read that proves nothing cannot be confirmed: not found, no answer, or an older one', async () => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      const proof = await look(of);
      for (const shows of [NOT_FOUND, NO_ANSWER]) {
        expect(await look(of, shows)).toMatchObject({ nothing_taken: false });
        expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
      }
      // the older one did, and is not the newest any more
      expect(await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, proof?.id))).toEqual({
        reason: 'READ_REPLACED',
      });
      expect((await requestOf(of)).resolution).toBeNull();
    });

    test.each([
      ['a report about the request after the read', false],
      ['the same after the clock was set back (G-COM-005-39)', true],
    ])('%s: it is not confirmed', async (_name, setBack) => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      await look(of);
      if (setBack) await inTx((tx) => clockWasAhead(tx, of.id));
      // a report that does not fit: it settles nothing, and says that the provider knows the request
      await report({
        subject: (
          {
            authorize: 'AUTHORIZATION',
            adjustAuthorization: 'AUTHORIZATION_ADJUSTMENT',
            capture: 'CAPTURE',
            refund: 'REFUND',
          } as const
        )[operation],
        outcome: 'CONFIRMED',
        providerReference:
          operation === 'authorize' || operation === 'refund'
            ? `x_${randomUUID().slice(0, 12)}`
            : of.hold,
        amount: usd(of.amount.amountMinor - 1n),
        operationId: of.ask.operationId,
      });
      const read = (await requestOf(of)).not_taken?.read;
      const refused = await refusalOf(
        reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id ?? randomUUID()),
      );
      expect(refused).toEqual({ reason: 'REPORT_DISAGREES' });
      expect((await requestOf(of)).not_taken_at).toBeNull();
    });

    test('never by or for the homeowner or the company, nor without naming a read', async () => {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      const read = await look(of);
      const before = await paymentOf(of.id);
      world.memberships.set(THIRD_STAFF, [of.job.payeeOrganizationId]);
      for (const actor of [of.job.payerUserId, THIRD_STAFF]) {
        await appRejection(reconcile(of, 'CONFIRM_NOT_TAKEN', actor, read?.id));
      }
      await appRejection(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF));
      expect(await paymentOf(of.id)).toEqual(before);
      world.memberships.delete(THIRD_STAFF);
    });
  });

  test.each(['capture', 'refund'] as const)(
    '%s: not taken twice and closed after 23 hours: no answer proves it, and two people still can',
    async (operation) => {
      const of = await lost(operation, PROVIDER_UNAVAILABLE);
      fake.scripts[operation].script(scriptedFailure(PROVIDER_UNAVAILABLE, operation));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'SEND_AGAIN', STAFF)));
      expect(fake.scripts[operation].callCount).toBe(2);
      await age(of, WINDOW + 1);
      // the question closes it, asks what became of it, and then for the proof
      fake.scripts.getPaymentStatus.script(NOT_FOUND, untouched(of));
      if (operation === 'refund') {
        const none = succeed({ complete: true as const, refunds: [] });
        fake.scripts.listRefunds.script(none, none);
      }
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
        resolverUserId: STAFF,
      });
      expect(await requestOf(of)).toMatchObject({
        resolution: 'RECONCILIATION',
        not_taken: { read: { nothing_taken: true } },
      });
      await confirm(of);
      if (operation === 'capture') {
        // whoever confirmed it does not also charge the card, whatever kind of item showed the request
        expect(await refusalOf(chargeAgain(of, OTHER_STAFF))).toMatchObject({
          precondition: 'SECOND_PERSON_NEEDED',
        });
      }
      await again(of);
    },
  );

  test('a refund at the provider that Fixora does not know: it may be this one', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    fake.scripts.getPaymentStatus.script(NOT_FOUND, untouched(of));
    fake.scripts.listRefunds.script(
      succeed({
        complete: true as const,
        refunds: [{ providerReference: 're_unknown', amount: of.amount, status: 'SUCCEEDED' }],
      }),
    );
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: false });
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    // a person is told, and only a newer list that agrees with the records lets it be ended
    expect(await itemsOf(of.id)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    expect(await look(of)).toMatchObject({ nothing_taken: true });
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
    expect(await itemsOf(of.id)).not.toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    // whoever saw the list agree does not ask for the refund as well
    expect(await refusalOf(askFor('refund', of.job, of.id, STAFF))).toMatchObject({
      precondition: 'SECOND_PERSON_NEEDED',
    });
    await again(of);
  });

  test('G-COM-005-39: the clock is set back, and then a refund that nobody knows is reported: only a newer read ends this one', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    expect(await look(of)).toMatchObject({ nothing_taken: true });
    await inTx((tx) => clockWasAhead(tx, of.id));
    await report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: `re_${randomUUID().slice(0, 12)}`,
      amount: of.amount,
      operationId: null,
    });
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
    expect(await look(of)).toMatchObject({ nothing_taken: true });
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
  });

  test('G-COM-005-39: the clock is set back: a read that proves nothing ends the proof before it, and a new proof counts', async () => {
    const of = await lost('authorize');
    await age(of, WINDOW + 1);
    const proof = async () => (await requestOf(of)).not_taken?.read?.nothing_taken;
    await look(of);
    expect(await proof()).toBe(true);
    await inTx((tx) => clockWasAhead(tx, of.id));
    await look(of, NOT_FOUND);
    expect(await proof()).toBe(false);
    await inTx((tx) => clockWasAhead(tx, of.id));
    await look(of);
    expect(await proof()).toBe(true);
  });

  test('G-COM-005-39: a read that the version before the counter makes during a deploy ends the proof before it, and is none itself', async () => {
    const of = await lost('authorize');
    await age(of, WINDOW + 1);
    for (const answered of [undefined, NOT_FOUND]) {
      await look(of);
      await look(of, answered);
      await inTx((tx) => keptByOldVersion(tx, { paymentId: of.id }));
      expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: false });
      expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    }
    await look(of);
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
  });

  test('reads that overlap: one that began before the other was kept proves nothing', async () => {
    const of = await lost('authorize');
    await age(of, WINDOW + 1);
    const { intents, providerEvents } = runtimeFor(db(), world, fake.providers);
    const start = () => inTx((tx) => providerEvents.providerAskStart(tx));
    const keep = (nothingTaken: boolean, started: Awaited<ReturnType<typeof start>>) =>
      inTx((tx) =>
        intents.recordNotTakenCheck(tx, {
          id: randomUUID(),
          paymentId: of.id,
          operationId: of.ask.operationId,
          readByUserId: STAFF,
          nothingTaken,
          holdGone: false,
          ...started,
          shownHolds: [],
        }),
      );
    // the first one is slow: it began before the second, and is kept after the second began
    const [slow, other] = [await start(), await start()];
    await keep(false, slow);
    await keep(true, other);
    expect((await requestOf(of)).not_taken?.read).toMatchObject({ nothing_taken: false });
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'NOTHING_TO_CONFIRM' });
    expect(await look(of)).toMatchObject({ nothing_taken: true });
    expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
  });

  const listed = (refunds: readonly { providerReference: string; amount: Money }[] = []) =>
    succeed({
      complete: true as const,
      refunds: refunds.map((r) => ({ ...r, status: 'SUCCEEDED' as const })),
    });
  const conflicts = async (id: string) =>
    (await itemsOf(id)).filter((i) => i === 'PROVIDER_ANSWER_CONFLICT:OPEN').length;

  /** Somebody's question whose last answer from the provider is on its way until `arrive`. */
  async function slowLook(of: Asked, shows: unknown, unknownRefund?: string) {
    const { gateway, payouts } = fake.providers;
    const others = of.operation === 'capture' || of.operation === 'adjustAuthorization' ? 2 : 1;
    const before = fake.scripts.getPaymentStatus.callCount;
    let release: () => void = () => undefined;
    let begun: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = composeFor(
      db(),
      world,
      registerPaymentProviders({
        payouts,
        gateway: Object.freeze({
          ...gateway,
          getPaymentStatus: async (...input: Parameters<typeof gateway.getPaymentStatus>) => {
            const answer = await gateway.getPaymentStatus(...input);
            if (fake.scripts.getPaymentStatus.callCount === before + others + 1) {
              begun();
              await gate;
            }
            return answer;
          },
        }),
      }),
    );
    fake.scripts.getPaymentStatus.script(
      ...(Array.from({ length: others }, () => NOT_FOUND) as never[]),
      shows as never,
    );
    const asked = followUpOf(await reconcile(of, 'READ', THIRD_STAFF));
    const late = runWithContext({ correlation_id: randomUUID() }, () =>
      slow.providerCalls.advance(asked, { resolverUserId: THIRD_STAFF }),
    );
    await started;
    return async () => {
      if (of.operation === 'refund') {
        fake.scripts.listRefunds.script(
          listed(
            unknownRefund === undefined
              ? []
              : [{ providerReference: unknownRefund, amount: of.amount }],
          ),
        );
      }
      release();
      await late;
    };
  }

  /** What the provider shows once the request did arrive. */
  function arrived(of: Asked) {
    if (of.operation === 'adjustAuthorization') return held(of.amount);
    return succeed({
      found: true as const,
      subject: ({ authorize: 'AUTHORIZATION', capture: 'CAPTURE', refund: 'REFUND' } as const)[
        of.operation
      ],
      status: 'SUCCEEDED' as const,
      providerReference: of.hold,
      amount: of.amount,
      occurredAt: AT,
    });
  }

  describe.each(OPERATIONS)(
    '%s: a slow read that is kept after two people ended it',
    (operation) => {
      test('it shows the request after all: a person is told', async () => {
        const of = await lost(operation);
        await age(of, WINDOW + 1);
        const arrive = await slowLook(of, arrived(of));
        await look(of);
        await confirm(of);
        expect(await conflicts(of.id)).toBe(0);
        await arrive();
        expect(await conflicts(of.id)).toBe(1);
      });

      test('it proves nothing: it says nothing against the proof, and the way on stays open', async () => {
        const of = await lost(operation);
        await age(of, WINDOW + 1);
        const arrive = await slowLook(of, NOT_FOUND);
        await look(of);
        await confirm(of);
        await arrive();
        expect(await conflicts(of.id)).toBe(0);
        await again(of);
      });

      test('it was waiting for the confirmation itself: it sees it, and a person is told', async () => {
        const of = await lost(operation);
        await age(of, WINDOW + 1);
        const arrive = await slowLook(of, arrived(of));
        await look(of);
        const { version, readId } = await toConfirm(of);
        let late: Promise<void> | undefined;
        await inTx(async (tx) => {
          await app.commands.reconcilePayment(tx, confirmation(of, OTHER_STAFF, version, readId));
          late = arrive();
          await someoneWaits();
        });
        await late;
        expect((await requestOf(of)).not_taken_at).not.toBeNull();
        expect(await conflicts(of.id)).toBe(1);
      });

      test('two people confirm it at the same moment: one does, and the other one reads that it is done', async () => {
        const of = await lost(operation);
        await age(of, WINDOW + 1);
        await look(of);
        const { version, readId } = await toConfirm(of);
        let second: Promise<unknown> | undefined;
        await inTx(async (tx) => {
          await app.commands.reconcilePayment(tx, confirmation(of, OTHER_STAFF, version, readId));
          second = appRejection(
            inTx((other) =>
              app.commands.reconcilePayment(other, confirmation(of, THIRD_STAFF, version, readId)),
            ),
          );
          await someoneWaits();
        });
        expect(await second).toMatchObject(
          // a payment that moved with it has a new version, and that is asked first
          operation === 'authorize'
            ? { code: 'VERSION_CONFLICT' }
            : { details: { reason: 'RESOLVED' } },
        );
        await again(of);
      });
    },
  );

  const toConfirm = async (of: Asked) => ({
    version: (await paymentOf(of.id)).version,
    readId: (await requestOf(of)).not_taken?.read?.id,
  });
  const confirmation = (of: Asked, actor: string, expectedVersion: number, readId?: string) => ({
    actor: person(actor),
    paymentId: of.id,
    operationId: of.ask.operationId,
    action: 'CONFIRM_NOT_TAKEN' as const,
    reason: 'what became of it',
    expectedVersion,
    providerReadId: readId,
  });
  /** Another transaction of this database really waits for a lock. */
  const someoneWaits = async () => {
    await expect
      .poll(
        async () =>
          inTx(async (tx) => {
            const { rows } = await tx.query<{ readonly waits: boolean }>(
              `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock') AS waits`,
            );
            return rows[0]?.waits;
          }),
        { timeout: 10_000, interval: 20 },
      )
      .toBe(true);
  };

  test('refund: the slow read shows a refund that nobody knows: the list is read again before another one', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    const arrive = await slowLook(of, untouched(of), 're_unknown');
    await look(of);
    await confirm(of);
    await arrive();
    expect(await conflicts(of.id)).toBe(1);
    await closeConflict(of);
    expect(await refusalOf(askFor('refund', of.job, of.id, THIRD_STAFF))).toMatchObject({
      precondition: 'EARLIER_REFUND_NOT_CHECKED',
    });
    // nothing else is left to ask about it, so a question reads the provider's list again
    expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
    fake.scripts.listRefunds.script(listed());
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    // one person saw it, so somebody else may ask for the refund; a second one may still look
    expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
    await again(of);
  });

  describe('a raise whose hold is gone from the card and was never charged', () => {
    const cancelJob = (job: Job) => {
      const scope = world.scopes.get(job.workOrderId);
      if (scope === undefined) throw new Error('no scope');
      world.scopes.set(job.workOrderId, { ...scope, workOrderState: 'CANCELLED' });
    };

    test('two people end it with its payment, and the homeowner pays with a new card', async () => {
      const of = await lost('adjustAuthorization');
      // the dead end: no new payment, no charge and no other raise
      await appRejection(newPayment(of.job));
      await appRejection(askFor('capture', of.job, of.id));
      await appRejection(askFor('adjustAuthorization', of.job, of.id));
      await age(of, WINDOW + 1);
      expect(await look(of, gone(of))).toMatchObject({ nothing_taken: true, hold_gone: true });
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      expect((await confirm(of)).data).toMatchObject({ payment: { state: 'AUTH_FAILED' } });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([]);

      const next = await newPayment(of.job);
      const hold = `pi_${randomUUID().slice(0, 12)}`;
      fake.scripts.authorize.script(done(hold, of.amount));
      expect(
        await app.providerCalls.advance(await askFor('authorize', of.job, next)),
      ).toMatchObject({ kind: 'APPLIED' });
      fake.scripts.capture.script(done(hold, of.amount));
      expect(await app.providerCalls.advance(await askFor('capture', of.job, next))).toMatchObject({
        kind: 'APPLIED',
      });
      expect((await paymentOf(next)).state).toBe('CAPTURED');
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('the job was cancelled: once it is ended nothing is left to free', async () => {
      const of = await lost('adjustAuthorization');
      cancelJob(of.job);
      await age(of, WINDOW + 1);
      await look(of, gone(of));
      await confirm(of);
      await app.jobs.releaseHolds({ now: world.now });
      expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
      expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    });

    test.each(['before', 'after'] as const)(
      'it was reported as charged %s the read: nobody ends it',
      async (when) => {
        const of = await lost('adjustAuthorization');
        await age(of, WINDOW + 1);
        const charged = () =>
          report({
            subject: 'CAPTURE',
            outcome: 'CONFIRMED',
            providerReference: of.hold,
            amount: of.job.price,
          });
        if (when === 'before') await charged();
        await look(of, gone(of));
        if (when === 'after') await charged();
        expect(await refusalOf(confirm(of))).toEqual({ reason: 'REPORT_DISAGREES' });
        expect((await paymentOf(of.id)).state).toBe('AUTHORIZED');
        await appRejection(newPayment(of.job));
      },
    );

    test('reported as charged after it was ended: no other card is held', async () => {
      const of = await lost('adjustAuthorization');
      await age(of, WINDOW + 1);
      await look(of, gone(of));
      await confirm(of);
      const next = await newPayment(of.job);
      await report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: of.job.price,
      });
      await appRejection(askFor('authorize', of.job, next));
    });

    test('the newest read counts: gone and then standing again leaves the payment as it is', async () => {
      const of = await lost('adjustAuthorization');
      await age(of, WINDOW + 1);
      await look(of, gone(of));
      expect(await look(of)).toMatchObject({ nothing_taken: true, hold_gone: false });
      expect((await confirm(of)).data).toMatchObject({ payment: { state: 'AUTHORIZED' } });
    });

    test('the database refuses "gone" for a read that proves nothing', async () => {
      const of = await lost('adjustAuthorization');
      await expect(
        inTx((tx) =>
          runtimeFor(db(), world, fake.providers).intents.recordNotTakenCheck(tx, {
            id: randomUUID(),
            paymentId: of.id,
            operationId: of.ask.operationId,
            readByUserId: STAFF,
            nothingTaken: false,
            holdGone: true,
            startedAt: new Date(),
            startedOrder: 1,
            shownHolds: [],
          }),
        ),
      ).rejects.toThrow();
    });
  });

  test('a second raise that never arrived is ended by the amount of the first one', async () => {
    const of = await lost('adjustAuthorization');
    await age(of, WINDOW + 1);
    await look(of);
    await confirm(of);
    await again(of);
    const more = usd(RAISED + 2_500n);
    approveChange(world, of.job, more);
    const ask = await askFor('adjustAuthorization', of.job, of.id);
    fake.scripts.adjustAuthorization.script(
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'adjustAuthorization'),
    );
    await app.providerCalls.advance(ask);
    const second = { ...of, ask, amount: more };
    await age(second, WINDOW + 1);
    expect(await look(second, held(of.job.price))).toMatchObject({ nothing_taken: false });
    expect(await look(second, held(of.amount))).toMatchObject({ nothing_taken: true });
    await confirm(second);
    await again(second);
  });

  test('a charge that was ended: the hold of a job that ends then is freed', async () => {
    const of = await lost('capture');
    await age(of, WINDOW + 1);
    const scope = world.scopes.get(of.job.workOrderId);
    if (scope === undefined) throw new Error('no scope');
    world.scopes.set(of.job.workOrderId, { ...scope, workOrderState: 'CANCELLED' });
    await app.jobs.releaseHolds({ now: world.now });
    expect(fake.scripts.releaseAuthorization.callCount).toBe(0);
    await look(of);
    await confirm(of);
    fake.scripts.releaseAuthorization.script(
      succeed({
        status: 'SUCCEEDED' as const,
        providerReference: of.hold,
        amount: of.job.price,
        occurredAt: AT,
        holdAlreadyEnded: false,
      }),
    );
    await app.jobs.releaseHolds({ now: world.now });
    expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
  });

  test('a first hold that was never sent is not sent by a person: the card is entered again', async () => {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const id = await newPayment(job);
    const ask = await askFor('authorize', job, id);
    const of = {
      operation: 'authorize' as const,
      job,
      id,
      hold: 'pi_none',
      ask,
      amount: job.price,
    };
    expect(await refusalOf(reconcile(of, 'SEND_AGAIN', STAFF))).toMatchObject({
      reason: 'NOTHING_TO_SEND',
    });
    expect(fake.scripts.authorize.callCount).toBe(0);
  });

  describe('a refund that was ended is still owed', () => {
    const asPayer = async (of: Asked) =>
      (await app.queries.getPayment({ kind: 'payer', userId: of.job.payerUserId }, of.id)).refunds;
    const later = () => (world.now = new Date(world.now.getTime() + 60_000));
    const refundOf = async (of: Asked, amount: bigint) => {
      later();
      const { version } = await paymentOf(of.id);
      const ask = followUpOf(
        await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.id,
            expectedVersion: version,
            amount: { amount_minor: Number(amount), currency: 'USD' },
            reason: 'the customer gets it back',
          }),
        ),
      );
      fake.scripts.refund.script(done(`re_${randomUUID().slice(0, 12)}`, usd(amount)));
      expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
    };
    const endRefund = async () => {
      const of = await lost('refund');
      expect((await asPayer(of))[0]).not.toHaveProperty('not_paid');
      await age(of, WINDOW + 1);
      await look(of);
      await confirm(of);
      return of;
    };

    test('a later refund that took nothing either does not count as covering it', async () => {
      const of = await endRefund();
      // a smaller one, whose answer is lost as well, and which two people end
      later();
      const { version } = await paymentOf(of.id);
      const ask = followUpOf(
        await inTx((tx) =>
          app.commands.refundPayment(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.id,
            expectedVersion: version,
            amount: { amount_minor: Number(REFUNDED - 1_000n), currency: 'USD' },
            reason: 'a part of it first',
          }),
        ),
      );
      fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
      await app.providerCalls.advance(ask);
      const second = { ...of, ask };
      await age(second, WINDOW + 1);
      await look(second);
      await confirm(second);
      const owed = async () =>
        (await itemsOf(of.id)).filter((i) => i === 'PROVIDER_NOT_APPLIED:OPEN').length;
      expect(await owed()).toBe(2);
      // together the two later ones would reach the first one's amount, but only this one gives money back
      await refundOf(of, 1_000n);
      expect(await owed()).toBe(2);
      // each item names its own refund
      const { refunds, reconciliation_items: items } = await paymentOf(of.id);
      const named = items.filter((i) => i.status === 'OPEN').map((i) => i.refund_id);
      expect(new Set(named)).toEqual(new Set([refunds[0]?.id, refunds[1]?.id]));
      expect(await asPayer(of)).toMatchObject([
        { not_paid: 'OWED', amount: { amount_minor: Number(REFUNDED) } },
        { not_paid: 'OWED' },
        { status: 'COMPLETED' },
      ]);
    });

    test('the homeowner reads that it did not go through, until a later refund covers it', async () => {
      const of = await endRefund();
      expect(await asPayer(of)).toMatchObject([
        { status: 'REQUESTED', not_paid: 'OWED', amount: { amount_minor: Number(REFUNDED) } },
      ]);
      expect(await itemsOf(of.id)).toContain('PROVIDER_NOT_APPLIED:OPEN');
      // a part of it: the rest is still owed, and staff are still told
      await refundOf(of, REFUNDED - 1_000n);
      expect(await asPayer(of)).toMatchObject([{ not_paid: 'OWED' }, { status: 'COMPLETED' }]);
      expect(await itemsOf(of.id)).toContain('PROVIDER_NOT_APPLIED:OPEN');
      await refundOf(of, 1_000n);
      expect((await asPayer(of)).map((r) => r.status)).toEqual(['COMPLETED', 'COMPLETED']);
      // staff go on seeing all three, and that nothing is left to do
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ not_paid: 'CLOSED' }, {}, {}]);
      expect(await itemsOf(of.id)).not.toContain('PROVIDER_NOT_APPLIED:OPEN');
    });

    test('whoever confirmed it does not ask for that money again, by neither command; who only asked the provider may (OD-COM-002-05)', async () => {
      const of = await endRefund();
      const { refunds, intents } = await paymentOf(of.id);
      expect(intents.find((i) => i.refund_id === refunds[0]?.id)).toMatchObject({
        not_taken_by_user_id: OTHER_STAFF,
      });
      const refused = { precondition: 'SECOND_PERSON_NEEDED' };
      const ask = async (actor: string, minor: bigint) =>
        inTx(async (tx) =>
          app.commands.refundPayment(tx, {
            actor: person(actor),
            paymentId: of.id,
            expectedVersion: (await paymentOf(of.id)).version,
            amount: { amount_minor: Number(minor), currency: 'USD' },
            reason: 'the customer gets it back',
          }),
        );
      const repeat = async (actor: string) =>
        inTx(async (tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(actor),
            paymentId: of.id,
            refundId: refunds[0]?.id,
            expectedVersion: (await paymentOf(of.id)).version,
            reason: 'it never arrived',
          }),
        );
      later();
      expect(await refusalOf(ask(OTHER_STAFF, 1_000n))).toEqual(refused);
      expect(await refusalOf(repeat(OTHER_STAFF))).toEqual(refused);
      // the one who asked the provider: two people have judged it, so a team of two is not stuck
      const sent = followUpOf(await repeat(STAFF));
      // it is only on its way: not given back yet, and the page goes on saying so
      const [replaced] = (await paymentOf(of.id)).refunds;
      expect(replaced).toHaveProperty('failed_at');
      expect(replaced).not.toHaveProperty('given_back');
      fake.scripts.refund.script(done(`re_${randomUUID().slice(0, 12)}`, of.amount));
      expect(await app.providerCalls.advance(sent)).toMatchObject({ kind: 'APPLIED' });
      // the money went back, so nothing is asked for again: a new, other refund is open to everybody
      later();
      expect((await paymentOf(of.id)).refunds).toMatchObject([
        { id: refunds[0]?.id, failed_at: expect.any(String) as unknown, given_back: true },
        { status: 'COMPLETED' },
      ]);
      expect(followUpOf(await ask(OTHER_STAFF, 1_000n))).toBeDefined();
    });

    test('a staff member closes it, because nothing is owed after all: it is not promised any more', async () => {
      const of = await endRefund();
      const item = (await paymentOf(of.id)).reconciliation_items.find((i) => i.status === 'OPEN');
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.id,
          reconciliationItemId: item?.id,
          reason: 'it was asked for by mistake',
          expectedVersion: item?.version,
        }),
      );
      expect(await asPayer(of)).toMatchObject([{ not_paid: 'CLOSED' }]);
      // and it can still be asked for
      await again(of);
    });

    test('ended a second time: only the newest one is told, and one item is left', async () => {
      const of = await endRefund();
      later();
      const ask = await askFor('refund', of.job, of.id, THIRD_STAFF);
      expect(await itemsOf(of.id)).not.toContain('PROVIDER_NOT_APPLIED:OPEN');
      fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
      await app.providerCalls.advance(ask);
      const second = { ...of, ask };
      await age(second, WINDOW + 1);
      await look(second);
      await confirm(second);
      const shown = await asPayer(of);
      expect(shown).toHaveLength(1);
      expect(shown[0]).toMatchObject({ not_paid: 'OWED' });
      expect((await itemsOf(of.id)).filter((i) => i === 'PROVIDER_NOT_APPLIED:OPEN')).toHaveLength(
        1,
      );
    });

    test('sent again as the same refund: the item is closed with it', async () => {
      const of = await endRefund();
      const { version, refunds } = await paymentOf(of.id);
      const ask = followUpOf(
        await inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.id,
            refundId: refunds[0]?.id,
            expectedVersion: version,
            reason: 'it never arrived',
          }),
        ),
      );
      expect(await itemsOf(of.id)).not.toContain('PROVIDER_NOT_APPLIED:OPEN');
      fake.scripts.refund.script(done(`re_${randomUUID().slice(0, 12)}`, of.amount));
      expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
      expect(await asPayer(of)).toMatchObject([{ status: 'COMPLETED' }]);
    });

    const sentAgain = async (of: Asked) => {
      const { version, refunds } = await paymentOf(of.id);
      return followUpOf(
        await inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(THIRD_STAFF),
            paymentId: of.id,
            refundId: refunds.find((r) => r.failed_at === undefined)?.id,
            expectedVersion: version,
            reason: 'it never arrived',
          }),
        ),
      );
    };
    const isDeclined = async (ask: Asked['ask']) => {
      fake.scripts.refund.script(
        succeed({ status: 'DECLINED', providerReference: null, amount: null, occurredAt: AT }),
      );
      await app.providerCalls.advance(ask);
    };

    test('sent again and then declined: the homeowner still reads that it is owed, until it is paid', async () => {
      const of = await endRefund();
      later();
      await isDeclined(await sentAgain(of));
      const shown = await asPayer(of);
      expect(shown).toMatchObject([{ status: 'REQUESTED', not_paid: 'OWED' }]);
      const single = await app.queries.getRefund(
        { kind: 'payer', userId: of.job.payerUserId },
        of.id,
        String(shown[0]?.id),
      );
      expect(single).toMatchObject({ not_paid: 'OWED' });
      const staff = await paymentOf(of.id);
      const open = staff.reconciliation_items.filter((i) => i.status === 'OPEN');
      expect(open).toMatchObject([{ kind: 'PROVIDER_DECLINED', refund_id: shown[0]?.id }]);
      later();
      await inTx((tx) => seenUnpaid(tx, of.id));
      const last = await sentAgain(of);
      fake.scripts.refund.script(done(`re_${randomUUID().slice(0, 12)}`, of.amount));
      expect(await app.providerCalls.advance(last)).toMatchObject({ kind: 'APPLIED' });
      expect((await asPayer(of)).map((r) => [r.status, r.not_paid])).toEqual([
        ['COMPLETED', undefined],
      ]);
    });

    test('each item names the refund that it is about, and no other item names one', async () => {
      const of = await endRefund();
      const { refunds, reconciliation_items: items } = await paymentOf(of.id);
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) expect(item.refund_id).toBe(refunds[0]?.id);
      const hold = await lost('authorize');
      await age(hold, WINDOW + 1);
      await look(hold);
      await confirm(hold);
      const others = (await paymentOf(hold.id)).reconciliation_items;
      expect(others.length).toBeGreaterThan(0);
      for (const item of others) expect(item.refund_id).toBeNull();
    });

    test('while the bank decides a dispute the homeowner is promised nothing; staff still see what is owed', async () => {
      const of = await endRefund();
      await report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${randomUUID().slice(0, 12)}`,
        amount: of.job.price,
        dispute: { stage: 'OPENED', disputedReference: of.hold },
      });
      const staff = await paymentOf(of.id);
      expect(staff).toMatchObject({ state: 'DISPUTED', refunds: [{ not_paid: 'OWED' }] });
      expect(await asPayer(of)).toMatchObject([{ not_paid: 'CLOSED' }]);
      const viewer = { kind: 'payer' as const, userId: of.job.payerUserId };
      const refundId = String(staff.refunds[0]?.id);
      expect(await app.queries.getRefund(viewer, of.id, refundId)).toMatchObject({
        not_paid: 'CLOSED',
      });
      expect(await app.queries.getRefund({ kind: 'staff' }, of.id, refundId)).toMatchObject({
        not_paid: 'OWED',
      });
    });

    test('a slow read shows it as paid after all: nobody says that it is owed until that is settled', async () => {
      const of = await lost('refund');
      await age(of, WINDOW + 1);
      const arrive = await slowLook(of, arrived(of));
      await look(of);
      await confirm(of);
      await arrive();
      expect((await asPayer(of))[0]).not.toHaveProperty('not_paid');
    });

    test('reported as paid after all: the homeowner is not told that it did not go through', async () => {
      const of = await endRefund();
      await report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: `re_${randomUUID().slice(0, 12)}`,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect((await asPayer(of))[0]).not.toHaveProperty('not_paid');
    });
  });

  test('a refund that nobody knows is reported after two people ended this one: the list is read again', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    await look(of);
    await confirm(of);
    expect((await paymentOf(of.id)).refund_list_operation_id).toBeUndefined();
    await report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      operationId: null,
      providerReference: 're_unknown',
      amount: usd(1_000n),
    });
    expect(await refusalOf(askFor('refund', of.job, of.id, THIRD_STAFF))).toMatchObject({
      precondition: 'EARLIER_REFUND_NOT_CHECKED',
    });
    expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
    fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
    await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
      resolverUserId: STAFF,
    });
    // one person saw it, so somebody else may ask for the refund; a second one may still look
    expect((await paymentOf(of.id)).refund_list_operation_id).toBe(of.ask.operationId);
    await again(of);
  });

  test('a team of two gets out of that as well: the one who confirmed looks at the list, the other one asks', async () => {
    const of = await lost('refund');
    await age(of, WINDOW + 1);
    await look(of);
    await confirm(of);
    await report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      operationId: null,
      providerReference: 're_unknown',
      amount: usd(1_000n),
    });
    const readList = async (actor: string) => {
      fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [] }));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', actor)), {
        resolverUserId: actor,
      });
    };
    await readList(STAFF);
    // one of the two read the list, the other one confirmed that the refund took nothing
    for (const actor of [STAFF, OTHER_STAFF]) {
      expect(await refusalOf(askFor('refund', of.job, of.id, actor))).toMatchObject({
        precondition: 'SECOND_PERSON_NEEDED',
      });
    }
    await readList(OTHER_STAFF);
    await again(of, STAFF);
  });

  test('a hold that already has the raised amount: the raise did arrive', async () => {
    const of = await lost('adjustAuthorization');
    await age(of, WINDOW + 1);
    expect(await look(of, held(of.amount))).toMatchObject({ nothing_taken: false });
  });

  test('a read that began while the request could still arrive proves nothing', async () => {
    const of = await lost('authorize');
    await age(of, WINDOW + 1);
    const id = randomUUID();
    const { intents, providerEvents } = runtimeFor(db(), world, fake.providers);
    await inTx(async (tx) =>
      intents.recordNotTakenCheck(tx, {
        id,
        paymentId: of.id,
        operationId: of.ask.operationId,
        readByUserId: STAFF,
        nothingTaken: true,
        holdGone: false,
        ...(await providerEvents.providerAskStart(tx)),
        startedAt: new Date(Date.now() - 3_600_000),
        shownHolds: [],
      }),
    );
    expect(await refusalOf(confirm(of))).toEqual({ reason: 'TOO_EARLY' });
  });

  test('the database itself refuses one person for both steps, a read that proves nothing, and any change', async () => {
    const of = await lost('capture');
    await age(of, WINDOW + 1);
    await look(of);
    const { intents } = runtimeFor(db(), world, fake.providers);
    const { operationId } = of.ask;
    const latest = async () => {
      const check = await inTx((tx) => intents.latestNotTakenCheck(tx, operationId));
      if (check === undefined) throw new Error('no read was kept');
      return check;
    };
    const check = await latest();
    const write = (input: Parameters<typeof intents.confirmNotTaken>[1]) =>
      inTx((tx) => intents.confirmNotTaken(tx, input));
    await expect(write({ operationId, check, confirmedByUserId: STAFF })).rejects.toThrow();
    // a made-up reader does not get around it: the read names its own
    await expect(
      write({
        operationId,
        check: { ...check, readByUserId: THIRD_STAFF },
        confirmedByUserId: STAFF,
      }),
    ).rejects.toThrow();
    await look(of, NOT_FOUND);
    const unproven = await latest();
    for (const nothingTaken of [false, true]) {
      await expect(
        write({
          operationId,
          check: { ...unproven, nothingTaken },
          confirmedByUserId: OTHER_STAFF,
        }),
      ).rejects.toThrow();
    }
    for (const sql of [
      'UPDATE commerce.not_taken_reads SET nothing_taken = true',
      'DELETE FROM commerce.not_taken_reads',
    ]) {
      await expect(inTx((tx) => tx.query(sql))).rejects.toThrow();
    }
  });

  describe('G-COM-005-12 d: a charge that was sent twice, whose last answer was "declined"', () => {
    const declined = (of: Asked) =>
      succeed({
        status: 'DECLINED' as const,
        providerReference: of.hold,
        amount: null,
        occurredAt: AT,
      });
    /** Nobody answered the first try; the second one, under the same number, was declined. */
    async function declinedAfterDoubt(): Promise<Asked> {
      const of = await lost('capture', PROVIDER_UNAVAILABLE);
      fake.scripts.capture.script(declined(of));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'SEND_AGAIN', STAFF)), {
        resolverUserId: STAFF,
      });
      expect(fake.scripts.capture.callCount).toBe(2);
      expect((await requestOf(of)).resolution).toBe('RECONCILIATION');
      return of;
    }
    /** One question. Its first read of the hold looks for a result to confirm, the second for the proof. */
    async function ask(of: Asked, ...shows: readonly unknown[]) {
      const sent = fake.scripts.capture.callCount;
      fake.scripts.getPaymentStatus.reset();
      fake.scripts.getPaymentStatus.script(...(shows as never[]));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
        resolverUserId: STAFF,
      });
      expect(fake.scripts.capture.callCount).toBe(sent);
      return (await requestOf(of)).not_taken?.read ?? null;
    }
    const STANDS = succeed({ found: false as const, holdStands: true as const });
    const shown = (of: Asked, status: 'SUCCEEDED' | 'DECLINED' | 'PENDING', amount: Money | null) =>
      succeed({
        found: true as const,
        subject: 'CAPTURE' as const,
        status,
        providerReference: of.hold,
        amount,
        occurredAt: AT,
      });

    test('two people see at the provider that the card was not charged; a third one charges it, once', async () => {
      const of = await declinedAfterDoubt();
      expect(await refusalOf(chargeAgain(of, THIRD_STAFF))).toMatchObject({
        precondition: 'DECLINE_NOT_PROVEN',
      });
      // the first try may still arrive
      expect(await ask(of, STANDS)).toBeNull();
      expect(
        await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, randomUUID())),
      ).toEqual({ reason: 'READ_REPLACED' });

      await age(of, WINDOW + 1);
      expect(await ask(of, STANDS, STANDS)).toMatchObject({
        nothing_taken: true,
        read_by_user_id: STAFF,
      });
      // one person's look allows nothing
      expect(await refusalOf(chargeAgain(of, THIRD_STAFF))).toMatchObject({
        precondition: 'DECLINE_NOT_PROVEN',
      });
      expect(await refusalOf(confirm(of, STAFF))).toEqual({ reason: 'SECOND_PERSON_NEEDED' });
      expect((await confirm(of)).data).toMatchObject({ result: 'APPLIED' });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([
        'PROVIDER_NOT_APPLIED:OPEN',
      ]);
      expect((await paymentOf(of.id)).state).toBe('CAPTURE_PENDING');
      // whoever confirmed it does not also charge the card
      expect(await refusalOf(chargeAgain(of, OTHER_STAFF))).toMatchObject({
        precondition: 'SECOND_PERSON_NEEDED',
      });
      expect(fake.scripts.capture.callCount).toBe(2);
      await again(of);
      expect(fake.scripts.capture.callCount).toBe(3);
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toEqual([]);
    });

    test('plan R-11: the third person’s charge is declined as well: the decline is announced once for the payment', async () => {
      const announced = (of: Asked) =>
        world.recorded
          .flatMap((r) => r.facts)
          .filter((f) => f.kind === 'CAPTURE_DECLINED' && f.paymentId === of.id).length;
      const of = await declinedAfterDoubt();
      expect(announced(of)).toBe(1);
      await age(of, WINDOW + 1);
      await ask(of, STANDS, STANDS);
      await confirm(of);
      fake.scripts.capture.script(declined(of));
      await app.providerCalls.advance(followUpOf(await chargeAgain(of, THIRD_STAFF)));
      expect(fake.scripts.capture.callCount).toBe(3);
      // a person is told of it all the same
      expect(await itemsOf(of.id)).toContain('PROVIDER_DECLINED:OPEN');
      expect(announced(of)).toBe(1);
    });

    test.each([
      ['charged', (of: Asked) => shown(of, 'SUCCEEDED', of.amount)],
      ['charged with less', (of: Asked) => shown(of, 'SUCCEEDED', usd(100n))],
      ['gone: freed or run out', (of: Asked) => shown(of, 'DECLINED', null)],
      ['still moving', (of: Asked) => shown(of, 'PENDING', null)],
      ['not found', () => NOT_FOUND],
      ['nothing, it did not answer', () => NO_ANSWER],
    ])('the provider shows the hold as %s: no new charge comes from it', async (_name, shows) => {
      const of = await declinedAfterDoubt();
      await age(of, WINDOW + 1);
      const read = await ask(of, shows(of), shows(of));
      expect(read?.nothing_taken ?? false).toBe(false);
      expect(
        await refusalOf(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, read?.id ?? randomUUID())),
      ).toMatchObject({
        reason: expect.stringMatching(/^(NOTHING_TO_CONFIRM|READ_REPLACED)$/) as unknown,
      });
      await appRejection(chargeAgain(of, THIRD_STAFF));
      expect(fake.scripts.capture.callCount).toBe(2);
    });

    test('a charge was reported, or a report about the request came, after the read: it is not confirmed', async () => {
      for (const outcome of ['CONFIRMED', 'DECLINED'] as const) {
        const of = await declinedAfterDoubt();
        await age(of, WINDOW + 1);
        await ask(of, STANDS, STANDS);
        await report({
          subject: 'CAPTURE',
          outcome,
          providerReference: of.hold,
          amount: outcome === 'CONFIRMED' ? of.amount : null,
          operationId: of.ask.operationId,
        });
        await appRejection(confirm(of));
        await appRejection(chargeAgain(of, THIRD_STAFF));
        expect((await requestOf(of)).not_taken_at).toBeNull();
        fake.scripts.capture.reset();
      }
    });

    test('the hold is shown gone after an earlier proof: the proof does not count any more', async () => {
      const of = await declinedAfterDoubt();
      await age(of, WINDOW + 1);
      const proof = await ask(of, STANDS, STANDS);
      await ask(of, shown(of, 'DECLINED', null), shown(of, 'DECLINED', null));
      await appRejection(reconcile(of, 'CONFIRM_NOT_TAKEN', OTHER_STAFF, proof?.id));
      await appRejection(chargeAgain(of, THIRD_STAFF));
      expect(fake.scripts.capture.callCount).toBe(2);
    });

    test('a charge declined at its only try is not asked about: its answer is proven', async () => {
      const job = seedJob(world);
      const hold = `pi_${randomUUID().slice(0, 12)}`;
      await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
      const id = await newPayment(job);
      fake.scripts.authorize.script(done(hold, job.price));
      await app.providerCalls.advance(await askFor('authorize', job, id));
      const once = { operation: 'capture' as const, job, id, hold, amount: job.price };
      const request = { ...once, ask: await askFor('capture', job, id) };
      fake.scripts.capture.script(declined(request));
      await app.providerCalls.advance(request.ask);
      await age(request, WINDOW + 1);
      expect(await requestOf(request)).toMatchObject({
        resolution: 'RECONCILIATION',
        not_taken: null,
      });
    });

    test('only a report said "declined": it can be asked about as any lost answer, and the report refuses', async () => {
      const once = await lost('capture');
      await report({
        subject: 'CAPTURE',
        outcome: 'DECLINED',
        providerReference: once.hold,
        amount: null,
        operationId: once.ask.operationId,
      });
      await age(once, WINDOW + 1);
      expect(await look(once)).toMatchObject({ nothing_taken: true });
      expect(await refusalOf(confirm(once))).toEqual({ reason: 'REPORT_DISAGREES' });
    });
  });

  describe('news that comes after two people ended it', () => {
    async function ended(operation: Operation): Promise<Asked> {
      const of = await lost(operation);
      await age(of, WINDOW + 1);
      await look(of);
      await confirm(of);
      return of;
    }

    test('the hold was made after all: a person is told, and no other card is held', async () => {
      const of = await ended('authorize');
      await report({
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      await appRejection(newPayment(of.job).then((next) => askFor('authorize', of.job, next)));
    });

    test('the hold was raised after all: no other raise', async () => {
      const of = await ended('adjustAuthorization');
      await report({
        subject: 'AUTHORIZATION_ADJUSTMENT',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect((await itemsOf(of.id)).filter((i) => i.endsWith(':OPEN'))).toHaveLength(1);
      await appRejection(askFor('adjustAuthorization', of.job, of.id));
    });

    test('the card was charged after all: it is not charged again', async () => {
      const of = await ended('capture');
      await report({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: of.hold,
        amount: usd(of.amount.amountMinor - 1n),
      });
      await expect(again(of)).rejects.toThrow();
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('the refund was paid after all: no other one goes out, and it can still be recorded', async () => {
      const of = await ended('refund');
      const reference = `re_${randomUUID().slice(0, 12)}`;
      await report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: reference,
        amount: of.amount,
        operationId: of.ask.operationId,
      });
      expect(await conflicts(of.id)).toBe(1);
      expect(await refusalOf(askFor('refund', of.job, of.id, THIRD_STAFF))).toMatchObject({
        precondition: 'EARLIER_ANSWER_IN_CONFLICT',
      });
      // whoever closes the item, what was reported still counts
      await closeConflict(of);
      expect(await refusalOf(askFor('refund', of.job, of.id, THIRD_STAFF))).toMatchObject({
        precondition: 'EARLIER_REFUND_NOT_CHECKED',
      });
      expect(fake.scripts.refund.callCount).toBe(1);

      const paid = {
        subject: 'REFUND' as const,
        status: 'SUCCEEDED' as const,
        providerReference: reference,
        amount: of.amount,
        occurredAt: AT,
      };
      fake.scripts.getPaymentStatus.script(succeed({ found: true as const, ...paid }));
      fake.scripts.listRefunds.script(succeed({ complete: true as const, refunds: [paid] }));
      await app.providerCalls.advance(followUpOf(await reconcile(of, 'READ', STAFF)), {
        resolverUserId: STAFF,
      });
      await inTx(async (tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(THIRD_STAFF),
          paymentId: of.id,
          operationId: of.ask.operationId,
          action: 'CONFIRM',
          providerReadId: (await requestOf(of)).provider_read?.id,
          reason: 'the provider shows it as paid',
          expectedVersion: (await paymentOf(of.id)).version,
        }),
      );
      expect((await paymentOf(of.id)).refunds).toMatchObject([{ status: 'COMPLETED' }]);
    });
  });

  async function again(of: Asked, actor: string = THIRD_STAFF): Promise<void> {
    switch (of.operation) {
      case 'authorize': {
        expect((await paymentOf(of.id)).state).toBe('AUTH_FAILED');
        const next = await newPayment(of.job);
        const hold = `pi_${randomUUID().slice(0, 12)}`;
        fake.scripts.authorize.script(done(hold, of.job.price));
        const ask = await askFor('authorize', of.job, next);
        expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
        return;
      }
      case 'capture': {
        const { version } = await paymentOf(of.id);
        const ask = followUpOf(
          await inTx((tx) =>
            app.commands.retryDeclinedCapture(tx, {
              actor: person(THIRD_STAFF),
              paymentId: of.id,
              expectedVersion: version,
              reason: 'it never arrived',
            }),
          ),
        );
        fake.scripts.capture.script(done(of.hold, of.job.price));
        expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
        expect((await paymentOf(of.id)).state).toBe('CAPTURED');
        return;
      }
      default: {
        const ask = await askFor(of.operation, of.job, of.id, actor);
        fake.scripts[of.operation].script(
          done(of.operation === 'refund' ? `re_${randomUUID().slice(0, 12)}` : of.hold, of.amount),
        );
        expect(await app.providerCalls.advance(ask)).toMatchObject({ kind: 'APPLIED' });
      }
    }
  }
});
