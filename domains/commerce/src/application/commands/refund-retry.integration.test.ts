import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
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
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication, FollowUp } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { providerEventRepository } from '../../infrastructure/repositories/records-repositories.js';
import {
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';
import { requireNoEarlierRequest } from './earlier-requests.js';
import { wasRefundReported } from './refund-attempts.js';

/**
 * FIX-COM-005, "A declined refund may be sent again" (OD-COM-003-03; plan F-1 to F-10), on a real
 * PostgreSQL with the scripted provider. The rule every test serves: the homeowner gets a refund once.
 * Test amounts and test references only.
 */
const ANSWERED = new Date('2026-11-27T09:59:58.000Z');
const REPORTED = new Date('2026-11-27T09:59:59.000Z');
const OTHER_STAFF = randomUUID();
const ROUNDS = 12;
const FIFTY = usd(5_000n);

const answer = (
  status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
  reference: string | null,
  amount: Money | null,
) => succeed({ status, providerReference: reference, amount, occurredAt: ANSWERED });

const newReference = (): string => `re_${randomUUID().slice(0, 12)}`;

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Paid {
  readonly job: Job;
  readonly paymentId: string;
}
interface Asked extends Paid {
  readonly refundId: string;
  readonly ask: FollowUp;
}

describe('FIX-COM-005: a declined refund may be sent again', () => {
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
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const refundsOf = (paymentId: string) =>
    rows<{ id: string; status: string; amount: string; replaces: string | null }>(
      `SELECT id, status, amount_minor::text AS amount, replaces_refund_id AS replaces
         FROM commerce.refunds WHERE payment_id = $1 ORDER BY created_at, id`,
      [paymentId],
    );
  const statusOf = async (paymentId: string, refundId: string) =>
    (await refundsOf(paymentId)).find((r) => r.id === refundId)?.status;
  const kindsOf = async (paymentId: string) =>
    (await paymentOf(paymentId)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();

  /** A captured payment of 125.50. */
  async function captured(): Promise<Paid> {
    const job = seedJob(world);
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
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    fake.scripts.capture.script(answer('SUCCEEDED', `ch_${randomUUID().slice(0, 12)}`, job.price));
    const { version } = await paymentOf(payment.id);
    const charged = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(charged))).toMatchObject({ kind: 'APPLIED' });
    return { job, paymentId: payment.id };
  }

  async function askRefund(paid: Paid, amount: Money = FIFTY): Promise<Asked> {
    const { version } = await paymentOf(paid.paymentId);
    const asked = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId: paid.paymentId,
        expectedVersion: version,
        amount: { amount_minor: Number(amount.amountMinor), currency: 'USD' },
        reason: 'part of the work was not done',
      }),
    );
    return { ...paid, refundId: String(asked.data.refund_id), ask: followUpOf(asked) };
  }

  async function decline(asked: Asked, reference: string | null = null): Promise<Asked> {
    fake.scripts.refund.script(answer('DECLINED', reference, null));
    expect(await app.providerCalls.advance(asked.ask)).toMatchObject({
      reconciliationKind: 'PROVIDER_DECLINED',
      resolved: true,
    });
    return asked;
  }
  const declined = async () => decline(await askRefund(await captured()));

  async function retry(
    of: Asked,
    over: { actor?: string; reason?: unknown; version?: number; refundId?: string } = {},
  ) {
    const version = over.version ?? (await paymentOf(of.paymentId)).version;
    return inTx((tx) =>
      app.commands.retryDeclinedRefund(tx, {
        actor: person(over.actor ?? STAFF),
        paymentId: of.paymentId,
        refundId: over.refundId ?? of.refundId,
        expectedVersion: version,
        reason: 'reason' in over ? over.reason : 'the account works again',
      }),
    );
  }
  async function retried(of: Asked, over: Parameters<typeof retry>[1] = {}): Promise<Asked> {
    const asked = await retry(of, over);
    return { ...of, refundId: String(asked.data.refund_id), ask: followUpOf(asked) };
  }

  /** A refused retry writes nothing and asks nobody. */
  async function refused(of: Asked, over: Parameters<typeof retry>[1] = {}) {
    const before = [await paymentOf(of.paymentId), await refundsOf(of.paymentId)];
    const calls = fake.scripts.refund.callCount;
    const error = await appRejection(retry(of, over));
    expect([await paymentOf(of.paymentId), await refundsOf(of.paymentId)]).toEqual(before);
    expect(fake.scripts.refund.callCount).toBe(calls);
    return { code: error.code, details: error.details };
  }
  const precondition = (name: string) => ({
    code: 'COMMERCE_PRECONDITION_NOT_MET',
    details: { precondition: name },
  });

  async function report(
    of: Asked,
    outcome: 'CONFIRMED' | 'DECLINED',
    input: {
      readonly operationId?: string;
      readonly beforeCommit?: () => Promise<void>;
      readonly reference?: string;
      /** The report's own step after its commit: it settles the call that has not answered. */
      readonly settles?: true;
      /** The report names only this provider object, and no operation of Fixora. */
      readonly onlyReference?: string;
    } = {},
  ) {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'REFUND',
        outcome,
        providerReference: input.onlyReference ?? input.reference ?? newReference(),
        amount: FIFTY,
        occurredAt: REPORTED,
        ...(input.onlyReference === undefined
          ? { operationId: input.operationId ?? of.ask.operationId }
          : {}),
      }),
    );
    const { recorded, delivery } = await inTx(async (tx) => {
      // the sweep joins a report only through its receipt
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const received = await readPaymentWebhook(tx, verified, fake.providers.provider);
      const written = await app.providerWebhooks.record(tx, received);
      await input.beforeCommit?.();
      return { recorded: written, delivery: received };
    });
    if (input.settles) expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
    return recorded;
  }

  /** The refund's call is with the provider, and its answer waits until `open`. */
  async function pausedRefund(asked: Asked, answers: ReturnType<typeof answer>) {
    const started = deferred();
    const gate = deferred();
    const { gateway, payouts } = fake.providers;
    const paused = registerPaymentProviders({
      gateway: Object.freeze({
        ...gateway,
        refund: async (...args: Parameters<typeof gateway.refund>) => {
          started.resolve();
          await gate.promise;
          return gateway.refund(...args);
        },
      }),
      payouts,
    });
    fake.scripts.refund.script(answers);
    const sending = composeFor(db(), world, paused).providerCalls.advance(asked.ask);
    await started.promise;
    return { sending, open: gate.resolve };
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

  describe('the new refund', () => {
    test('replaces the declined one for the same amount under a new operation id, is sent after the commit, and works', async () => {
      const first = await declined();
      const before = await paymentOf(first.paymentId);
      const second = await retried(first);
      expect(second.ask.operationId).not.toBe(first.ask.operationId);
      expect(fake.scripts.refund.callCount).toBe(1);
      expect((await paymentOf(first.paymentId)).state).toBe(before.state);
      expect(await refundsOf(first.paymentId)).toEqual([
        { id: first.refundId, status: 'FAILED', amount: '5000', replaces: null },
        { id: second.refundId, status: 'REQUESTED', amount: '5000', replaces: first.refundId },
      ]);
      expect(await kindsOf(first.paymentId)).toEqual(['PROVIDER_DECLINED:RESOLVED']);

      fake.scripts.refund.script(answer('SUCCEEDED', 're_second', FIFTY));
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
      const [one, two] = fake.sentInputs('refund');
      expect(two).toEqual({ ...(one as object), operationId: second.ask.operationId });
      expect(await statusOf(first.paymentId, second.refundId)).toBe('COMPLETED');
      expect((await paymentOf(first.paymentId)).state).toBe('PARTIALLY_REFUNDED');
      // a replayed key asks nobody
      await app.providerCalls.advance(second.ask, { noResend: true });
      expect(fake.scripts.refund.callCount).toBe(2);
    });

    test('is audited with its reason, the refund it replaces and the item it closed', async () => {
      const first = await declined();
      const [item] = (await paymentOf(first.paymentId)).reconciliation_items;
      const second = await retried(first);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === first.paymentId && row.action === 'payment.refund.retry',
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        reason: 'the account works again',
        after_summary: {
          operation_id: second.ask.operationId,
          refund_id: second.refundId,
          retried_operation_id: first.ask.operationId,
          failed_refund_id: first.refundId,
          closed_reconciliation_item_id: item?.id,
          refund_policy_version: 1,
        },
      });
    });

    test('staff see the failed refund with the published status and failed_at; the payer sees only the new one', async () => {
      const first = await declined();
      const second = await retried(first);
      const { refunds } = await paymentOf(first.paymentId);
      const failed = refunds.find((r) => r.id === first.refundId);
      const asked = refunds.find((r) => r.id === second.refundId);
      expect(failed).toMatchObject({ status: 'REQUESTED' });
      expect(failed?.failed_at).toEqual(expect.any(String));
      expect(asked).toMatchObject({ status: 'REQUESTED' });
      expect(asked).not.toHaveProperty('failed_at');
      const payer = await app.queries.getPayment(
        { kind: 'payer', userId: first.job.payerUserId },
        first.paymentId,
      );
      expect(payer.refunds.map((r) => r.id)).toEqual([second.refundId]);
    });

    test('declined again: a third is allowed, and it follows both', async () => {
      const first = await declined();
      const second = await decline(await retried(first));
      const third = await retried(second);
      expect((await refundsOf(first.paymentId)).map((r) => [r.status, r.replaces])).toEqual([
        ['FAILED', null],
        ['FAILED', first.refundId],
        ['REQUESTED', second.refundId],
      ]);
      // a report about the FIRST one still stops the third
      await report(first, 'CONFIRMED');
      expect(await app.providerCalls.advance(third.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.refund.callCount).toBe(2);
    });

    test('nothing sends one again on its own', async () => {
      const first = await declined();
      const later = { now: new Date(world.now.getTime() + 24 * 3_600_000) };
      await app.jobs.reconcilePayments(later);
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await refundsOf(first.paymentId)).toHaveLength(1);
    });
  });

  describe('G-COM-005-17: a refund the provider refused to take', () => {
    async function rejected(): Promise<Asked> {
      const of = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
      await app.providerCalls.advance(of.ask);
      expect(await kindsOf(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED:OPEN']);
      return of;
    }

    test('sent once, it may be sent again: its item is closed, the new one is sent and paid', async () => {
      const first = await rejected();
      const second = await retried(first);
      expect(await kindsOf(first.paymentId)).toEqual(['PROVIDER_NOT_APPLIED:RESOLVED']);
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, FIFTY));
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
      expect((await refundsOf(first.paymentId)).map((r) => r.status)).toEqual([
        'FAILED',
        'COMPLETED',
      ]);
      expect(fake.scripts.refund.callCount).toBe(2);
    });

    test('reported as paid: the report gets an item of its own, and it is never sent again', async () => {
      const first = await rejected();
      expect(await report(first, 'CONFIRMED')).toMatchObject({ disposition: 'RECONCILIATION' });
      expect(await kindsOf(first.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_NOT_APPLIED:OPEN',
      ]);
      expect(await refused(first)).toEqual(precondition('REFUND_REPORTED_PAID'));
    });

    test('reported as paid after it was sent again: the new one is not sent, the first counts again', async () => {
      const first = await rejected();
      const second = await retried(first);
      await report(first, 'CONFIRMED');
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      });
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
    });

    test('the same, but the new one was tried and not taken: it is closed, for it may never be sent', async () => {
      const first = await rejected();
      const second = await retried(first);
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(second.ask);
      await report(first, 'CONFIRMED');
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ resolved: true });
      expect(fake.scripts.refund.callCount).toBe(2);
      // G-COM-002-29, not solved: 50 was paid, and the closed 50 counts as well, for good
      await closeItems(first.paymentId);
      expect((await appRejection(askRefund(first, usd(2_551n)))).details).toMatchObject({
        rule: 'REFUND_EXCEEDS_REFUNDABLE',
      });
      await expect(askRefund(first, usd(2_549n))).resolves.toBeDefined();
    });

    test('rejected at a second attempt: the first one may have paid, so it is not proven', async () => {
      const of = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(of.ask);
      // sent once, and the provider was not there: that is no refusal of the request
      expect(await refused(of)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      const { version } = await paymentOf(of.paymentId);
      const read = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'READ',
          reason: 'send it again',
          expectedVersion: version,
        }),
      );
      fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
      await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      expect(fake.scripts.refund.callCount).toBe(2);
      expect(await refused(of)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });

    test('while another alert about the payment is open, it waits', async () => {
      const first = await rejected();
      await rows(
        `INSERT INTO commerce.reconciliation_items (id, payment_id, kind, difference_minor, currency, detected_at)
         SELECT gen_random_uuid(), id, 'PROVIDER_NOT_APPLIED', 0, currency, now()
           FROM commerce.payments WHERE id = $1`,
        [first.paymentId],
      );
      expect(await refused(first)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
    });
  });

  describe('what can still be refunded', () => {
    const REST = usd(7_549n); // 125.50 - 50.00 - 0.01: the most that leaves the chain intact

    test('the declined refund counts until it is replaced; then the new one counts in its place', async () => {
      const first = await declined();
      const tooMuch = usd(7_551n);
      expect((await appRejection(askRefund(first, tooMuch))).details).toMatchObject({
        rule: 'REFUND_EXCEEDS_REFUNDABLE',
      });
      const second = await retried(first);
      expect((await appRejection(askRefund(first, tooMuch))).details).toMatchObject({
        rule: 'REFUND_EXCEEDS_REFUNDABLE',
      });
      // G-COM-002-14: one refund at a time, so the rest is asked for once the new one was paid
      fake.scripts.refund.script(answer('SUCCEEDED', 're_paid', FIFTY));
      await app.providerCalls.advance(second.ask);
      await expect(askRefund(first, REST)).resolves.toBeDefined();
    });

    test('a late report that the failed refund was paid opens a conflict item and it counts again', async () => {
      const first = await declined();
      const second = await retried(first);
      const { version } = await paymentOf(first.paymentId);
      expect(await report(first, 'CONFIRMED')).toMatchObject({ disposition: 'RECONCILIATION' });
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
      expect(await kindsOf(first.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
      const after = await paymentOf(first.paymentId);
      expect(after.version).toBe(version + 1);
      expect(after.refunds.every((r) => r.failed_at === undefined)).toBe(true);
      // 50 + 50 count now, so 25.51 more is too much, and 25.49 is not
      expect((await appRejection(askRefund(first, usd(2_551n)))).details).toMatchObject({
        rule: 'REFUND_EXCEEDS_REFUNDABLE',
      });
      // (it fits, and is refused only because of the refunds before it: G-COM-002-14)
      expect((await appRejection(askRefund(first, usd(2_549n)))).details).toMatchObject({
        precondition: expect.stringMatching(/^EARLIER_/) as unknown,
      });
      // and the new refund, not sent yet, is not sent any more
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      });
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('two reports that the failed refund was paid share one open item', async () => {
      const first = await declined();
      await retried(first);
      await report(first, 'CONFIRMED');
      expect(await report(first, 'CONFIRMED')).toMatchObject({ disposition: 'KEPT' });
      expect(await kindsOf(first.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
    });

    test('also when the new refund was paid meanwhile: a person sees that the homeowner may have both', async () => {
      const first = await declined();
      const second = await retried(first);
      fake.scripts.refund.script(answer('SUCCEEDED', 're_paid', FIFTY));
      await app.providerCalls.advance(second.ask);
      await report(first, 'CONFIRMED');
      expect((await refundsOf(first.paymentId)).map((r) => r.status)).toEqual([
        'REQUESTED',
        'COMPLETED',
      ]);
      expect(await kindsOf(first.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    });

    test('a second report that it was declined changes nothing', async () => {
      const first = await declined();
      await retried(first);
      expect(await report(first, 'DECLINED')).toMatchObject({ disposition: 'KEPT' });
      expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
      expect(await kindsOf(first.paymentId)).toEqual(['PROVIDER_DECLINED:RESOLVED']);
    });
  });

  describe('refused', () => {
    test('a refund that is still waiting, and one the provider was too busy to take', async () => {
      const waiting = await askRefund(await captured());
      expect(await refused(waiting)).toEqual(precondition('DECLINE_NOT_PROVEN'));
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(waiting.ask);
      expect(await refused(waiting)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });

    test('a decline known only from a report', async () => {
      const asked = await askRefund(await captured());
      const { sending, open } = await pausedRefund(asked, answer('PENDING', null, null));
      await report(asked, 'DECLINED');
      const whileOut = await refused(asked);
      open();
      await sending;
      expect(whileOut).toEqual(precondition('DECLINE_NOT_PROVEN'));
      await closeItems(asked.paymentId);
      expect(await refused(asked, { actor: OTHER_STAFF })).toEqual(
        precondition('DECLINE_NOT_PROVEN'),
      );
    });

    test('a refund sent more than once: the last answer says nothing about the first attempt', async () => {
      const asked = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(asked.ask);
      const { version } = await paymentOf(asked.paymentId);
      const read = followUpOf(
        await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId: asked.paymentId,
            operationId: asked.ask.operationId,
            action: 'READ',
            reason: 'send it again',
            expectedVersion: version,
          }),
        ),
      );
      fake.scripts.refund.script(answer('DECLINED', null, null));
      await app.providerCalls.advance(read, { resolverUserId: STAFF });
      expect(fake.scripts.refund.callCount).toBe(2);
      expect(await refused(asked)).toEqual(precondition('DECLINE_NOT_PROVEN'));

      // G-COM-002-14: the guard on earlier requests refuses it too, but only while its item is open: a
      // person who closes the item has checked it. The command's own rule refuses first
      const runtime = runtimeFor(db(), world, fake.providers);
      const guard = (tx: Transaction) =>
        requireNoEarlierRequest(runtime, tx, 'refund', { workOrderId: '', id: asked.paymentId });
      expect((await appRejection(inTx(guard))).details).toEqual({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
      await closeItems(asked.paymentId);
      await expect(inTx(guard)).resolves.toBeUndefined();
      expect(await refused(asked)).toEqual(precondition('DECLINE_NOT_PROVEN'));
    });

    test('once a report said it was paid, also after a person closed the alert', async () => {
      const first = await declined();
      expect(await report(first, 'CONFIRMED')).toMatchObject({ disposition: 'RECONCILIATION' });
      expect(await kindsOf(first.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:OPEN',
      ]);
      expect(await refused(first)).toEqual(precondition('REFUND_REPORTED_PAID'));
      await closeItems(first.paymentId);
      expect(await refused(first)).toEqual(precondition('REFUND_REPORTED_PAID'));
      expect(await refused(first, { actor: OTHER_STAFF })).toEqual(
        precondition('REFUND_REPORTED_PAID'),
      );
    });

    test('once a report about a refund it replaced said that one was paid', async () => {
      const first = await declined();
      const second = await decline(await retried(first));
      await report(first, 'CONFIRMED');
      await closeItems(first.paymentId);
      expect(await refused(second, { actor: OTHER_STAFF })).toEqual(
        precondition('REFUND_REPORTED_PAID'),
      );
    });

    test('when the report that it was paid came before the call was recorded, and is not joined yet', async () => {
      const asked = await askRefund(await captured());
      expect(await report(asked, 'CONFIRMED')).toMatchObject({ disposition: 'HELD' });
      await decline(asked);
      expect(await refused(asked)).toEqual(precondition('REFUND_REPORTED_PAID'));
    });

    describe('when that report named only the provider\u2019s reference, and the call then answered "declined" with it', () => {
      /** Reported paid while the call had not answered: Fixora cannot join it yet, so it is held. */
      const reportedFirst = async (asked: Asked) => {
        const reference = newReference();
        expect(await report(asked, 'CONFIRMED', { onlyReference: reference })).toMatchObject({
          disposition: 'HELD',
        });
        await decline(asked, reference);
        return reference;
      };
      const sweep = async () => {
        const { outcomes } = await app.jobs.reconcileProviderFacts({
          now: new Date(world.now.getTime() + 60_000),
          factBatch: 1000,
        });
        return outcomes;
      };

      test('before the sweep joined it: found by the reference', async () => {
        const asked = await askRefund(await captured());
        await reportedFirst(asked);
        expect(await refused(asked)).toEqual(precondition('REFUND_REPORTED_PAID'));
      });

      test('after the sweep joined it and another person closed its alert: found by the operation', async () => {
        const asked = await askRefund(await captured());
        const reference = await reportedFirst(asked);
        await sweep();
        expect(
          await rows(
            `SELECT s.restored_operation_id AS operation FROM commerce.provider_event_fact_sweeps s
               JOIN commerce.provider_events e ON e.id = s.provider_event_id
              WHERE e.provider_object_reference = $1`,
            [reference],
          ),
        ).toEqual([{ operation: asked.ask.operationId }]);
        expect(await kindsOf(asked.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
        await closeItems(asked.paymentId, OTHER_STAFF);
        expect(await refused(asked)).toEqual(precondition('REFUND_REPORTED_PAID'));
      });

      test('about a refund that replaced a declined one: no third refund either', async () => {
        const second = await retried(await declined());
        await reportedFirst(second);
        expect(await refused(second)).toEqual(precondition('REFUND_REPORTED_PAID'));
      });

      test('the other way round, declined first: the reference joins the report at once', async () => {
        const reference = newReference();
        const asked = await decline(await askRefund(await captured()), reference);
        expect(await report(asked, 'CONFIRMED', { onlyReference: reference })).toMatchObject({
          disposition: 'RECONCILIATION',
        });
        await closeItems(asked.paymentId);
        expect(await refused(asked, { actor: OTHER_STAFF })).toEqual(
          precondition('REFUND_REPORTED_PAID'),
        );
      });

      test.each(['record', 'own answer'] as const)(
        'when an early report and the answer named different references: the one in its %s counts',
        async (where) => {
          const asked = await askRefund(await captured());
          const recorded = newReference();
          const answered = newReference();
          const { sending, open } = await pausedRefund(asked, answer('DECLINED', answered, null));
          const held = await report(asked, 'CONFIRMED', {
            onlyReference: where === 'record' ? recorded : answered,
          });
          expect(held).toMatchObject({ disposition: 'HELD' });
          await report(asked, 'DECLINED', { reference: recorded, settles: true });
          open();
          await sending;
          expect(
            await inTx((tx) =>
              wasRefundReported(
                { providerEvents: providerEventRepository },
                tx,
                asked.ask.operationId,
              ),
            ),
          ).toBe(true);
        },
      );

      test('the same reference at another payment provider does not count', async () => {
        const reference = newReference();
        const asked = await decline(await askRefund(await captured()), reference);
        const reportedAt = (provider: string) =>
          inTx(async (tx) => {
            const event = await providerEventRepository.recordProviderEvent(tx, {
              provider,
              providerEventId: `evt_${randomUUID().slice(0, 12)}`,
              eventKind: 'REFUND_CONFIRMED',
              providerObjectReference: reference,
              occurredAt: REPORTED,
              receivedAt: REPORTED,
            });
            await providerEventRepository.recordProviderEventFact(tx, {
              providerEventId: event.id,
              subject: 'REFUND',
              outcome: 'CONFIRMED',
              amount: FIFTY,
              echoedOperationId: null,
              namedRequest: null,
              ask: { kind: 'HELD' },
              dispute: null,
              needsConfirmation: false,
              disposition: 'HELD',
              reconciliationItemId: null,
              recordedAt: world.now,
            });
            return wasRefundReported(
              { providerEvents: providerEventRepository },
              tx,
              asked.ask.operationId,
            );
          });
        expect(await reportedAt('another')).toBe(false);
        expect(await reportedAt(fake.providers.provider)).toBe(true);
      });

      test('a held report that it was declined, or about another refund, holds nothing back', async () => {
        const asked = await askRefund(await captured());
        const reference = newReference();
        await report(asked, 'DECLINED', { onlyReference: reference });
        await report(asked, 'CONFIRMED', { onlyReference: newReference() });
        await decline(asked, reference);
        await expect(retried(asked)).resolves.toBeDefined();
      });
    });

    test('while another alert about the payment is open; and for the person who closed a conflict about this refund', async () => {
      const first = await declined();
      const itemId = randomUUID();
      await inTx(async (tx) => {
        await tx.query(
          `INSERT INTO commerce.reconciliation_items
             (id, kind, payment_id, currency, difference_minor, detected_at)
           VALUES ($1, 'PROVIDER_ANSWER_CONFLICT', $2, 'USD', 0, $3)`,
          [itemId, first.paymentId, world.now],
        );
        await tx.query(
          `INSERT INTO commerce.reconciliation_item_operations
             (reconciliation_item_id, operation_id) VALUES ($1, $2)`,
          [itemId, first.ask.operationId],
        );
      });
      expect(await refused(first)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
      await closeItems(first.paymentId);
      expect(await refused(first)).toEqual(precondition('SECOND_PERSON_NEEDED'));
      await expect(retried(first, { actor: OTHER_STAFF })).resolves.toBeDefined();
    });

    test('the payer, a member of the company the payment pays, no reason, an old version, no active policy', async () => {
      const first = await declined();
      expect((await refused(first, { actor: first.job.payerUserId })).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      const { payee_organization_id: payee } = await paymentOf(first.paymentId);
      world.memberships.set(OTHER_STAFF, [payee]);
      expect((await refused(first, { actor: OTHER_STAFF })).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      expect((await refused(first, { reason: ' ' })).code).toBe('COMMERCE_REQUEST_INVALID');
      expect((await refused(first, { version: 1 })).code).toBe('VERSION_CONFLICT');
      world.policies.delete('commerce.refund');
      expect((await refused(first)).code).toBe('COMMERCE_POLICY_NOT_CONFIGURED');
    });

    test('an unknown refund, a refund of another payment, a completed one and one already replaced', async () => {
      const first = await declined();
      expect((await refused(first, { refundId: randomUUID() })).code).toBe(
        'COMMERCE_REFUND_NOT_FOUND',
      );
      const other = await declined();
      expect((await refused(first, { refundId: other.refundId })).code).toBe(
        'COMMERCE_REFUND_NOT_FOUND',
      );
      const second = await retried(first);
      expect(await refused(first)).toEqual(precondition('REFUND_NOT_REQUESTED'));
      fake.scripts.refund.script(answer('SUCCEEDED', 're_done', FIFTY));
      await app.providerCalls.advance(second.ask);
      expect(await refused(second)).toEqual(precondition('REFUND_NOT_REQUESTED'));
    });
  });

  describe('while another refund of the payment is unclear (G-COM-002-14)', () => {
    test('one the provider still works on, with no alert: the retry is refused', async () => {
      const first = await declined();
      const other = await askRefund(first);
      fake.scripts.refund.script(answer('PENDING', 're_other', null));
      expect(await app.providerCalls.advance(other.ask)).toMatchObject({ kind: 'WAITING' });
      expect(await kindsOf(first.paymentId)).toEqual(['PROVIDER_DECLINED:OPEN']);
      expect(await refused(first)).toEqual(precondition('EARLIER_REQUEST_UNDECIDED'));
    });

    test('one that becomes unclear between the press and the send: nothing is sent', async () => {
      const other = await declined();
      const first = await decline(await askRefund(other));
      const second = await retried(first);
      await report(other, 'CONFIRMED');
      const calls = fake.scripts.refund.callCount;
      expect(await app.providerCalls.advance(second.ask)).toEqual({
        kind: 'WAITING',
        reason: 'IN_PROGRESS',
      });
      expect(fake.scripts.refund.callCount).toBe(calls);
      // once a person looked at it, the same request may go
      await closeItems(first.paymentId);
      expect(await statusOf(first.paymentId, second.refundId)).toBe('REQUESTED');
    });
  });

  describe('G-COM-005-13: a refund that was never sent is withdrawn', () => {
    /** The second refund, whose send Fixora stopped because the first was reported paid. */
    async function stopped(): Promise<{ readonly first: Asked; readonly second: Asked }> {
      const first = await declined();
      const second = await retried(first);
      await report(first, 'CONFIRMED');
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      return { first, second };
    }
    async function withdraw(
      of: Asked,
      over: { actor?: string; reason?: unknown; version?: number; refundId?: string } = {},
    ) {
      const version = over.version ?? (await paymentOf(of.paymentId)).version;
      return inTx((tx) =>
        app.commands.withdrawUnsentRefund(tx, {
          actor: person(over.actor ?? STAFF),
          paymentId: of.paymentId,
          refundId: over.refundId ?? of.refundId,
          expectedVersion: version,
          reason: 'reason' in over ? over.reason : 'the first one was paid',
        }),
      );
    }
    async function notWithdrawn(of: Asked, over: Parameters<typeof withdraw>[1] = {}) {
      const before = [await paymentOf(of.paymentId), await refundsOf(of.paymentId)];
      const error = await appRejection(withdraw(of, over));
      expect([await paymentOf(of.paymentId), await refundsOf(of.paymentId)]).toEqual(before);
      return { code: error.code, details: error.details };
    }

    test('it stops counting, its item is closed, nobody is asked, and it is audited', async () => {
      const { first, second } = await stopped();
      const before = await paymentOf(second.paymentId);
      const calls = fake.scripts.refund.callCount;
      // the page finds the request of each refund by it
      expect(before.intents.find((i) => i.refund_id === second.refundId)).toMatchObject({
        operation_id: second.ask.operationId,
        provider_answer: { status: 'NOT_ASKED' },
      });
      const { followUp, data } = await withdraw(second);
      expect(followUp).toBeUndefined();
      expect(data.refund_id).toBe(second.refundId);
      expect(fake.scripts.refund.callCount).toBe(calls);
      expect(await statusOf(second.paymentId, second.refundId)).toBe('FAILED');
      // the first one, reported as paid, keeps counting and stays with a person
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
      expect((await paymentOf(second.paymentId)).state).toBe(before.state);
      expect(await kindsOf(second.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_CALL_NOT_SENT:RESOLVED',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === second.paymentId && row.action === 'payment.refund.withdraw',
      );
      const item = before.reconciliation_items.find((i) => i.kind === 'PROVIDER_CALL_NOT_SENT');
      expect(audit).toMatchObject([
        {
          reason: 'the first one was paid',
          after_summary: {
            operation_id: second.ask.operationId,
            refund_id: second.refundId,
            closed_reconciliation_item_id: item?.id,
          },
        },
      ]);
      // it is over: withdrawn once, never sent again, never sent late
      expect(await notWithdrawn(second)).toEqual(precondition('REFUND_NOT_REQUESTED'));
      expect(await refused(second)).toEqual(precondition('REFUND_NOT_REQUESTED'));
      await app.providerCalls.advance(second.ask);
      expect(fake.scripts.refund.callCount).toBe(calls);
    });

    test('also when a person closed its item before', async () => {
      const { second } = await stopped();
      await closeItems(second.paymentId, OTHER_STAFF);
      await withdraw(second);
      expect(await statusOf(second.paymentId, second.refundId)).toBe('FAILED');
    });

    const sentWith = async (
      step: ReturnType<typeof answer> | ReturnType<typeof scriptedFailure>,
    ) => {
      const of = await askRefund(await captured());
      fake.scripts.refund.script(step);
      await app.providerCalls.advance(of.ask);
      return of;
    };
    const rejected = () => sentWith(scriptedFailure(PROVIDER_REJECTED, 'refund'));

    test('a refund that was sent, and that nothing proves unpaid, is never withdrawn', async () => {
      const waiting = await sentWith(answer('PENDING', newReference(), null));
      expect(await notWithdrawn(waiting)).toEqual(precondition('REFUND_SENT'));
      const busy = await sentWith(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      expect(await notWithdrawn(busy)).toEqual(precondition('REFUND_SENT'));
      // sent twice: the last "no" says nothing about the first attempt
      const { version } = await paymentOf(busy.paymentId);
      const again = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: busy.paymentId,
          operationId: busy.ask.operationId,
          action: 'READ',
          reason: 'send it again',
          expectedVersion: version,
        }),
      );
      fake.scripts.refund.script(answer('DECLINED', null, null));
      await app.providerCalls.advance(followUpOf(again), { resolverUserId: STAFF });
      expect(fake.scripts.refund.callCount).toBe(3);
      expect(await notWithdrawn(busy)).toEqual(precondition('REFUND_SENT'));
    });

    test.each(['declined', 'rejected'] as const)(
      'G-COM-005-28: one the provider %s took nothing: it is withdrawn, its item is closed, and it is never sent again',
      async (how) => {
        const of = how === 'declined' ? await declined() : await rejected();
        const calls = fake.scripts.refund.callCount;
        await withdraw(of);
        expect(await statusOf(of.paymentId, of.refundId)).toBe('FAILED');
        expect((await kindsOf(of.paymentId)).filter((kind) => kind.endsWith(':OPEN'))).toEqual([]);
        expect(await refused(of)).toEqual(precondition('REFUND_NOT_REQUESTED'));
        await app.providerCalls.advance(of.ask);
        expect(fake.scripts.refund.callCount).toBe(calls);
      },
    );

    test('G-COM-005-28: a declined one that was reported as paid is not withdrawn; one reported afterwards counts again', async () => {
      const before = await declined();
      await report(before, 'CONFIRMED');
      expect(await notWithdrawn(before)).toEqual(precondition('REFUND_REPORTED_PAID'));
      await closeItems(before.paymentId, OTHER_STAFF);
      expect(await notWithdrawn(before)).toEqual(precondition('REFUND_REPORTED_PAID'));

      const after = await declined();
      await withdraw(after);
      await report(after, 'CONFIRMED');
      expect(await statusOf(after.paymentId, after.refundId)).toBe('REQUESTED');
      expect(await kindsOf(after.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
    });

    test('G-COM-005-28: nor a declined one while another alert is open, or by the person who closed a conflict about it', async () => {
      const of = await declined();
      const itemId = randomUUID();
      await rows(
        `INSERT INTO commerce.reconciliation_items
           (id, kind, payment_id, currency, difference_minor, detected_at)
         VALUES ($1, 'PROVIDER_ANSWER_CONFLICT', $2, 'USD', 0, $3)`,
        [itemId, of.paymentId, world.now],
      );
      await rows(
        `INSERT INTO commerce.reconciliation_item_operations
           (reconciliation_item_id, operation_id) VALUES ($1, $2)`,
        [itemId, of.ask.operationId],
      );
      expect(await notWithdrawn(of)).toEqual(precondition('RECONCILIATION_ITEM_OPEN'));
      await closeItems(of.paymentId);
      expect(await notWithdrawn(of)).toEqual(precondition('SECOND_PERSON_NEEDED'));
      await withdraw(of, { actor: OTHER_STAFF });
      expect(await statusOf(of.paymentId, of.refundId)).toBe('FAILED');
    });

    test('G-COM-005-28: nor one that the provider showed as paid when a person asked', async () => {
      const of = await declined();
      const { version } = await paymentOf(of.paymentId);
      const asked = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'READ',
          reason: 'is it paid',
          expectedVersion: version,
        }),
      );
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true as const,
          subject: 'REFUND' as const,
          status: 'SUCCEEDED' as const,
          providerReference: newReference(),
          amount: FIFTY,
          occurredAt: REPORTED,
        }),
      );
      await app.providerCalls.advance(followUpOf(asked), { resolverUserId: STAFF });
      expect(await notWithdrawn(of)).toEqual(precondition('REFUND_REPORTED_PAID'));
    });

    test('nor one that waits to be sent, one reported as paid, one completed or one of another payment', async () => {
      const waiting = await askRefund(await captured());
      expect(await notWithdrawn(waiting)).toEqual(precondition('REFUND_REQUEST_OPEN'));
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, FIFTY));
      await app.providerCalls.advance(waiting.ask);
      expect(await notWithdrawn(waiting)).toEqual(precondition('REFUND_NOT_REQUESTED'));
      const { second } = await stopped();
      await report(second, 'CONFIRMED');
      expect(await notWithdrawn(second)).toEqual(precondition('REFUND_REPORTED_PAID'));
      for (const refundId of [randomUUID(), waiting.refundId]) {
        expect(await notWithdrawn(second, { refundId })).toMatchObject({
          code: 'COMMERCE_REFUND_NOT_FOUND',
        });
      }
    });

    test('nor one that replaced a refund reported as paid under another reference; no other refund goes out', async () => {
      const first = await decline(
        await askRefund(await captured()),
        `re_${randomUUID().slice(0, 12)}`,
      );
      const second = await retried(first);
      // it names our request and another refund than the declined one, so it joins no call
      expect(await report(first, 'CONFIRMED')).toMatchObject({ disposition: 'HELD' });
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
      });
      const calls = fake.scripts.refund.callCount;
      expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
      expect(await notWithdrawn(second)).toEqual(precondition('REFUND_REPORTED_PAID'));
      await closeItems(second.paymentId, OTHER_STAFF);
      expect(await notWithdrawn(second)).toEqual(precondition('REFUND_REPORTED_PAID'));
      expect((await appRejection(askRefund(first))).details).toEqual({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
      expect(fake.scripts.refund.callCount).toBe(calls);
    });

    test('a withdrawn refund reported as paid afterwards: nothing more is refunded, and a person is told', async () => {
      const { first, second } = await stopped();
      await closeItems(first.paymentId, OTHER_STAFF);
      await withdraw(second);
      expect(await report(second, 'CONFIRMED')).toMatchObject({ disposition: 'HELD' });
      expect((await appRejection(askRefund(second, usd(1_000n)))).details).toEqual({
        precondition: 'EARLIER_REQUEST_UNDECIDED',
      });
      expect(await statusOf(second.paymentId, second.refundId)).toBe('FAILED');
      const swept = await app.jobs.reconcileProviderFacts({
        now: new Date(world.now.getTime() + 60 * 60_000),
        factBatch: 1_000,
        intentBatch: 1_000,
      });
      expect(Object.keys(swept.outcomes)).toContain('fact_awaiting_still_held');
      const told = await rows<{ status: string }>(
        `SELECT i.status FROM commerce.reconciliation_items i
           JOIN commerce.provider_events e ON e.id = i.provider_event_id
           JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
          WHERE f.echoed_operation_id = $1`,
        [second.ask.operationId],
      );
      expect(told.map((item) => item.status)).toEqual(['OPEN']);
    });

    test('the second one withdrawn, or being withdrawn: the first, reported as paid, is not sent again either', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const { first, second } = await stopped();
        const calls = fake.scripts.refund.callCount;
        const { version } = await paymentOf(first.paymentId);
        const [withdrawn, again] = await Promise.allSettled([
          withdraw(second, { version }),
          retry(first, { version }),
        ]);
        expect([withdrawn.status, again.status]).toEqual(['fulfilled', 'rejected']);
        expect(await refused(first)).toEqual(precondition('REFUND_REPORTED_PAID'));
        // nor after a person closed what is still open about it
        await closeItems(first.paymentId, OTHER_STAFF);
        expect(await refused(first)).toEqual(precondition('REFUND_REPORTED_PAID'));
        expect(fake.scripts.refund.callCount).toBe(calls);
      }
    });

    test('never by the payer or a member of the company, never without a reason or on an old version', async () => {
      const { second } = await stopped();
      const member = randomUUID();
      world.memberships.set(member, [second.job.payeeOrganizationId]);
      const version = (await paymentOf(second.paymentId)).version - 1;
      for (const [over, code] of [
        [{ actor: second.job.payerUserId }, 'COMMERCE_ACTOR_NOT_PERMITTED'],
        [{ actor: member }, 'COMMERCE_ACTOR_NOT_PERMITTED'],
        [{ reason: ' ' }, 'COMMERCE_REQUEST_INVALID'],
        [{ version }, 'VERSION_CONFLICT'],
      ] as const) {
        expect(await notWithdrawn(second, over)).toMatchObject({ code });
      }
    });

    test('the send holds the request first: the withdraw waits and is refused, the refund is sent once', async () => {
      const of = await askRefund(await captured());
      const { version } = await paymentOf(of.paymentId);
      const sending = deferred();
      const gate = deferred();
      const { gateway, payouts } = fake.providers;
      const slow = registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          refund: async (...args: Parameters<typeof gateway.refund>) => {
            sending.resolve();
            await gate.promise;
            return gateway.refund(...args);
          },
        }),
        payouts,
      });
      fake.scripts.refund.script(answer('SUCCEEDED', `re_${randomUUID().slice(0, 12)}`, FIFTY));
      const sent = composeFor(db(), world, slow).providerCalls.advance(of.ask);
      await sending.promise;
      expect(await appRejection(withdraw(of, { version }))).toMatchObject({
        details: { precondition: 'REFUND_SENT' },
      });
      gate.resolve();
      expect(await sent).toMatchObject({ kind: 'APPLIED' });
      expect(await statusOf(of.paymentId, of.refundId)).toBe('COMPLETED');
    });

    test('a withdraw racing the send that Fixora stops: either order ends with nothing sent and nothing counted twice', async () => {
      const ended: string[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const first = await declined();
        const second = await retried(first);
        await report(first, 'CONFIRMED');
        const calls = fake.scripts.refund.callCount;
        const { version } = await paymentOf(second.paymentId);
        const [withdrawn] = await Promise.allSettled([
          withdraw(second, { version }),
          app.providerCalls.advance(second.ask),
        ]);
        ended.push(withdrawn.status);
        expect(fake.scripts.refund.callCount).toBe(calls);
        // whoever came too early can do it now
        if (withdrawn.status === 'rejected') await withdraw(second);
        expect(await statusOf(second.paymentId, second.refundId)).toBe('FAILED');
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
      }
      expect(ended).toHaveLength(ROUNDS);
    });
  });

  describe('at the same moment', () => {
    test('the payment moves on while a retry waits for its lock: refused, what staff saw is out of date', async () => {
      const first = await declined();
      let pressed: Promise<unknown> = Promise.resolve();
      await inTx(async (tx) => {
        await tx.query('UPDATE commerce.payments SET version = version + 1 WHERE id = $1', [
          first.paymentId,
        ]);
        pressed = appRejection(retry(first));
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      expect(await pressed).toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await refundsOf(first.paymentId)).toHaveLength(1);
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('two staff members give one new refund', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const first = await declined();
        const { version } = await paymentOf(first.paymentId);
        const results = await Promise.allSettled([
          retry(first, { version }),
          retry(first, { version, actor: OTHER_STAFF }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const refunds = await refundsOf(first.paymentId);
        expect(refunds.map((r) => r.status).sort()).toEqual(['FAILED', 'REQUESTED']);
      }
    });

    test('a new refund for the freed amount and the retry never take more than was charged', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const first = await declined();
        const { version } = await paymentOf(first.paymentId);
        // even rounds: together too much; odd rounds: both would fit, but both name the same version
        const other = round % 2 === 0 ? usd(7_551n) : usd(1_000n);
        const results = await Promise.allSettled([
          retry(first, { version }),
          inTx((tx) =>
            app.commands.refundPayment(tx, {
              actor: person(OTHER_STAFF),
              paymentId: first.paymentId,
              expectedVersion: version,
              amount: { amount_minor: Number(other.amountMinor), currency: 'USD' },
              reason: 'another part',
            }),
          ),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
        const counting = (await refundsOf(first.paymentId)).filter((r) => r.status !== 'FAILED');
        const total = counting.reduce((sum, r) => sum + BigInt(r.amount), 0n);
        expect(total <= first.job.price.amountMinor).toBe(true);
      }
    });

    test('a report that it was paid, committed after the retry was asked: the new refund is not sent', async () => {
      const first = await declined();
      const second = await retried(first);
      const recorded = deferred();
      const gate = deferred();
      const reporting = report(first, 'CONFIRMED', {
        beforeCommit: async () => {
          recorded.resolve();
          await gate.promise;
        },
      });
      await recorded.promise;
      // the claim waits for the payment the report holds
      const sending = app.providerCalls.advance(second.ask);
      await new Promise((done) => setTimeout(done, 150));
      expect(fake.scripts.refund.callCount).toBe(1);
      gate.resolve();
      await reporting;
      expect(await sending).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('a held report that names only the reference, committed after the retry was asked: the new refund is not sent', async () => {
      const asked = await askRefund(await captured());
      const reference = newReference();
      const recorded = deferred();
      const gate = deferred();
      const reporting = report(asked, 'CONFIRMED', {
        onlyReference: reference,
        beforeCommit: async () => {
          recorded.resolve();
          await gate.promise;
        },
      });
      await recorded.promise;
      await decline(asked, reference);
      const second = await retried(asked);
      gate.resolve();
      expect(await reporting).toMatchObject({ disposition: 'HELD' });
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_CALL_NOT_SENT',
        resolved: true,
      });
      expect(fake.scripts.refund.callCount).toBe(1);
    });

    test('G-COM-002-23: a held report about a failed refund, committed after its replacement was paid: it counts against the next refund', async () => {
      const asked = await askRefund(await captured());
      const reference = newReference();
      const recorded = deferred();
      const gate = deferred();
      const reporting = report(asked, 'CONFIRMED', {
        onlyReference: reference,
        beforeCommit: async () => {
          recorded.resolve();
          await gate.promise;
        },
      });
      await recorded.promise;
      await decline(asked, reference);
      const second = await retried(asked);
      fake.scripts.refund.script(answer('SUCCEEDED', newReference(), FIFTY));
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
      gate.resolve();
      await reporting;
      // 50 is back, 50 more may be: with G-COM-005-13 staff cannot even ask for another 50
      expect(await appRejection(askRefund(asked))).toMatchObject({
        details: { precondition: 'EARLIER_REQUEST_UNDECIDED' },
      });
      expect(fake.scripts.refund.callCount).toBe(2);
    });

    test('a report racing the retry: whichever is first, nothing is lost and at most one refund is out unseen', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const first = await declined();
        const { version } = await paymentOf(first.paymentId);
        const calls = fake.scripts.refund.callCount;
        const [asked] = await Promise.allSettled([
          retry(first, { version }),
          report(first, 'CONFIRMED'),
        ]);
        if (asked.status === 'fulfilled') await app.providerCalls.advance(followUpOf(asked.value));
        expect(fake.scripts.refund.callCount).toBe(calls);
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
        expect(await kindsOf(first.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      }
    });
  });

  describe('the database refuses, whatever the code decided', () => {
    const constraintOf = async (work: Promise<unknown>): Promise<unknown> => {
      const error: unknown = await work.then(
        () => undefined,
        (e: unknown) => e,
      );
      for (let e = error; e instanceof Error; e = e.cause) {
        if ('constraint' in e && e.constraint !== undefined) return e.constraint;
      }
      return error;
    };

    test('a failed refund replaced twice, completed in one step, or replaced within another payment', async () => {
      const first = await declined();
      await retried(first);
      const insert = (paymentId: string, replaces: string) =>
        rows(
          `INSERT INTO commerce.refunds (payment_id, currency, amount_minor, requested_at, replaces_refund_id)
           VALUES ($1, 'USD', 1, now(), $2)`,
          [paymentId, replaces],
        );
      expect(await constraintOf(insert(first.paymentId, first.refundId))).toBe(
        'refunds_replaces_key',
      );
      const other = await declined();
      expect(await constraintOf(insert(first.paymentId, other.refundId))).toBe(
        'refunds_replaces_fkey',
      );
      const set = (sql: string) =>
        rows(`UPDATE commerce.refunds SET ${sql} WHERE id = $1`, [first.refundId]);
      expect(
        await constraintOf(set("status = 'COMPLETED', completed_at = now(), failed_at = NULL")),
      ).toBe('refunds_failed_fixed');
      expect(await constraintOf(set("status = 'REQUESTED'"))).toBe('refunds_failure_check');
      expect(await constraintOf(set('replaces_refund_id = gen_random_uuid()'))).toBe(
        'refunds_identity_fixed',
      );
    });
  });
});
