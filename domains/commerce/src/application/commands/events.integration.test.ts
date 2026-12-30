import { randomUUID } from 'node:crypto';

import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceOutboxEventInput, PaymentCommandData } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import {
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * FIX-COM-004 Part 1 (plan D-3 to D-6, section 4) on a real PostgreSQL with the scripted provider:
 * the outbox writer reads the saved rows in the change's own transaction and hands one event per
 * fact to the outbox; an applied answer is audited under the system actor that applied it; a
 * failing append rolls the whole change back. The outbox here records what it is given inside the
 * caller's transaction; `apps/api` runs the same writer over the real outbox, which validates each
 * envelope against its registered schema. Test amounts only.
 */
const ANSWER_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'];
const PROVIDER_TIME = new Date('2026-11-27T09:59:58.000Z');
const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string | null, minor: bigint | null) =>
  succeed({
    status,
    providerReference: reference,
    amount: minor === null ? null : usd(minor),
    occurredAt: PROVIDER_TIME,
  });

describe('FIX-COM-004 Part 1: Commerce events through the outbox writer', () => {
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
  let failAppend: string | undefined;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    appended = [];
    failAppend = undefined;
    app = composeFor(db(), world, fake.providers, {
      outbox: {
        async append(tx, input) {
          // inside the caller's transaction: a statement proves the transaction is still open
          await tx.query('SELECT 1');
          if (failAppend === input.event_type) throw new Error('outbox append failed');
          appended.push(input);
          return input;
        },
      },
    });
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const types = (): string[] => appended.map((e) => e.event_type);
  const ofType = (suffix: string): CommerceOutboxEventInput[] =>
    appended.filter((e) => e.event_type === `fixora.commerce.${suffix}`);

  async function created(job: Job): Promise<PaymentCommandData> {
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const result = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return result.data;
  }

  async function authorized(job: Job): Promise<string> {
    const { payment } = await created(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return payment.id;
  }

  async function captureAsked(job: Job, paymentId: string) {
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    const before = await app.queries.getPaymentAsStaff(paymentId);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        reason: 'the work is done',
        actor: person(STAFF),
        paymentId,
        expectedVersion: before.version,
      }),
    );
  }

  test('PAYMENT_CREATED: by the payer, at the stored creation, in the creation transaction', async () => {
    const job = seedJob(world);
    const { payment } = await created(job);
    expect(types()).toEqual(['fixora.commerce.payment_created']);
    const [event] = appended;
    const [row] = await rows<{ created_at: Date }>(
      'SELECT created_at FROM commerce.payments WHERE id = $1',
      [payment.id],
    );
    expect(event).toMatchObject({
      event_version: 1,
      producer: 'commerce',
      aggregate_type: 'Payment',
      aggregate_id: payment.id,
      actor_type: 'user',
      actor_id: job.payerUserId,
      market_id: null,
      causation_id: null,
      occurred_at: row?.created_at,
      payload: {
        payment_id: payment.id,
        work_order_id: job.workOrderId,
        payee_organization_id: job.payeeOrganizationId,
        currency: 'USD',
        payment_state: 'CREATED',
      },
    });
  });

  test('a failing append rolls the creation back: no payment, no audit row', async () => {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    failAppend = 'fixora.commerce.payment_created';
    await expect(
      inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      ),
    ).rejects.toThrow(/outbox append failed/);
    const payments = await rows('SELECT id FROM commerce.payments WHERE work_order_id = $1', [
      job.workOrderId,
    ]);
    expect(payments).toEqual([]);
    expect(await readAuditEvents(db(), { actorId: job.payerUserId })).toEqual([]);
  });

  test('PAYMENT_AUTHORIZED: the hold applied from the answer, by the provider-answer actor, audited once', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    // the ask (CREATED -> AUTHORIZATION_PENDING) announces nothing: section 9 names no event for it
    expect(types()).toEqual([
      'fixora.commerce.payment_created',
      'fixora.commerce.payment_authorized',
    ]);
    const view = await app.queries.getPaymentAsStaff(paymentId);
    const hold = view.authorizations[0];
    expect(ofType('payment_authorized')[0]).toMatchObject({
      actor_type: 'system',
      actor_id: ANSWER_ACTOR,
      aggregate_id: paymentId,
      payload: {
        payment_id: paymentId,
        work_order_id: job.workOrderId,
        payment_authorization_id: hold?.id,
        sequence_number: 1,
        scope_version_id: job.scopeVersionId,
        amount: { amount_minor: Number(job.price.amountMinor), currency: 'USD' },
        payment_state: 'AUTHORIZED',
      },
    });
    const audit = (await readAuditEvents(db(), { actorId: ANSWER_ACTOR })).filter(
      (row) => row.resource_id === paymentId,
    );
    expect(audit.map((row) => [row.actor_type, row.action])).toEqual([
      ['system', 'payment.provider-answer.apply'],
    ]);
    expect(audit[0]?.after_summary).toMatchObject({
      state: 'AUTHORIZED',
      command: 'AuthorizePayment',
    });
    // a repeated advance applies nothing more: no second event, no second audit row
    const [intent] = await rows<{ operation_id: string }>(
      'SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1',
      [paymentId],
    );
    if (intent === undefined) throw new Error('no intent');
    expect(
      await app.providerCalls.advance({ operationId: intent.operation_id, read: false }),
    ).toEqual({
      kind: 'RESOLVED',
      resolution: 'APPLIED',
    });
    expect(ofType('payment_authorized')).toHaveLength(1);
    expect(
      (await readAuditEvents(db(), { actorId: ANSWER_ACTOR })).filter(
        (row) => row.resource_id === paymentId,
      ),
    ).toHaveLength(1);
  });

  test('a raised hold publishes PAYMENT_AUTHORIZED for the second authorization; the payment stays AUTHORIZED', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const newer = approveChange(world, job, usd(15_000n));
    const before = await app.queries.getPaymentAsStaff(paymentId);
    fake.scripts.adjustAuthorization.script(answer('SUCCEEDED', 'pi_1', 15_000n));
    const asked = await inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: before.version,
      }),
    );
    await app.providerCalls.advance(followUpOf(asked));
    const raised = ofType('payment_authorized');
    expect(raised.map((e) => (e.payload as { sequence_number: number }).sequence_number)).toEqual([
      1, 2,
    ]);
    expect(raised[1]?.payload).toMatchObject({
      scope_version_id: newer,
      amount: { amount_minor: 15_000, currency: 'USD' },
      payment_state: 'AUTHORIZED',
    });
  });

  test('PAYMENT_AUTHORIZATION_FAILED: a declined authorization', async () => {
    const job = seedJob(world);
    const { payment } = await created(job);
    fake.scripts.authorize.script(answer('DECLINED', null, null));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(asked));
    expect(ofType('payment_authorization_failed')).toEqual([
      expect.objectContaining({
        actor_id: ANSWER_ACTOR,
        payload: {
          payment_id: payment.id,
          work_order_id: job.workOrderId,
          payment_state: 'AUTH_FAILED',
        },
      }),
    ]);
  });

  test('PAYMENT_CAPTURED with its capture; the capture ask itself announces nothing', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
    const asked = await captureAsked(job, paymentId);
    expect(ofType('payment_captured')).toEqual([]);
    await app.providerCalls.advance(followUpOf(asked));
    const view = await app.queries.getPaymentAsStaff(paymentId);
    expect(ofType('payment_captured')).toEqual([
      expect.objectContaining({
        actor_id: ANSWER_ACTOR,
        payload: {
          payment_id: paymentId,
          work_order_id: job.workOrderId,
          payment_capture_id: view.capture?.id,
          amount: { amount_minor: Number(job.price.amountMinor), currency: 'USD' },
          payment_state: 'CAPTURED',
        },
      }),
    ]);
  });

  test('PAYMENT_CAPTURE_FAILED with RECONCILIATION_EXCEPTION_CREATED: a declined capture reaches a person', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    fake.scripts.capture.script(answer('DECLINED', null, null));
    const asked = await captureAsked(job, paymentId);
    const outcome = await app.providerCalls.advance(followUpOf(asked));
    expect(outcome).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_DECLINED',
    });
    const itemId = (outcome as { reconciliationItemId: string }).reconciliationItemId;
    expect(types().slice(-2)).toEqual([
      'fixora.commerce.reconciliation_exception_created',
      'fixora.commerce.payment_capture_failed',
    ]);
    expect(ofType('payment_capture_failed')[0]?.payload).toEqual({
      payment_id: paymentId,
      work_order_id: job.workOrderId,
      reconciliation_item_id: itemId,
      payment_state: 'CAPTURE_PENDING',
    });
    expect(ofType('reconciliation_exception_created')[0]).toMatchObject({
      aggregate_type: 'ReconciliationItem',
      aggregate_id: itemId,
      payload: {
        reconciliation_item_id: itemId,
        payment_id: paymentId,
        kind: 'PROVIDER_DECLINED',
        difference: { amount_minor: 0, currency: 'USD' },
      },
    });
  });

  test('REFUND_REQUESTED by the staff member, then REFUND_COMPLETED with the payment state after it', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
    await app.providerCalls.advance(followUpOf(await captureAsked(job, paymentId)));
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    const before = await app.queries.getPaymentAsStaff(paymentId);
    fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 500n));
    const asked = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: before.version,
        amount: { amount_minor: 500, currency: 'USD' },
        reason: 'test refund',
      }),
    );
    const refundId = asked.data.payment.refunds[0]?.id;
    expect(ofType('refund_requested')).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_id: STAFF,
        payload: {
          payment_id: paymentId,
          work_order_id: job.workOrderId,
          refund_id: refundId,
          amount: { amount_minor: 500, currency: 'USD' },
        },
      }),
    ]);
    await app.providerCalls.advance(followUpOf(asked));
    expect(ofType('refund_completed')).toEqual([
      expect.objectContaining({
        actor_id: ANSWER_ACTOR,
        payload: {
          payment_id: paymentId,
          work_order_id: job.workOrderId,
          refund_id: refundId,
          amount: { amount_minor: 500, currency: 'USD' },
          payment_state: 'PARTIALLY_REFUNDED',
        },
      }),
    ]);
  });

  test('an unclear outcome: one item and one RECONCILIATION_EXCEPTION_CREATED, however often it is advanced', async () => {
    const job = seedJob(world);
    const { payment } = await created(job);
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(asked));
    await app.providerCalls.advance(followUpOf(asked));
    expect(ofType('reconciliation_exception_created')).toHaveLength(1);
    expect(ofType('reconciliation_exception_created')[0]?.payload).toMatchObject({
      kind: 'PROVIDER_OUTCOME_UNKNOWN',
    });
    // nothing was applied, so nothing is audited as an applied answer
    expect(
      (await readAuditEvents(db(), { actorId: ANSWER_ACTOR })).filter(
        (row) => row.resource_id === payment.id,
      ),
    ).toEqual([]);
  });

  test('a failing append of an applied answer rolls the application back; the intent stays open', async () => {
    const job = seedJob(world);
    const { payment } = await created(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    failAppend = 'fixora.commerce.payment_authorized';
    await expect(app.providerCalls.advance(followUpOf(asked))).rejects.toThrow(
      /outbox append failed/,
    );
    const view = await app.queries.getPaymentAsStaff(payment.id);
    expect(view.state).toBe('AUTHORIZATION_PENDING');
    expect(view.authorizations).toEqual([]);
    expect(view.requests).toEqual([expect.objectContaining({ status: 'WAITING' })]);
    // once the outbox works, the recorded answer is applied (PC-8: from the record, no new call)
    failAppend = undefined;
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    expect(fake.scripts.authorize.callCount).toBe(1);
    expect(ofType('payment_authorized')).toHaveLength(1);
  });
  describe('review MAJOR-3: a decline established on an intent that already holds an item', () => {
    const capturesFailed = (paymentId: string) =>
      ofType('payment_capture_failed').filter(
        (e) => (e.payload as { payment_id: string }).payment_id === paymentId,
      );

    test('a person-confirmed capture decline publishes PAYMENT_CAPTURE_FAILED once, against the first item', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      const asked = await captureAsked(job, paymentId);
      const unclear = await app.providerCalls.advance(followUpOf(asked));
      expect(unclear).toMatchObject({ reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN' });
      const itemId = (unclear as { reconciliationItemId: string }).reconciliationItemId;
      const operationId = followUpOf(asked).operationId;
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'CAPTURE',
          status: 'DECLINED',
          providerReference: 'ch_1',
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      const staffAsk = async (action: 'READ' | 'CONFIRM') => {
        const version = (await app.queries.getPaymentAsStaff(paymentId)).version;
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(STAFF),
            paymentId,
            operationId,
            action,
            reason: 'the capture answer was lost',
            expectedVersion: version,
          }),
        );
      };
      const read = await staffAsk('READ');
      await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF });
      expect(capturesFailed(paymentId)).toEqual([]);
      await staffAsk('CONFIRM');
      expect(capturesFailed(paymentId)).toEqual([
        expect.objectContaining({
          actor_type: 'user',
          actor_id: STAFF,
          payload: expect.objectContaining({ reconciliation_item_id: itemId }) as unknown,
        }),
      ]);
      // the intent is resolved: a second confirmation is refused and publishes nothing more
      await expect(staffAsk('CONFIRM')).rejects.toThrow();
      await app.providerCalls.advance(followUpOf(asked));
      expect(capturesFailed(paymentId)).toHaveLength(1);
    });

    test('a late decline after a sweep item publishes PAYMENT_CAPTURE_FAILED once; replays add nothing', async () => {
      const job = seedJob(world);
      const paymentId = await authorized(job);
      const asked = await captureAsked(job, paymentId);
      const swept = await app.jobs.reconcilePayments({
        now: new Date(world.now.getTime() + 11 * 60_000),
        batch: 1000,
      });
      expect(swept.outcomes.item_provider_call_not_sent ?? 0).toBeGreaterThanOrEqual(1);
      fake.scripts.capture.script(answer('DECLINED', null, null));
      const late = await app.providerCalls.advance(followUpOf(asked));
      // the outcome names the decline; the item is the sweep's, which keeps its kind (G-COM-004-5)
      expect(late).toMatchObject({ reconciliationKind: 'PROVIDER_DECLINED', resolved: true });
      expect(
        (capturesFailed(paymentId)[0]?.payload as { reconciliation_item_id?: string } | undefined)
          ?.reconciliation_item_id,
      ).toBe((late as { reconciliationItemId: string }).reconciliationItemId);
      expect(capturesFailed(paymentId)).toHaveLength(1);
      await app.providerCalls.advance(followUpOf(asked));
      await app.providerCalls.advance(followUpOf(asked));
      expect(capturesFailed(paymentId)).toHaveLength(1);
    });
  });
  test('re-review N-3: a staff SEND_AGAIN whose answer is applied is audited and published under that person', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
    const asked = await captureAsked(job, paymentId);
    await app.providerCalls.advance(followUpOf(asked));
    const operationId = followUpOf(asked).operationId;
    const version = (await app.queries.getPaymentAsStaff(paymentId)).version;
    const read = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId,
        operationId,
        action: 'SEND_AGAIN',
        reason: 'send the capture again',
        expectedVersion: version,
      }),
    );
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
    expect(
      await app.providerCalls.advance(followUpOf(read), { resolverUserId: STAFF }),
    ).toMatchObject({
      kind: 'APPLIED',
    });
    expect(ofType('payment_captured')).toEqual([
      expect.objectContaining({ actor_type: 'user', actor_id: STAFF }),
    ]);
    const applied = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (r) => r.resource_id === paymentId && r.action === 'payment.provider-answer.apply',
    );
    expect(applied.map((r) => r.actor_type)).toEqual(['user']);
    expect(
      (await readAuditEvents(db(), { actorId: ANSWER_ACTOR })).filter(
        (r) => r.resource_id === paymentId && r.action === 'payment.provider-answer.apply',
      ),
    ).toHaveLength(1); // the authorization only, applied by the after-commit step
  });
});
