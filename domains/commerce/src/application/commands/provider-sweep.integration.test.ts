import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PaymentFactSubject,
  readPaymentCall,
  readPaymentWebhook,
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

import type {
  CommerceApplication,
  CommerceOutbox,
  CommerceOutboxEventInput,
} from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { RECONCILE_PROVIDER_FACTS_SETTINGS } from './provider-sweep.js';
import {
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';

/**
 * FIX-COM-004 Part 3 (plan P3-D1 to P3-D12; ADR-0019 PC-5, PC-5a B, PC-7 as amended 2026-12-01) on a
 * real PostgreSQL with the scripted provider (OD-W6-17): the provider-calling half of
 * `ReconcilePayments` over the facts Part 2's recorder kept and the calls left unknown. Every case
 * counts what the provider was sent: the sweep never sends, it only reads a call already unknown.
 * Test amounts and test references only.
 */
const SWEEP_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.reconcile-provider-facts'];
const MINUTE = 60_000;
const EVENT_TIME = new Date('2026-11-27T09:59:59.000Z');
const ANSWER_TIME = new Date('2026-11-27T09:59:58.000Z');
const answer = (
  status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
  reference: string | null,
  minor: bigint | null,
) =>
  succeed({
    status,
    providerReference: reference,
    amount: minor === null ? null : usd(minor),
    occurredAt: ANSWER_TIME,
  });

interface SweepRow {
  readonly restored_ask_kind: string | null;
  readonly restored_operation_id: string | null;
  readonly needs_confirmation: boolean | null;
  readonly settlement: string | null;
  readonly outcome: string;
  readonly awaiting_code: string | null;
  readonly reconciliation_item_id: string | null;
}

describe('FIX-COM-004 Part 3: the provider sweep (ReconcileProviderFacts)', () => {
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
  let day = 0;
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };
  const sends = (): number =>
    fake.scripts.authorize.callCount +
    fake.scripts.capture.callCount +
    fake.scripts.refund.callCount +
    fake.scripts.adjustAuthorization.callCount;

  beforeEach(async () => {
    world = newWorld();
    // each test a day after the previous one; the first run hands the earlier tests' leftovers to a
    // person, so each test sees only its own facts and calls
    day += 1;
    world.now = new Date(Date.parse('2027-01-01T00:00:00.000Z') + day * 24 * 60 * MINUTE);
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    await app.jobs.reconcileProviderFacts({ now: world.now, factBatch: 1000, intentBatch: 1000 });
    appended = [];
  });

  const sweepLater = (minutes: number, over: { factBatch?: number } = {}) =>
    app.jobs.reconcileProviderFacts({
      now: new Date(world.now.getTime() + minutes * MINUTE),
      ...over,
    });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const sweptOf = async (eventId: string): Promise<SweepRow | undefined> =>
    (
      await rows<SweepRow>(
        `SELECT s.* FROM commerce.provider_event_fact_sweeps s
         JOIN commerce.provider_events e ON e.id = s.provider_event_id
         WHERE e.provider_event_id = $1`,
        [eventId],
      )
    )[0];
  const itemsOf = (paymentId: string) =>
    rows<{ id: string; kind: string; status: string }>(
      'SELECT id, kind, status FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY detected_at, id',
      [paymentId],
    );
  const intentOf = async (operationId: string) =>
    (
      await rows<{ resolution: string | null; reconciliation_item_id: string | null }>(
        'SELECT resolution, reconciliation_item_id FROM commerce.provider_call_intents WHERE operation_id = $1',
        [operationId],
      )
    )[0];
  const attemptsOf = (operationId: string) =>
    rows<{ attempt: number; outcome: string }>(
      'SELECT attempt, outcome FROM commerce.provider_call_read_attempts WHERE operation_id = $1 ORDER BY attempt',
      [operationId],
    );
  const stateOf = async (paymentId: string) =>
    (
      await rows<{ state: string }>('SELECT state FROM commerce.payments WHERE id = $1', [
        paymentId,
      ])
    )[0]?.state;

  /** The route's steps: the receipt (unless left out), the fact read and Commerce's record. */
  async function deliver(
    eventId: string,
    data: {
      readonly subject: PaymentFactSubject;
      readonly outcome: 'CONFIRMED' | 'DECLINED';
      readonly providerReference?: string | null;
      readonly amount?: Money | null;
      readonly operationId?: string | null;
      readonly occurredAt?: Date;
    },
    options: { readonly receipt?: boolean } = {},
  ): Promise<unknown> {
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({ ...data, occurredAt: data.occurredAt ?? EVENT_TIME }),
    );
    return inTx(async (tx) => {
      if (options.receipt !== false) {
        await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      }
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      return app.providerWebhooks.record(tx, delivery);
    });
  }

  async function created(job: Job) {
    await inTx((tx) => seedProfile(tx, job.payerUserId, fake.providers.provider));
    return (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment;
  }

  async function authorizeAsked(job: Job) {
    const payment = await created(job);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    return { paymentId: payment.id, asked, operationId: followUpOf(asked).operationId };
  }

  async function authorized(job: Job): Promise<string> {
    const { paymentId, asked } = await authorizeAsked(job);
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
    return paymentId;
  }

  async function captureAsked(paymentId: string) {
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    const before = await app.queries.getPaymentAsStaff(paymentId);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: before.version,
      }),
    );
  }

  /** A capture whose answer was lost: the intent open with an unknown item. */
  async function lostCapture(job: Job): Promise<{ paymentId: string; operationId: string }> {
    const paymentId = await authorized(job);
    const asked = await captureAsked(paymentId);
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
      kind: 'RECONCILIATION',
      resolved: false,
    });
    return { paymentId, operationId: followUpOf(asked).operationId };
  }

  test('a fact held at receipt joins once its call answered, and is applied under the sweep actor', async () => {
    const job = seedJob(world);
    const { paymentId, asked, operationId } = await authorizeAsked(job);
    const eventId = `evt_${randomUUID()}`;
    expect(
      await deliver(eventId, {
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: 'pi_1',
        amount: job.price,
        operationId,
      }),
    ).toMatchObject({ disposition: 'HELD' });
    // the call answers it is still pending: the payment waits, the fact stays held
    fake.scripts.authorize.script(answer('PENDING', 'pi_1', null));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
      kind: 'WAITING',
    });
    const sent = sends();
    const summary = await sweepLater(1);
    expect(summary.outcomes).toMatchObject({ fact_applied: 1 });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'APPLIED' });
    expect(await sweptOf(eventId)).toMatchObject({
      restored_ask_kind: 'RECORDED',
      restored_operation_id: operationId,
      needs_confirmation: false,
      outcome: 'APPLIED',
      awaiting_code: null,
    });
    expect(appended.filter((e) => e.event_type === 'fixora.commerce.payment_authorized')).toEqual([
      expect.objectContaining({ actor_type: 'system', actor_id: SWEEP_ACTOR }),
    ]);
    const audit = (await readAuditEvents(db(), { actorId: SWEEP_ACTOR })).filter(
      (row) => row.resource_id === paymentId,
    );
    expect(audit.map((row) => row.action)).toEqual(['payment.provider-answer.apply']);
    expect(sends()).toBe(sent);
    // a second run changes nothing: the fact is swept once
    const count = appended.length;
    expect((await sweepLater(30)).outcomes).toEqual({});
    expect(appended.length).toBe(count);
  });

  test('a held fact whose call already applied is ALREADY_APPLIED: nothing published', async () => {
    const job = seedJob(world);
    const { paymentId, asked, operationId } = await authorizeAsked(job);
    const eventId = `evt_${randomUUID()}`;
    await deliver(eventId, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: 'pi_1',
      amount: job.price,
      operationId,
    });
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    await app.providerCalls.advance(followUpOf(asked));
    const count = appended.length;
    expect((await sweepLater(1)).outcomes).toMatchObject({ fact_already_applied: 1 });
    expect(await sweptOf(eventId)).toMatchObject({
      outcome: 'ALREADY_APPLIED',
      settlement: 'NOT_OPEN',
    });
    expect(appended.length).toBe(count);
    expect(await itemsOf(paymentId)).toEqual([]);
  });

  test('a fact still held waits within the margin, then is handed to a person with no item (G-COM-004-9)', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const eventId = `evt_${randomUUID()}`;
    // a refund made on the provider dashboard: no ask of Fixora's will ever join it
    await deliver(eventId, {
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: 're_dashboard_1',
      amount: usd(100n),
    });
    expect((await sweepLater(5)).outcomes).toEqual({ fact_still_held: 1 });
    expect(await sweptOf(eventId)).toBeUndefined();
    expect((await sweepLater(11)).outcomes).toEqual({ fact_awaiting_still_held: 1 });
    expect(await sweptOf(eventId)).toMatchObject({
      restored_ask_kind: 'HELD',
      needs_confirmation: false,
      outcome: 'AWAITING_PERSON',
      awaiting_code: 'STILL_HELD',
      reconciliation_item_id: null,
    });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await itemsOf(paymentId)).toEqual([]);
    expect((await sweepLater(30)).outcomes).toEqual({});
  });

  test('the oldest fact first: a batch of one takes the earliest occurred_at', async () => {
    const newer = `evt_${randomUUID()}`;
    const older = `evt_${randomUUID()}`;
    for (const [eventId, occurredAt] of [
      [newer, new Date('2020-01-02T00:00:00.000Z')],
      [older, new Date('2020-01-01T00:00:00.000Z')],
    ] as const) {
      await deliver(eventId, {
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: `re_${randomUUID().slice(0, 8)}`,
        amount: usd(100n),
        occurredAt,
      });
    }
    expect((await sweepLater(11, { factBatch: 1 })).facts).toBe(1);
    expect(await sweptOf(older)).toMatchObject({ awaiting_code: 'STILL_HELD' });
    expect(await sweptOf(newer)).toBeUndefined();
    await sweepLater(11, { factBatch: 1 });
    expect(await sweptOf(newer)).toMatchObject({ awaiting_code: 'STILL_HELD' });
  });

  test('a dispute awaits a person; a fact with no platform receipt is never restored', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const dispute = `evt_${randomUUID()}`;
    const unreceipted = `evt_${randomUUID()}`;
    await deliver(dispute, {
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: 'dp_1',
      amount: usd(100n),
    });
    await deliver(
      unreceipted,
      { subject: 'REFUND', outcome: 'CONFIRMED', providerReference: 're_x', amount: usd(100n) },
      { receipt: false },
    );
    // a held fact is looked at every run: without a receipt it can never be restored, so it goes
    // to a person at once; a kept (not held) fact waits for the margin before it is looked at
    expect((await sweepLater(5)).outcomes).toEqual({ fact_awaiting_no_receipt: 1 });
    expect((await sweepLater(11)).outcomes).toEqual({ fact_awaiting_dispute: 1 });
    expect(await sweptOf(dispute)).toMatchObject({
      restored_ask_kind: 'NONE',
      outcome: 'AWAITING_PERSON',
      awaiting_code: 'DISPUTE',
    });
    expect(await sweptOf(unreceipted)).toMatchObject({
      restored_ask_kind: null,
      needs_confirmation: null,
      outcome: 'AWAITING_PERSON',
      awaiting_code: 'NO_RECEIPT',
    });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
  });

  test('a lost settlement is run again from the recorded fact: SETTLED once, the person flag kept', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await lostCapture(job);
    const [item] = await itemsOf(paymentId);
    const eventId = `evt_${randomUUID()}`;
    expect(
      await deliver(eventId, {
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_1',
        amount: job.price,
        operationId,
      }),
    ).toMatchObject({ disposition: 'RECONCILIATION', reconciliationItemId: item?.id });
    // the route's after-commit settlement never ran (a crash): the call record is still unknown
    expect((await inTx((tx) => readPaymentCall(tx, operationId)))?.status).toBe('UNKNOWN');
    const sent = sends();
    expect((await sweepLater(11)).outcomes).toMatchObject({ fact_settlement_checked: 1 });
    expect((await inTx((tx) => readPaymentCall(tx, operationId)))?.status).toBe('SUCCEEDED');
    expect(await sweptOf(eventId)).toMatchObject({
      restored_ask_kind: 'RECORDED',
      restored_operation_id: operationId,
      needs_confirmation: true,
      settlement: 'SETTLED',
      outcome: 'SETTLEMENT_CHECKED',
    });
    // nothing moves: a person confirms (PC-5a B)
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
    expect(sends()).toBe(sent);
  });

  test('a fact kept for an intent with a person joins that person item', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const asked = await captureAsked(paymentId);
    const operationId = followUpOf(asked).operationId;
    fake.scripts.capture.script(answer('DECLINED', 'ch_1', null));
    await app.providerCalls.advance(followUpOf(asked));
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    const items = await itemsOf(paymentId);
    expect(items).toHaveLength(1);
    const eventId = `evt_${randomUUID()}`;
    expect(
      await deliver(eventId, {
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_1',
        amount: job.price,
        operationId,
      }),
    ).toMatchObject({ disposition: 'KEPT', reconciliationItemId: items[0]?.id });
    expect((await sweepLater(11)).outcomes).toMatchObject({ fact_kept_with_item: 1 });
    expect(await sweptOf(eventId)).toMatchObject({
      outcome: 'KEPT_WITH_ITEM',
      reconciliation_item_id: items[0]?.id,
      settlement: 'NOT_OPEN',
    });
    expect(await itemsOf(paymentId)).toHaveLength(1);
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
  });

  test('an unknown call is read once past the margin; a settling read needs a person; never sent', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await lostCapture(job);
    const sent = sends();
    // within the margin: not read
    expect((await sweepLater(5)).intents).toBe(0);
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: 'ch_1',
        amount: job.price,
        occurredAt: ANSWER_TIME,
      }),
    );
    expect(await sweepLater(11)).toMatchObject({
      intents: 1,
      providerComposed: true,
      outcomes: { read_resolved: 1 },
    });
    expect(fake.sentInputs('getPaymentStatus')).toEqual([
      expect.objectContaining({ operationId, subject: 'CAPTURE' }),
    ]);
    expect(await attemptsOf(operationId)).toEqual([{ attempt: 1, outcome: 'RESOLVED' }]);
    expect((await inTx((tx) => readPaymentCall(tx, operationId)))?.status).toBe('SUCCEEDED');
    // PC-5a B: a read-settled fact needs a person; nothing is applied
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' }),
    ]);
    expect(sends()).toBe(sent);
    // the read established the fact: a person can now confirm it
    const confirmed = await inTx(async (tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId,
        operationId,
        action: 'CONFIRM',
        reason: 'the provider record shows the capture',
        expectedVersion: (await app.queries.getPaymentAsStaff(paymentId)).version,
      }),
    );
    expect(confirmed.data.result).toBe('APPLIED');
    expect(await stateOf(paymentId)).toBe('CAPTURED');
    // a resolved call is never read again
    expect((await sweepLater(200)).intents).toBe(0);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(1);
  });

  test('a read the provider cannot answer is recorded and spaced; at most the attempt limit (G-COM-004-10)', async () => {
    const job = seedJob(world);
    const { operationId } = await lostCapture(job);
    const failing = () => {
      fake.scripts.getPaymentStatus.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      );
    };
    const spacing = RECONCILE_PROVIDER_FACTS_SETTINGS.readSpacingMs / MINUTE;
    failing();
    expect((await sweepLater(11)).outcomes).toEqual({ read_read_failed: 1 });
    expect((await sweepLater(12)).intents).toBe(0); // within the spacing
    failing();
    expect((await sweepLater(12 + spacing)).outcomes).toEqual({ read_read_failed: 1 });
    failing();
    expect((await sweepLater(13 + 2 * spacing)).outcomes).toEqual({ read_read_failed: 1 });
    expect((await sweepLater(14 + 3 * spacing)).intents).toBe(0); // the limit
    expect((await attemptsOf(operationId)).map((a) => a.attempt)).toEqual([1, 2, 3]);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(
      RECONCILE_PROVIDER_FACTS_SETTINGS.readAttempts,
    );
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
  });

  test('without a provider composed the unknown calls are left alone', async () => {
    const job = seedJob(world);
    const { operationId } = await lostCapture(job);
    const bare = composeFor(db(), world, undefined, { outbox });
    expect(
      await bare.jobs.reconcileProviderFacts({ now: new Date(world.now.getTime() + 11 * MINUTE) }),
    ).toMatchObject({ intents: 0, providerComposed: false });
    expect(await attemptsOf(operationId)).toEqual([]);
  });
});
