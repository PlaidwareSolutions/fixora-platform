import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type RegisteredPaymentProviders,
  callPaymentProvider,
  readPaymentCall,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  paymentWebhookData,
  scriptedFailure,
  setTestPaymentCall,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  FollowUp,
} from '../../contracts/application.js';
import { HOLD_VALIDITY_MS } from '../../domain/state-machines/payment-operations.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { intentRepository } from '../../infrastructure/repositories/intent-repository.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import {
  providerEventRepository,
  reconciliationRepository,
} from '../../infrastructure/repositories/records-repositories.js';
import { translateWriteFailure } from '../../infrastructure/repositories/sql.js';
import {
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  composeFor,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  seedJob,
  seedProfile,
  seenUnpaid,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * FIX-COM-005, "A declined charge may be tried again" (owner's answer of 2026-12-24, OD-COM-003-03;
 * plan R-2 to R-13), on a real PostgreSQL with the scripted provider. The invariant every test ends
 * on: at most one successful capture for each payment, whatever order the answers and the reports
 * arrive in. Test amounts and test references only.
 */
const ANSWERED = new Date('2026-11-27T09:59:58.000Z');
const REPORTED = new Date('2026-11-27T09:59:59.000Z');
const ROUNDS = 12;
const OTHER_STAFF = randomUUID();

const answer = (
  status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
  reference: string | null,
  amount: Money | null,
) => succeed({ status, providerReference: reference, amount, occurredAt: ANSWERED });

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Held {
  readonly job: Job;
  readonly paymentId: string;
  /** The provider's reference of the hold: unique, so no other test's report can match it. */
  readonly hold: string;
}
interface Declined extends Held {
  readonly first: FollowUp;
}

describe('FIX-COM-005: a declined charge may be tried again', () => {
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
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const ofType = (suffix: string) =>
    appended.filter((e) => e.event_type === `fixora.commerce.${suffix}`);
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const itemsOf = (paymentId: string) =>
    rows<{ id: string; kind: string; status: string }>(
      `SELECT id, kind, status FROM commerce.reconciliation_items WHERE payment_id = $1
        ORDER BY created_at, id`,
      [paymentId],
    );
  const kindsOf = async (paymentId: string) =>
    (await itemsOf(paymentId)).map((i) => `${i.kind}:${i.status}`).sort();
  const capturesOf = async (paymentId: string) =>
    (
      await rows<{ n: string }>(
        'SELECT count(*)::text AS n FROM commerce.payment_captures WHERE payment_id = $1',
        [paymentId],
      )
    )[0]?.n;
  const auditOf = async (paymentId: string, action: string) =>
    (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === paymentId && row.action === action,
    );

  async function held(job: Job = seedJob(world)): Promise<Held> {
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', hold, job.price));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    return { job, paymentId: payment.id, hold };
  }

  async function captureAsked(payment: Held): Promise<FollowUp> {
    const { version } = await paymentOf(payment.paymentId);
    return followUpOf(
      await inTx((tx) =>
        app.commands.capturePayment(tx, {
          actor: person(STAFF),
          paymentId: payment.paymentId,
          expectedVersion: version,
          reason: 'the work is done',
        }),
      ),
    );
  }

  /** A payment whose first capture the provider declined. */
  async function declined(): Promise<Declined> {
    const payment = await held();
    const first = await captureAsked(payment);
    fake.scripts.capture.script(answer('DECLINED', payment.hold, null));
    expect(await app.providerCalls.advance(first)).toMatchObject({
      reconciliationKind: 'PROVIDER_DECLINED',
      resolved: true,
    });
    return { ...payment, first };
  }

  async function retry(
    paymentId: string,
    over: { actor?: string; reason?: unknown; version?: number } = {},
  ) {
    const version = over.version ?? (await paymentOf(paymentId)).version;
    return inTx((tx) =>
      app.commands.retryDeclinedCapture(tx, {
        actor: person(over.actor ?? STAFF),
        paymentId,
        expectedVersion: version,
        reason: 'reason' in over ? over.reason : 'the customer asked for another try',
      }),
    );
  }
  const retried = async (paymentId: string) => followUpOf(await retry(paymentId));

  /** A refused retry writes nothing and asks nobody. */
  async function refused(paymentId: string, over: Parameters<typeof retry>[1] = {}) {
    const before = [await paymentOf(paymentId), await itemsOf(paymentId)];
    const calls = fake.scripts.capture.callCount;
    const error = await appRejection(retry(paymentId, over));
    expect([await paymentOf(paymentId), await itemsOf(paymentId)]).toEqual(before);
    expect(fake.scripts.capture.callCount).toBe(calls);
    return { code: error.code, details: error.details };
  }
  const precondition = (name: string) => ({
    code: 'COMMERCE_PRECONDITION_NOT_MET',
    details: { precondition: name },
  });

  async function report(
    payment: Held,
    input: {
      readonly operationId?: string;
      readonly reference?: string;
      readonly outcome?: 'CONFIRMED' | 'DECLINED';
      readonly amount?: Money | null;
    },
    /** Runs in the report's own transaction, before it commits. */
    beforeCommit?: () => Promise<void>,
  ) {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID().slice(0, 12)}`,
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: input.outcome ?? 'CONFIRMED',
        providerReference: input.reference ?? payment.hold,
        amount: input.amount === undefined ? payment.job.price : input.amount,
        occurredAt: REPORTED,
        ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
      }),
    );
    return inTx(async (tx) => {
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      const outcome = await app.providerWebhooks.record(tx, delivery);
      await beforeCommit?.();
      return { delivery, outcome };
    });
  }

  async function closeItems(paymentId: string, actor = STAFF): Promise<void> {
    for (const item of (await paymentOf(paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN') continue;
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(actor),
          paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }

  /** Why the first open item cannot be closed; the refusal writes nothing. */
  async function closeRefused(paymentId: string): Promise<unknown> {
    const before = await itemsOf(paymentId);
    const error = await appRejection(closeItems(paymentId));
    expect(error.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
    expect(await itemsOf(paymentId)).toEqual(before);
    return error.details?.reason;
  }

  /** Closes every open item but the last, which stays while a charge is reported and not recorded. */
  async function closeAllButLast(paymentId: string): Promise<void> {
    expect((await appRejection(closeItems(paymentId))).details?.reason).toBe('REQUEST_STUCK');
    const kinds = await kindsOf(paymentId);
    expect(kinds.filter((kind) => kind.endsWith(':OPEN'))).toHaveLength(1);
  }

  async function reconcile(
    paymentId: string,
    operationId: string,
    action: 'READ' | 'SEND_AGAIN' | 'CONFIRM',
  ) {
    const { version } = await paymentOf(paymentId);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId,
        operationId,
        action,
        reason: 'where is it',
        expectedVersion: version,
      }),
    );
  }

  /** The scripted provider with every capture held at the gate once it was sent. */
  function pausedCaptures(started: () => void, gate: Promise<void>): RegisteredPaymentProviders {
    const { gateway, payouts } = fake.providers;
    return registerPaymentProviders({
      gateway: Object.freeze({
        ...gateway,
        capture: async (...args: Parameters<typeof gateway.capture>) => {
          started();
          await gate;
          return gateway.capture(...args);
        },
      }),
      payouts,
    });
  }

  describe('the second try', () => {
    test('asks for the same charge on the same hold under a new operation id, after the commit, and the charge works', async () => {
      const p = await declined();
      const before = await paymentOf(p.paymentId);
      const asked = await retry(p.paymentId);
      const second = followUpOf(asked);
      expect(second.operationId).not.toBe(p.first.operationId);
      // nothing is sent in the request, and the payment keeps its state
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(asked.data).toMatchObject({
        payment: { state: 'CAPTURE_PENDING', version: before.version + 1 },
        request: { operation_id: second.operationId, status: 'WAITING' },
      });
      // the staff member who retries closes the declined item; none is left open
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_DECLINED:RESOLVED']);

      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
      const [one, two] = fake.sentInputs('capture');
      expect(two).toEqual({ ...(one as object), operationId: second.operationId });
      expect(two).toMatchObject({ authorizationReference: p.hold, amount: p.job.price });
      const after = await paymentOf(p.paymentId);
      expect(after).toMatchObject({
        state: 'CAPTURED',
        capture: { amount: { amount_minor: 12_550 } },
      });
      expect(await capturesOf(p.paymentId)).toBe('1');
      expect(ofType('payment_captured')).toHaveLength(1);
      // a replayed key asks nobody
      expect(await app.providerCalls.advance(second, { noResend: true })).toEqual({
        kind: 'RESOLVED',
        resolution: 'APPLIED',
      });
      expect(fake.scripts.capture.callCount).toBe(2);
    });

    test('is audited with its reason, the attempt it follows and the item it closed', async () => {
      const p = await declined();
      const [item] = await itemsOf(p.paymentId);
      const second = await retried(p.paymentId);
      const audit = await auditOf(p.paymentId, 'payment.capture.retry');
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        reason: 'the customer asked for another try',
        after_summary: {
          state: 'CAPTURE_PENDING',
          operation_id: second.operationId,
          retried_operation_id: p.first.operationId,
          attempt: 2,
          closed_reconciliation_item_id: item?.id,
          fee_policy_name: 'commerce.platform-fee',
          fee_policy_version: 1,
        },
      });
    });

    test('declined again: one open item, one PAYMENT_CAPTURE_FAILED in all, and a third try is allowed', async () => {
      const p = await declined();
      expect(ofType('payment_capture_failed')).toHaveLength(1);
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(answer('DECLINED', p.hold, null));
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_DECLINED',
      });
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_DECLINED:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
      // each press must not add a fraud signal about the homeowner (plan R-11)
      expect(ofType('payment_capture_failed')).toHaveLength(1);
      const third = await retried(p.paymentId);
      // the third try follows the second, not the first
      const audits = await auditOf(p.paymentId, 'payment.capture.retry');
      expect(audits.map((row) => row.after_summary)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation_id: third.operationId,
            retried_operation_id: second.operationId,
            attempt: 3,
          }),
        ]),
      );
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      expect(await app.providerCalls.advance(third)).toMatchObject({ kind: 'APPLIED' });
      expect(await capturesOf(p.paymentId)).toBe('1');
    });

    test('the item of a declined charge cannot be closed by hand (G-COM-005-14); the second try closes it', async () => {
      const p = await declined();
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      await expect(retried(p.paymentId)).resolves.toBeDefined();
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_DECLINED:RESOLVED']);
    });

    test('nothing tries again on its own: the sweeps leave a declined charge alone', async () => {
      const p = await declined();
      const later = { now: new Date(world.now.getTime() + 24 * 3_600_000) };
      await app.jobs.reconcilePayments(later);
      expect(fake.scripts.capture.callCount).toBe(1);
      expect((await paymentOf(p.paymentId)).intents).toHaveLength(2);
    });

    test('a retry the provider did not take is sent again only by a staff SEND_AGAIN, after the same check', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
        resolved: false,
      });
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      const read = followUpOf(await reconcile(p.paymentId, second.operationId, 'SEND_AGAIN'));
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      expect(await app.providerCalls.advance(read, { resolverUserId: STAFF })).toMatchObject({
        kind: 'APPLIED',
      });
      expect(await capturesOf(p.paymentId)).toBe('1');
    });
  });

  describe('the age of the hold is checked again when the call is sent', () => {
    /** A second try the provider did not take: only a staff SEND_AGAIN sends it again. */
    const notTaken = async () => {
      const p = await declined();
      const madeAt = world.now.getTime();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      await app.providerCalls.advance(second);
      const send = async () => {
        const read = followUpOf(await reconcile(p.paymentId, second.operationId, 'SEND_AGAIN'));
        return app.providerCalls.advance(read, { resolverUserId: STAFF });
      };
      return { p, madeAt, send, item: 'PROVIDER_NOT_APPLIED' };
    };
    /** A second try whose call was never made: the replayed request sends it. */
    const neverSent = async () => {
      const p = await declined();
      const madeAt = world.now.getTime();
      const second = await retried(p.paymentId);
      const send = () => app.providerCalls.advance(second, { noResend: true });
      return { p, madeAt, send, item: 'PROVIDER_CALL_NOT_SENT' };
    };

    test.each([
      ['the provider was unavailable, and staff order it again later', notTaken],
      ['the call was never sent, and the request is replayed later', neverSent],
    ])('%s', async (_name, start) => {
      for (const age of [HOLD_VALIDITY_MS, HOLD_VALIDITY_MS + 2 * 24 * 3_600_000]) {
        const { p, madeAt, send, item } = await start();
        const calls = fake.scripts.capture.callCount;
        world.now = new Date(madeAt + age);
        expect(await send()).toMatchObject({ kind: 'RECONCILIATION', resolved: true });
        // nothing was sent; a person has an open item that says so
        expect(fake.scripts.capture.callCount).toBe(calls);
        expect(await kindsOf(p.paymentId)).toEqual(
          [`${item}:OPEN`, 'PROVIDER_DECLINED:RESOLVED'].sort(),
        );
        // staff are told why no try is possible, and the item stays: an earlier charge was sent, so
        // only a look at the hold ends the payment (G-COM-005-14)
        expect(await refused(p.paymentId)).toEqual(precondition('HOLD_LAPSED'));
        expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
        expect(await refused(p.paymentId)).toEqual(precondition('HOLD_LAPSED'));
        expect(await capturesOf(p.paymentId)).toBe('0');
        world.now = new Date(madeAt);
      }
      const inside = await start();
      world.now = new Date(inside.madeAt + HOLD_VALIDITY_MS - 1);
      fake.scripts.capture.script(answer('SUCCEEDED', inside.p.hold, inside.p.job.price));
      expect(await inside.send()).toMatchObject({ kind: 'APPLIED' });
      expect(await capturesOf(inside.p.paymentId)).toBe('1');
    });
  });

  describe('is refused, with nothing written and nobody asked', () => {
    const notInState = { code: 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE' };

    test('before any charge was asked, and after it worked', async () => {
      const p = await held();
      expect(await refused(p.paymentId)).toMatchObject(notInState);
      const first = await captureAsked(p);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      await app.providerCalls.advance(first);
      expect(await refused(p.paymentId)).toMatchObject(notInState);
    });

    test('while the first charge was not sent, is on its way or is pending', async () => {
      const p = await held();
      const first = await captureAsked(p);
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      fake.scripts.capture.script(answer('PENDING', p.hold, null));
      expect(await app.providerCalls.advance(first)).toMatchObject({ kind: 'WAITING' });
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });

    test('after an unknown answer', async () => {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(first);
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });

    test('after a decline that only a status read showed: the hold was cancelled', async () => {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(first);
      const read = followUpOf(await reconcile(p.paymentId, first.operationId, 'READ'));
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'DECLINED' as const,
          providerReference: p.hold,
          amount: null,
          occurredAt: ANSWERED,
        }),
      );
      await app.providerCalls.advance(read, { resolverUserId: STAFF });
      await reconcile(p.paymentId, first.operationId, 'CONFIRM');
      expect(await inTx((tx) => readPaymentCall(tx, first.operationId))).toMatchObject({
        status: 'DECLINED',
      });
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      // G-COM-005-14: nothing moves it, so its last alert stays in sight
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
    });

    test('when the job was cancelled or closed, or its approved price changed', async () => {
      const p = await declined();
      const scope = world.scopes.get(p.job.workOrderId);
      if (scope === undefined) throw new Error('no scope');
      for (const [state, reason] of [
        ['CANCELLED', 'WORK_ORDER_CANCELLED'],
        ['CLOSED', 'WORK_ORDER_CLOSED'],
      ] as const) {
        world.scopes.set(p.job.workOrderId, { ...scope, workOrderState: state });
        expect(await refused(p.paymentId)).toEqual({
          code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
          details: { reason },
        });
      }
      approveChange(world, p.job, usd(15_000n));
      expect(await refused(p.paymentId)).toEqual(precondition('HOLD_NOT_CURRENT'));
    });

    test('G-COM-002-22: when the job was taken back from the company, at the press and just before the send', async () => {
      const takeBack = (job: Job): void => {
        const parties = world.parties.get(job.serviceRequestId);
        if (parties === undefined) throw new Error('no parties');
        world.parties.set(job.serviceRequestId, { ...parties, assignmentStanding: 'TAKEN_BACK' });
      };
      const pressed = await declined();
      takeBack(pressed.job);
      expect(await refused(pressed.paymentId)).toEqual({
        code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
        details: { reason: 'ASSIGNMENT_TAKEN_BACK' },
      });

      const asked = await declined();
      const second = await retried(asked.paymentId);
      takeBack(asked.job);
      const calls = fake.scripts.capture.callCount;
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'WORK_ORDER_NOT_CHARGEABLE',
        resolved: true,
      });
      expect(fake.scripts.capture.callCount).toBe(calls);
    });

    test('once the hold is seven days old, and not a moment before', async () => {
      const p = await declined();
      const madeAt = world.now.getTime();
      world.now = new Date(madeAt + HOLD_VALIDITY_MS);
      expect(await refused(p.paymentId)).toEqual(precondition('HOLD_LAPSED'));
      world.now = new Date(madeAt + HOLD_VALIDITY_MS - 1);
      await expect(retried(p.paymentId)).resolves.toBeDefined();
    });

    test('to the payer, without a reason, with a stale version, with no fee rule and with no provider', async () => {
      const p = await declined();
      expect(await refused(p.paymentId, { actor: p.job.payerUserId })).toMatchObject({
        code: 'COMMERCE_ACTOR_NOT_PERMITTED',
      });
      expect(await refused(p.paymentId, { reason: undefined })).toEqual({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['reason'] },
      });
      const { version } = await paymentOf(p.paymentId);
      expect(await refused(p.paymentId, { version: version - 1 })).toMatchObject({
        code: 'VERSION_CONFLICT',
      });
      world.policies.delete('commerce.platform-fee');
      expect(await refused(p.paymentId)).toMatchObject({ code: 'COMMERCE_POLICY_NOT_CONFIGURED' });
      app = composeFor(db(), world, undefined, { outbox });
      expect(await refused(p.paymentId)).toMatchObject({
        code: 'COMMERCE_PROVIDER_NOT_CONFIGURED',
      });
    });

    /** A charge that was unclear for a while (its alert is open) and then answered with a decline. */
    async function unclearThenDeclined(): Promise<Declined> {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(answer('DECLINED', p.hold, null));
      const sending = deferred();
      const gate = deferred();
      const sender = composeFor(db(), world, pausedCaptures(sending.resolve, gate.promise), {
        outbox,
      });
      const sent = sender.providerCalls.advance(first);
      await sending.promise;
      // the call outlives its lease, so a staff READ finds it unclear and opens the alert
      await inTx((tx) => lapseTestPaymentCall(tx, first.operationId));
      const read = followUpOf(await reconcile(p.paymentId, first.operationId, 'READ'));
      fake.scripts.getPaymentStatus.script(succeed({ found: false as const }));
      expect(await app.providerCalls.advance(read, { resolverUserId: STAFF })).toMatchObject({
        reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
      });
      gate.resolve();
      await sent;
      expect(await inTx((tx) => readPaymentCall(tx, first.operationId))).toMatchObject({
        status: 'DECLINED',
      });
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
      return { ...p, first };
    }

    test('while the alert about an unclear answer is open, although the late answer was a decline', async () => {
      const p = await unclearThenDeclined();
      expect(await refused(p.paymentId)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
      // once a person looked at it, another one may try the proven decline again. Until then an item
      // of its own shows the payment (G-COM-005-14)
      await closeItems(p.paymentId);
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_DECLINED:OPEN',
        'PROVIDER_OUTCOME_UNKNOWN:RESOLVED',
      ]);
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      await expect(retry(p.paymentId, { actor: OTHER_STAFF })).resolves.toBeDefined();
    });

    test('OD-COM-002-05: for whoever closed an alert that an earlier charge was in doubt, at every later try', async () => {
      const p = await unclearThenDeclined();
      await closeItems(p.paymentId);
      expect(await refused(p.paymentId)).toEqual(precondition('SECOND_PERSON_NEEDED'));
      const second = followUpOf(await retry(p.paymentId, { actor: OTHER_STAFF }));
      fake.scripts.capture.script(answer('DECLINED', p.hold, null));
      await app.providerCalls.advance(second);
      // the alert was about the first charge; the plain declined one does not matter
      expect(await refused(p.paymentId)).toEqual(precondition('SECOND_PERSON_NEEDED'));
      await expect(retry(p.paymentId, { actor: OTHER_STAFF })).resolves.toBeDefined();
    });

    test('OD-COM-002-05: not for an alert about something other than an earlier charge', async () => {
      const p = await declined();
      // the older of the two, so that it is closed first
      await rows(
        `INSERT INTO commerce.reconciliation_items
           (id, kind, payment_id, currency, difference_minor, detected_at)
         VALUES ($1, 'PROVIDER_FACT_REFUSED', $2, 'USD', 0, $3)`,
        [randomUUID(), p.paymentId, new Date(world.now.getTime() - 1000)],
      );
      await closeAllButLast(p.paymentId);
      await expect(retried(p.paymentId)).resolves.toBeDefined();
    });
  });

  describe('a charge the provider rejected for another reason than the card (G-COM-005-12 c)', () => {
    /** A payment whose first charge the provider rejected: a wrong key, a bad request. */
    async function rejected(payment?: Held): Promise<Declined> {
      const p = payment ?? (await held());
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      expect(await app.providerCalls.advance(first)).toMatchObject({
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
        resolved: true,
      });
      return { ...p, first };
    }

    test('may be tried again: one new request, the person closes the alert, and the charge works once', async () => {
      const p = await rejected();
      const second = await retried(p.paymentId);
      expect(second.operationId).not.toBe(p.first.operationId);
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
      expect((await paymentOf(p.paymentId)).state).toBe('CAPTURED');
      expect(await capturesOf(p.paymentId)).toBe('1');
      expect(fake.scripts.capture.callCount).toBe(2);
    });

    test.each(['CONFIRMATION_REQUIRED', 'PROVIDER_OUTCOME_UNKNOWN'] as const)(
      'an open item about the customer record (%s) does not hold the next try back, and stays open',
      async (kind) => {
        const p = await rejected();
        await inTx((tx) => openCustomerItem(tx, p, fake.providers.provider, kind));
        await retried(p.paymentId);
        expect((await kindsOf(p.paymentId)).sort()).toEqual(
          [`${kind}:OPEN`, 'PROVIDER_NOT_APPLIED:RESOLVED'].sort(),
        );
      },
    );

    test('a request for a customer record whose number had carried another request holds the next try back: that one may have been about money', async () => {
      const p = await rejected();
      await inTx((tx) =>
        openCustomerItem(tx, p, fake.providers.provider, 'PROVIDER_CALL_MISMATCH'),
      );
      expect(await refused(p.paymentId)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
    });

    test('its alert cannot be closed while the payment waits, and the same person may try again and again', async () => {
      const p = await rejected();
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(second);
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_NOT_APPLIED:OPEN',
        'PROVIDER_NOT_APPLIED:RESOLVED',
      ]);
      await expect(retried(p.paymentId)).resolves.toBeDefined();
    });

    test('rejected first and declined next: PAYMENT_CAPTURE_FAILED is published once', async () => {
      const p = await rejected();
      expect(ofType('payment_capture_failed')).toHaveLength(0);
      for (const published of [1, 1]) {
        const next = await retried(p.paymentId);
        fake.scripts.capture.script(answer('DECLINED', p.hold, null));
        await app.providerCalls.advance(next);
        expect(ofType('payment_capture_failed')).toHaveLength(published);
      }
    });

    test('not when the provider was too busy at the first send and rejected the second', async () => {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      await app.providerCalls.advance(first);
      const read = followUpOf(await reconcile(p.paymentId, first.operationId, 'SEND_AGAIN'));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(read, { resolverUserId: STAFF });
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
    });

    test('not while the provider was only too busy', async () => {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      await app.providerCalls.advance(first);
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      expect(await closeRefused(p.paymentId)).toBe('INTENT_OPEN');
    });

    test('a charge reported for it opens its own alert and stops every further try', async () => {
      const p = await rejected();
      const { outcome } = await report(p, { operationId: p.first.operationId });
      expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_NOT_APPLIED:OPEN',
      ]);
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
    });

    test.each([
      ['declined', 'PROVIDER_DECLINED:OPEN'],
      ['rejected', 'PROVIDER_NOT_APPLIED:OPEN'],
    ] as const)(
      'reported charged again while the conflict is open and it still says "%s": a person sees that report too, and nobody can charge again',
      async (how, own) => {
        const p = how === 'declined' ? await declined() : await rejected();
        await report(p, { operationId: p.first.operationId });
        const again = await report(p, { operationId: p.first.operationId });
        expect(again.outcome).toMatchObject({ disposition: 'RECONCILIATION' });
        expect(await kindsOf(p.paymentId)).toEqual([
          'PROVIDER_ANSWER_CONFLICT:OPEN',
          'PROVIDER_ANSWER_CONFLICT:OPEN',
          own,
        ]);
        expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
      },
    );

    test('a charge reported between the press and the send: nothing is sent', async () => {
      const p = await rejected();
      const second = await retried(p.paymentId);
      await report(p, { operationId: p.first.operationId });
      await app.providerCalls.advance(second);
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await capturesOf(p.paymentId)).toBe('0');
    });

    test('a doubt about it is closed first, and somebody else then tries again', async () => {
      const p = await held();
      const first = await captureAsked(p);
      // the call was held up, so the sweep told a person before the rejection was known
      await inTx(async (tx) => {
        const item = await reconciliationRepository.createReconciliationItem(tx, {
          id: randomUUID(),
          kind: 'PROVIDER_OUTCOME_UNKNOWN',
          paymentId: p.paymentId,
          difference: usd(0n),
          detectedAt: world.now,
        });
        await intentRepository.linkReconciliationItem(tx, first.operationId, item.id);
      });
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(first);
      expect(await refused(p.paymentId)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
      await closeItems(p.paymentId);
      // the rejection is shown in its place, so the payment stays in sight (G-COM-005-14)
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_NOT_APPLIED:OPEN',
        'PROVIDER_OUTCOME_UNKNOWN:RESOLVED',
      ]);
      expect(await refused(p.paymentId)).toEqual(precondition('SECOND_PERSON_NEEDED'));
      await expect(retry(p.paymentId, { actor: OTHER_STAFF })).resolves.toBeDefined();
    });
  });

  describe('a hold or charge of another amount than asked (box 4)', () => {
    const more = (price: Money) => usd(price.amountMinor + 1n);

    test('a charge: its last alert stays open, by the answer and by a report', async () => {
      const answered = await held();
      const ask = await captureAsked(answered);
      fake.scripts.capture.script(answer('SUCCEEDED', answered.hold, more(answered.job.price)));
      await app.providerCalls.advance(ask);
      const reported = await held();
      const other = await captureAsked(reported);
      // reported while the charge is on its way; its own answer is then lost
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      const sending = deferred();
      const gate = deferred();
      const sent = composeFor(db(), world, pausedCaptures(sending.resolve, gate.promise), {
        outbox,
      }).providerCalls.advance(other);
      await sending.promise;
      await report(reported, {
        operationId: other.operationId,
        amount: more(reported.job.price),
      });
      gate.resolve();
      await sent;
      for (const p of [answered, reported]) {
        expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_FACT_REFUSED:OPEN']);
        expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
        expect((await paymentOf(p.paymentId)).state).toBe('CAPTURE_PENDING');
        expect((await app.queries.listReconciliationItems('OPEN')).items).toContainEqual(
          expect.objectContaining({ payment_id: p.paymentId, kind: 'PROVIDER_FACT_REFUSED' }),
        );
      }
    });

    test('also under an older alert that says only that the answer was unclear', async () => {
      const p = await held();
      const ask = await captureAsked(p);
      await inTx(async (tx) => {
        const item = await reconciliationRepository.createReconciliationItem(tx, {
          id: randomUUID(),
          kind: 'PROVIDER_OUTCOME_UNKNOWN',
          paymentId: p.paymentId,
          difference: usd(0n),
          detectedAt: world.now,
        });
        await intentRepository.linkReconciliationItem(tx, ask.operationId, item.id);
      });
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, more(p.job.price)));
      await app.providerCalls.advance(ask);
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_OUTCOME_UNKNOWN:OPEN']);
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
    });

    test('once the payment has moved on, its alert can be closed', async () => {
      const p = await held();
      const ask = await captureAsked(p);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, more(p.job.price)));
      await app.providerCalls.advance(ask);
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      // no command moves it yet; the end is written by hand
      await rows("UPDATE commerce.payments SET state = 'AUTHORIZED' WHERE id = $1", [p.paymentId]);
      await closeItems(p.paymentId);
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_FACT_REFUSED:RESOLVED']);
    });

    test('a refund paid with another amount: its alert can be closed, and the rest waits until the provider shows nothing unknown', async () => {
      const p = await held();
      const ask = await captureAsked(p);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      await app.providerCalls.advance(ask);
      world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
      const refund = async (minor = 500) =>
        followUpOf(
          await inTx(async (tx) =>
            app.commands.refundPayment(tx, {
              actor: person(STAFF),
              paymentId: p.paymentId,
              expectedVersion: (await paymentOf(p.paymentId)).version,
              amount: { amount_minor: minor, currency: 'USD' },
              reason: 'part of it back',
            }),
          ),
        );
      const first = await refund();
      fake.scripts.refund.script(answer('DECLINED', `re_${randomUUID().slice(0, 8)}`, null));
      await app.providerCalls.advance(first);
      await closeItems(p.paymentId);
      await inTx((tx) => seenUnpaid(tx, p.paymentId));
      const second = await refund();
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 8)}`, usd(400n)));
      await app.providerCalls.advance(second);
      // G-COM-002-14: while its alert is open nothing more is refunded, so it must be possible to close
      await expect(refund(100)).rejects.toMatchObject({
        details: { precondition: 'EARLIER_REQUEST_UNDECIDED' },
      });
      await closeItems(p.paymentId);
      // no record says what was really paid back, so closing the alert frees nothing (G-COM-005-13)
      await expect(refund(100)).rejects.toMatchObject({
        details: { precondition: 'EARLIER_REFUND_NOT_CHECKED' },
      });
      expect(fake.scripts.refund.callCount).toBe(2);
    });

    test('only the last alert stays: another one about the same request can be closed, by two people at once too', async () => {
      const p = await held();
      const ask = await captureAsked(p);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, more(p.job.price)));
      await app.providerCalls.advance(ask);
      await inTx(async (tx) => {
        const item = await reconciliationRepository.createReconciliationItem(tx, {
          id: randomUUID(),
          kind: 'PROVIDER_ANSWER_CONFLICT',
          paymentId: p.paymentId,
          difference: usd(0n),
          detectedAt: world.now,
        });
        await reconciliationRepository.recordItemOperation(tx, item.id, ask.operationId);
      });
      const open = (await paymentOf(p.paymentId)).reconciliation_items;
      expect(open).toHaveLength(2);
      const closes = await Promise.allSettled(
        open.map((item) =>
          inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(STAFF),
              paymentId: p.paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at it',
              expectedVersion: item.version,
            }),
          ),
        ),
      );
      expect(closes.map((c) => c.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
    });
  });

  describe('a charge reported for an earlier attempt while the payment still waits (box 4)', () => {
    /** Closes each open alert once, at the same moment; how many were closed. */
    async function closeAll(paymentId: string): Promise<number> {
      const open = (await paymentOf(paymentId)).reconciliation_items.filter(
        (i) => i.status === 'OPEN',
      );
      const closes = await Promise.allSettled(
        open.map((item) =>
          inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(STAFF),
              paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at it',
              expectedVersion: item.version,
            }),
          ),
        ),
      );
      return closes.filter((c) => c.status === 'fulfilled').length;
    }

    async function firstRejected(): Promise<Declined> {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      await app.providerCalls.advance(first);
      return { ...p, first };
    }

    test.each([
      ['rejected', firstRejected],
      ['declined', () => declined()],
    ] as const)(
      '%s, tried again and then reported: the last of all its alerts stays',
      async (_name, first) => {
        for (let round = 0; round < 6; round += 1) {
          const p = await first();
          const second = await retried(p.paymentId);
          await report(p, { operationId: p.first.operationId });
          await app.providerCalls.advance(second);
          expect((await kindsOf(p.paymentId)).filter((k) => k.endsWith(':OPEN'))).toEqual([
            'PROVIDER_ANSWER_CONFLICT:OPEN',
            'PROVIDER_CALL_NOT_SENT:OPEN',
          ]);
          // two alerts about two requests, closed by two people at the same moment
          expect(await closeAll(p.paymentId)).toBe(1);
          expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
        }
      },
    );

    test('not tried again: its last alert stays, and can be closed once the payment has moved', async () => {
      const p = await declined();
      await report(p, { operationId: p.first.operationId });
      expect(await closeAll(p.paymentId)).toBe(1);
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      // no command moves it yet; the end is written by hand
      await rows("UPDATE commerce.payments SET state = 'CAPTURED' WHERE id = $1", [p.paymentId]);
      expect(await closeAll(p.paymentId)).toBe(1);
    });
  });

  describe('G-COM-005-29: the id of the charge already carries another request (a defect)', () => {
    async function mismatched(otherAnswer: ReturnType<typeof answer> | null): Promise<Held> {
      const p = await held();
      const ask = await captureAsked(p);
      fake.scripts.capture.script(
        otherAnswer ?? scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
      );
      await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'capture',
          input: {
            operationId: ask.operationId,
            authorizationReference: p.hold,
            amount: usd(1n),
            platformFee: usd(0n),
          },
        },
        { correlationId: 'defect', cancellation: NEVER_CANCELLED },
      );
      expect(await app.providerCalls.advance(ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_MISMATCH',
        resolved: true,
      });
      return p;
    }

    test('nothing proves what it did: no second try, and its last alert cannot be closed', async () => {
      const p = await mismatched(null);
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_CALL_MISMATCH:OPEN']);
    });

    test('the only send was declined: its alert can be closed, as the retry asks for, and the decline is shown in its place', async () => {
      const p = await mismatched(answer('DECLINED', null, null));
      await closeItems(p.paymentId);
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_CALL_MISMATCH:RESOLVED',
        'PROVIDER_DECLINED:OPEN',
      ]);
    });
  });

  describe('a charge that was sent more than once and then declined (ruling of 2026-12-24)', () => {
    /** The provider did not take the first send; a staff SEND_AGAIN sends it again, and it is declined. */
    async function sentTwice(payment: Held, ask: FollowUp): Promise<void> {
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      await app.providerCalls.advance(ask);
      const read = followUpOf(await reconcile(payment.paymentId, ask.operationId, 'SEND_AGAIN'));
      fake.scripts.capture.script(answer('DECLINED', payment.hold, null));
      await app.providerCalls.advance(read, { resolverUserId: STAFF });
      // FIX-COM-005 box 4: nothing moves the payment, so its last alert stays in sight
      expect(await closeRefused(payment.paymentId)).toBe('REQUEST_STUCK');
    }

    test('is not proven declined: no second try, and its last alert cannot be closed', async () => {
      const p = await held();
      await sentTwice(p, await captureAsked(p));
      expect(fake.scripts.capture.callCount).toBe(2);
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      expect((await paymentOf(p.paymentId)).state).toBe('CAPTURE_PENDING');
    });

    test('stops a third try too, whichever earlier request it was', async () => {
      const p = await declined();
      await sentTwice(p, await retried(p.paymentId));
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });

    test('a charge sent once and declined may still be tried again, and works', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
      expect(await capturesOf(p.paymentId)).toBe('1');
    });
  });

  /**
   * The review's double charge: a report says "declined" while the first charge is still out. The
   * report proves nothing about the call, which may yet answer that it worked. Whatever it answers,
   * no second charge is sent.
   */
  describe('a report says declined while the first charge is still on its way', () => {
    async function declinedAhead(settled: boolean, late: (p: Held) => ReturnType<typeof answer>) {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(late(p));
      const sending = deferred();
      const gate = deferred();
      const sender = composeFor(db(), world, pausedCaptures(sending.resolve, gate.promise), {
        outbox,
      });
      const sent = sender.providerCalls.advance(first);
      await sending.promise;
      const early = await report(p, {
        operationId: first.operationId,
        outcome: 'DECLINED',
        amount: null,
      });
      // the report's own step after its commit; it can be late or lost
      if (settled) expect(await settleCallFromWebhook(db(), early.delivery)).toBe('SETTLED');
      const answers = async () => {
        gate.resolve();
        await sent;
      };
      return { p, first, answers };
    }
    const otherReference = () => `pi_${randomUUID().slice(0, 12)}`;
    /** What the first charge answers in the end; its amount is the test price. */
    const LATE = {
      charged: (p: Held) => answer('SUCCEEDED', p.hold, p.job.price),
      'charged, under another reference': (p: Held) =>
        answer('SUCCEEDED', otherReference(), p.job.price),
      pending: (p: Held) => answer('PENDING', p.hold, null),
      'pending, under another reference': () => answer('PENDING', otherReference(), null),
      unknown: () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
    } as const;
    const cases = (Object.keys(LATE) as (keyof typeof LATE)[]).flatMap((late) =>
      [true, false].map((settled) => ({ late, settled })),
    );

    test.each(cases)(
      'no second try, before the answer or after it: $late (record settled by the report: $settled)',
      async ({ late, settled }) => {
        const { p, first, answers } = await declinedAhead(settled, LATE[late]);
        expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_DECLINED:OPEN']);
        expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
        expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
        await answers();
        expect(fake.scripts.capture.callCount).toBe(1);
        // nothing proves that it took nothing, so the last alert stays in sight
        await closeAllButLast(p.paymentId);
        expect(await refused(p.paymentId)).toMatchObject({
          code: 'COMMERCE_PRECONDITION_NOT_MET',
        });
        expect(await app.providerCalls.advance(first)).toMatchObject({ kind: 'RESOLVED' });
        expect(fake.scripts.capture.callCount).toBe(1);
      },
    );

    test.each([true, false])(
      'the call then answers declined as well: only now a second try (record settled by the report: %s)',
      async (settled) => {
        const { p, answers } = await declinedAhead(settled, ({ hold }) =>
          answer('DECLINED', hold, null),
        );
        expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
        await answers();
        const second = await retried(p.paymentId);
        fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
        expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'APPLIED' });
        expect(await capturesOf(p.paymentId)).toBe('1');
      },
    );

    test('checked again at the send: an earlier decline that is only a report sends nothing', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      // no command leads here now that the press refuses it; the send must not rely on the press
      await inTx((tx) => setTestPaymentCall(tx, p.first.operationId, 'ANSWERED_BY_A_REPORT'));
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await inTx((tx) => readPaymentCall(tx, second.operationId))).toBeUndefined();
    });

    test('a declined report after the answer was lost, confirmed by a person, proves nothing either', async () => {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(first);
      const late = await report(p, {
        operationId: first.operationId,
        outcome: 'DECLINED',
        amount: null,
      });
      expect(await settleCallFromWebhook(db(), late.delivery)).toBe('SETTLED');
      await reconcile(p.paymentId, first.operationId, 'CONFIRM');
      expect(await closeRefused(p.paymentId)).toBe('REQUEST_STUCK');
      expect(await inTx((tx) => readPaymentCall(tx, first.operationId))).toMatchObject({
        status: 'DECLINED',
      });
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });
  });

  describe('a charge reported for an attempt that was declined', () => {
    const forms = [
      ['naming the attempt', (p: Declined) => ({ operationId: p.first.operationId })],
      ['naming only the hold', () => ({})],
      [
        'naming an attempt it cannot be matched to (kept unmatched)',
        (p: Declined) => ({ operationId: p.first.operationId, reference: `ch_${p.hold}` }),
      ],
      ['with no amount', (p: Declined) => ({ operationId: p.first.operationId, amount: null })],
    ] as const;

    test.each(forms)('stops every further try for good: a report %s', async (_name, form) => {
      const p = await declined();
      await report(p, form(p));
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
      await closeAllButLast(p.paymentId);
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
      expect(await paymentOf(p.paymentId)).toMatchObject({ state: 'CAPTURE_PENDING' });
    });

    test('opens an alert of its own, even while the declined one is open', async () => {
      const p = await declined();
      const { outcome } = await report(p, { operationId: p.first.operationId });
      expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:OPEN',
      ]);
    });

    test('a repeated decline is kept, opens nothing and does not stop the second try', async () => {
      const p = await declined();
      const { outcome } = await report(p, {
        operationId: p.first.operationId,
        outcome: 'DECLINED',
        amount: null,
      });
      expect(outcome).toMatchObject({ disposition: 'KEPT' });
      expect(await kindsOf(p.paymentId)).toEqual(['PROVIDER_DECLINED:OPEN']);
      await expect(retried(p.paymentId)).resolves.toBeDefined();
    });

    test('a hold of the same reference at another payment provider does not count', async () => {
      const p = await declined();
      const found = await inTx((tx) =>
        providerEventRepository.hasReportedCharge(tx, {
          paymentId: p.paymentId,
          provider: fake.providers.provider,
          operationIds: [p.first.operationId],
          holdReferences: [p.hold],
          otherHolds: [],
          since: null,
        }),
      );
      expect(found).toBe(false);
      await report(p, {});
      const ask = (provider: string) =>
        inTx((tx) =>
          providerEventRepository.hasReportedCharge(tx, {
            paymentId: randomUUID(),
            provider,
            operationIds: [],
            holdReferences: [p.hold],
            otherHolds: [],
            since: null,
          }),
        );
      expect(await ask(fake.providers.provider)).toBe(true);
      expect(await ask('another')).toBe(false);
    });

    test("the attempt's own answer said charged after a report had said declined: never tried again", async () => {
      const p = await held();
      const first = await captureAsked(p);
      fake.scripts.capture.script(answer('SUCCEEDED', p.hold, p.job.price));
      const sending = deferred();
      const gate = deferred();
      const sender = composeFor(db(), world, pausedCaptures(sending.resolve, gate.promise), {
        outbox,
      });
      const sent = sender.providerCalls.advance(first);
      await sending.promise;
      const early = await report(p, {
        operationId: first.operationId,
        outcome: 'DECLINED',
        amount: null,
      });
      expect(await settleCallFromWebhook(db(), early.delivery)).toBe('SETTLED');
      gate.resolve();
      await sent;
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:OPEN',
      ]);
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
      await closeAllButLast(p.paymentId);
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
    });

    test('between the press and the send: nothing is sent, and a person is told', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      await report(p, { operationId: p.first.operationId });
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await inTx((tx) => readPaymentCall(tx, second.operationId))).toBeUndefined();
      await closeAllButLast(p.paymentId);
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
      // and a later step sends nothing either
      expect(await app.providerCalls.advance(second)).toMatchObject({ kind: 'RESOLVED' });
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('being recorded at the moment of the send: the send waits for it, then sends nothing', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      const recorded = deferred();
      const commit = deferred();
      const reporting = report(p, { operationId: p.first.operationId }, () => {
        recorded.resolve();
        return commit.promise;
      });
      await recorded.promise;
      const sending = app.providerCalls.advance(second);
      try {
        await vi.waitFor(
          async () => {
            expect(
              await rows(
                "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%commerce.payments%'",
              ),
            ).toHaveLength(1);
          },
          { timeout: 10_000 },
        );
      } finally {
        commit.resolve();
      }
      await reporting;
      expect(await sending).toMatchObject({ reconciliationKind: 'PROVIDER_CALL_NOT_SENT' });
      expect(fake.scripts.capture.callCount).toBe(1);
    });
  });

  describe('at most one successful capture, in every order', () => {
    const success = (p: Held) => answer('SUCCEEDED', p.hold, p.job.price);

    async function expectOneCapture(p: Held): Promise<void> {
      expect((await paymentOf(p.paymentId)).state).toBe('CAPTURED');
      expect(await capturesOf(p.paymentId)).toBe('1');
      expect(ofType('payment_captured')).toHaveLength(1);
      expect(await refused(p.paymentId)).toMatchObject({
        code: 'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
      });
    }

    test('the second works, then the first is reported charged: one capture, and a person is told', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(success(p));
      await app.providerCalls.advance(second);
      await report(p, { operationId: p.first.operationId });
      expect(await kindsOf(p.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
      await expectOneCapture(p);
    });

    test('the first is reported charged while the second is on its way, then the second answers charged', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(success(p));
      const sending = deferred();
      const gate = deferred();
      const sender = composeFor(db(), world, pausedCaptures(sending.resolve, gate.promise), {
        outbox,
      });
      const sent = sender.providerCalls.advance(second);
      await sending.promise;
      await report(p, { operationId: p.first.operationId });
      expect(await capturesOf(p.paymentId)).toBe('0');
      gate.resolve();
      await sent;
      expect(await kindsOf(p.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      await expectOneCapture(p);
    });

    test('the second is reported charged before its own answer, and again after it', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(success(p));
      const sending = deferred();
      const gate = deferred();
      const sender = composeFor(db(), world, pausedCaptures(sending.resolve, gate.promise), {
        outbox,
      });
      const sent = sender.providerCalls.advance(second);
      await sending.promise;
      const early = await report(p, { operationId: second.operationId });
      expect(early.outcome).toMatchObject({ disposition: 'APPLIED' });
      await settleCallFromWebhook(db(), early.delivery);
      gate.resolve();
      await sent;
      const again = await report(p, { operationId: second.operationId });
      expect(again.outcome).toMatchObject({ disposition: 'ALREADY_APPLIED' });
      await expectOneCapture(p);
    });

    test('an unknown second answer stops any third try; its own late report, confirmed by a person, finishes the case', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      expect(await app.providerCalls.advance(second)).toMatchObject({
        reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
        resolved: false,
      });
      expect(await refused(p.paymentId)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      const late = await report(p, { operationId: second.operationId });
      expect(late.outcome).toMatchObject({ disposition: 'RECONCILIATION' });
      await settleCallFromWebhook(db(), late.delivery);
      expect(await capturesOf(p.paymentId)).toBe('0');
      await reconcile(p.paymentId, second.operationId, 'CONFIRM');
      await expectOneCapture(p);
    });

    test('an unknown second answer and the first reported charged: no third try, and no capture recorded without a person', async () => {
      const p = await declined();
      const second = await retried(p.paymentId);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await app.providerCalls.advance(second);
      await report(p, { operationId: p.first.operationId });
      expect(await refused(p.paymentId)).toEqual(precondition('CHARGE_REPORTED'));
      expect(await capturesOf(p.paymentId)).toBe('0');
      // a status read that shows the charge, confirmed by a person, finishes it (the chosen provider
      // cannot answer this read today: G-COM-005-12)
      const read = followUpOf(await reconcile(p.paymentId, second.operationId, 'READ'));
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference: p.hold,
          amount: p.job.price,
          occurredAt: ANSWERED,
        }),
      );
      await app.providerCalls.advance(read, { resolverUserId: STAFF });
      await reconcile(p.paymentId, second.operationId, 'CONFIRM');
      await expectOneCapture(p);
    });

    test('two staff members press at once: one second try, the other is refused', async () => {
      for (let n = 0; n < ROUNDS; n += 1) {
        const p = await declined();
        const { version } = await paymentOf(p.paymentId);
        const calls = await Promise.allSettled([
          retry(p.paymentId, { version }),
          retry(p.paymentId, { version }),
        ]);
        expect(calls.map((c) => c.status).sort()).toEqual(['fulfilled', 'rejected']);
        const failed = calls.find((c) => c.status === 'rejected');
        expect((failed?.reason as { code?: string }).code).toBe('VERSION_CONFLICT');
        expect((await paymentOf(p.paymentId)).intents).toHaveLength(3);
      }
    });

    test('no alert about a payment is saved while a press holds the payment: the ones checked are the ones closed', async () => {
      const p = await declined();
      const waits = { saving: Promise.resolve() };
      await inTx(async (tx) => {
        await paymentRepository.lockPayment(tx, p.paymentId);
        let saved = false;
        waits.saving = inTx((other) =>
          reconciliationRepository.createReconciliationItem(other, {
            kind: 'PROVIDER_ANSWER_CONFLICT',
            paymentId: p.paymentId,
            difference: usd(0n),
            detectedAt: world.now,
          }),
        ).then(() => {
          saved = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(saved).toBe(false);
        expect(
          await reconciliationRepository.listReconciliationItemsForPayment(tx, p.paymentId),
        ).toHaveLength(1);
      });
      await waits.saving;
      expect(await refused(p.paymentId)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
    });

    test('a press and its send race a report that the first charge worked: never refused, never charged after the report', async () => {
      for (let n = 0; n < ROUNDS; n += 1) {
        const p = await declined();
        const before = fake.scripts.capture.callCount;
        fake.scripts.capture.script(success(p));
        const [pressed, reported] = await Promise.allSettled([
          retried(p.paymentId).then((second) => app.providerCalls.advance(second)),
          report(p, { operationId: p.first.operationId }),
        ]);
        // the report is taken on its first delivery: no deadlock, no write conflict
        expect(reported.status, String((reported as PromiseRejectedResult).reason)).toBe(
          'fulfilled',
        );
        if (pressed.status === 'rejected') {
          expect((pressed.reason as { code?: string }).code).toBe('COMMERCE_PRECONDITION_NOT_MET');
        }
        const sent = fake.scripts.capture.callCount - before;
        expect(Number(await capturesOf(p.paymentId))).toBe(sent);
        if (sent === 0) {
          const none = createScriptedPaymentProvider();
          fake = none;
          app = composeFor(db(), world, fake.providers, { outbox });
        }
      }
    });

    test('the database refuses a second open charge request of one payment', async () => {
      const p = await held();
      await captureAsked(p);
      const error: unknown = await inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.provider_call_intents
               (operation_id, payment_id, currency, command, provider_operation, amount_minor,
                payment_authorization_id, split_policy_name, split_policy_version, split_rate_bps,
                asked_by_user_id, asked_at)
             SELECT gen_random_uuid(), payment_id, currency, command, provider_operation,
                    amount_minor, payment_authorization_id, split_policy_name, split_policy_version,
                    split_rate_bps, asked_by_user_id, asked_at
               FROM commerce.provider_call_intents
              WHERE payment_id = $1 AND command = 'CapturePayment'`,
          [p.paymentId],
        ),
      ).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({
        cause: expect.objectContaining({
          constraint: 'provider_call_intents_open_capture_key',
        }) as unknown,
      });
      // through a repository it is a conflict (409), not a server error
      expect(translateWriteFailure(error)).toMatchObject({ code: 'COMMERCE_WRITE_CONFLICT' });
    });
  });
});
