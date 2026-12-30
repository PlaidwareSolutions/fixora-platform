import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PaymentFactSubject,
  readPaymentCall,
  readPaymentWebhook,
  callPaymentProvider,
  registerPaymentProviders,
  resolvePaymentCall,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  lapseTestPaymentCall,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceOutbox, CommerceOutboxEventInput } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { COMMERCE_WRITE_CONFLICT } from '../../domain/errors/commerce-errors.js';
import { intentRepository } from '../../infrastructure/repositories/intent-repository.js';
import { providerEventRepository } from '../../infrastructure/repositories/records-repositories.js';
import {
  RECONCILE_PROVIDER_FACTS_SETTINGS,
  reconcileProviderFactsSweep,
} from './provider-sweep.js';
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
  type TestApplication as CommerceApplication,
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
      "SELECT attempt, outcome FROM commerce.provider_call_read_attempts WHERE operation_id = $1 AND phase = 'FINISHED' ORDER BY attempt",
      [operationId],
    );
  const claimsOf = async (operationId: string) =>
    (
      await rows<{ attempt: number }>(
        "SELECT attempt FROM commerce.provider_call_read_attempts WHERE operation_id = $1 AND phase = 'STARTED' ORDER BY attempt",
        [operationId],
      )
    ).map((r) => r.attempt);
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
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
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
        reason: 'the work is done',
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

  test('a fact still held waits within the margin, then is handed to a person as an item that names no payment (G-COM-004-9)', async () => {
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
    });
    const itemId = (await sweptOf(eventId))?.reconciliation_item_id;
    expect(
      await rows(
        'SELECT kind, status, payment_id FROM commerce.reconciliation_items WHERE id = $1',
        [itemId],
      ),
    ).toEqual([{ kind: 'UNMATCHED_REFUND', status: 'OPEN', payment_id: null }]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await itemsOf(paymentId)).toEqual([]);
    expect((await sweepLater(30)).outcomes).toEqual({});
  });

  test('ADR-0023: a hold that expired by itself is kept and waits for a person; the payment does not move', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const eventId = `evt_${randomUUID()}`;
    // the hold's own reference and no key of Fixora's: never read as a release Fixora asked for
    await deliver(eventId, {
      subject: 'AUTHORIZATION_RELEASE',
      outcome: 'CONFIRMED',
      providerReference: 'pi_1',
      amount: job.price,
    });
    expect((await sweepLater(5)).outcomes).toEqual({ fact_still_held: 1 });
    expect((await sweepLater(11)).outcomes).toEqual({ fact_awaiting_still_held: 1 });
    expect(await sweptOf(eventId)).toMatchObject({
      restored_ask_kind: 'HELD',
      outcome: 'AWAITING_PERSON',
      awaiting_code: 'STILL_HELD',
    });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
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
        outcome: 'DECLINED',
        providerReference: 'ch_1',
        amount: null,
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

  test('G-COM-002-31: a read the provider refuses is recorded as a failed read and counted apart from silence', async () => {
    const job = seedJob(world);
    const { operationId } = await lostCapture(job);
    fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_REJECTED, 'getPaymentStatus'));
    expect((await sweepLater(11)).outcomes).toEqual({ read_read_refused: 1 });
    expect(await attemptsOf(operationId)).toMatchObject([{ attempt: 1, outcome: 'READ_FAILED' }]);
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

  /** The authorization sent and answered at the provider; Commerce never applied it (a crash). */
  const sendAuthorization = (job: Job, operationId: string) =>
    callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
          paymentMethodReference: 'pm_test_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
  const reference = (prefix: string) => `${prefix}_${randomUUID().slice(0, 8)}`;

  test('review B-1: a held fact contradicting the call answer Commerce never applied is a conflict; nothing moves (PC-9)', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await authorizeAsked(job);
    const ref = reference('pi');
    const eventId = `evt_${randomUUID()}`;
    expect(
      await deliver(eventId, {
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: ref,
        amount: job.price,
      }),
    ).toMatchObject({ disposition: 'HELD' });
    fake.scripts.authorize.script(answer('DECLINED', ref, null));
    await sendAuthorization(job, operationId);
    const sent = sends();
    expect((await sweepLater(1)).outcomes).toMatchObject({ fact_reconciliation: 1 });
    expect(await sweptOf(eventId)).toMatchObject({
      restored_ask_kind: 'RECORDED',
      restored_operation_id: operationId,
      needs_confirmation: false,
      outcome: 'RECONCILIATION',
    });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZATION_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    expect(appended.filter((e) => e.event_type === 'fixora.commerce.payment_authorized')).toEqual(
      [],
    );
    expect(sends()).toBe(sent);
    // G-COM-005-29: only two people end this, after a read, so the alert that shows it cannot be closed
    const item = (await app.queries.getPaymentAsStaff(paymentId)).reconciliation_items[0];
    const closing = await appRejection(
      inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item?.id,
          reason: 'looked at it',
          expectedVersion: item?.version,
        }),
      ),
    );
    expect(closing.details).toEqual({ reason: 'REQUEST_STUCK' });
  });

  test('review B-1: a held fact agreeing with the unapplied answer is applied', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await authorizeAsked(job);
    const ref = reference('pi');
    const eventId = `evt_${randomUUID()}`;
    await deliver(eventId, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: ref,
      amount: job.price,
    });
    fake.scripts.authorize.script(answer('SUCCEEDED', ref, job.price.amountMinor));
    await sendAuthorization(job, operationId);
    expect((await sweepLater(1)).outcomes).toMatchObject({ fact_applied: 1 });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await itemsOf(paymentId)).toEqual([]);
  });

  test('review m-3 (PC-5a B): a held fact that settles a lost answer waits for a person; nothing moves', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await authorizeAsked(job);
    const eventId = `evt_${randomUUID()}`;
    await deliver(eventId, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference('pi'),
      amount: job.price,
      operationId,
    });
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    await sendAuthorization(job, operationId);
    expect((await sweepLater(1)).outcomes).toMatchObject({ fact_reconciliation: 1 });
    expect(await sweptOf(eventId)).toMatchObject({
      restored_ask_kind: 'RECORDED',
      needs_confirmation: true,
      settlement: 'SETTLED',
      outcome: 'RECONCILIATION',
    });
    expect((await inTx((tx) => readPaymentCall(tx, operationId)))?.status).toBe('SUCCEEDED');
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'CONFIRMATION_REQUIRED', status: 'OPEN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZATION_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
  });

  /** A fact Commerce kept before the echo flag existed (`ask_operation_echoed` NULL), with its receipt. */
  async function legacyFact(input: {
    readonly subject: 'CAPTURE' | 'AUTHORIZATION' | 'AUTHORIZATION_RELEASE';
    readonly reference: string;
    readonly operationId: string;
    readonly paymentId: string;
    readonly amount: Money;
  }): Promise<string> {
    const eventId = `evt_${randomUUID()}`;
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const event = await providerEventRepository.recordProviderEvent(tx, {
        provider: fake.providers.provider,
        providerEventId: eventId,
        eventKind: `${input.subject}_CONFIRMED`,
        providerObjectReference: input.reference,
        paymentId: input.paymentId,
        occurredAt: EVENT_TIME,
        receivedAt: world.now,
      });
      await providerEventRepository.recordProviderEventFact(tx, {
        providerEventId: event.id,
        subject: input.subject,
        outcome: 'CONFIRMED',
        amount: input.amount,
        echoedOperationId: null,
        namedRequest: null,
        payeeProviderReferenceId: null,
        ask: { kind: 'RECORDED', operationId: input.operationId, echoed: null },
        dispute: null,
        needsConfirmation: false,
        disposition: 'ALREADY_APPLIED',
        reconciliationItemId: null,
        recordedAt: world.now,
      });
    });
    return eventId;
  }

  test('review M-2 (PC-7 condition 2): a fact joined by reference re-joins by reference only', async () => {
    // two calls hold the same provider reference: a join by reference is ambiguous (HELD), a join
    // by the operation id would pick one; the fact was not joined by an echoed id
    const ref = reference('pi');
    const first = seedJob(world);
    const { asked } = await authorizeAsked(first);
    fake.scripts.authorize.script(answer('SUCCEEDED', ref, first.price.amountMinor));
    await app.providerCalls.advance(followUpOf(asked));
    const recorded = `evt_${randomUUID()}`;
    expect(
      await deliver(recorded, {
        subject: 'AUTHORIZATION',
        outcome: 'CONFIRMED',
        providerReference: ref,
        amount: first.price,
      }),
    ).toMatchObject({ disposition: 'ALREADY_APPLIED' });
    const second = seedJob(world);
    const other = await authorizeAsked(second);
    fake.scripts.authorize.script(answer('SUCCEEDED', ref, second.price.amountMinor));
    await app.providerCalls.advance(followUpOf(other.asked));
    // the same, kept before the flag existed (NULL): an authorization with a reference is not
    // read as echoed
    const legacy = await legacyFact({
      subject: 'AUTHORIZATION',
      reference: ref,
      operationId: followUpOf(asked).operationId,
      paymentId: other.paymentId,
      amount: first.price,
    });
    await sweepLater(11);
    expect(await sweptOf(recorded)).toMatchObject({
      restored_ask_kind: 'HELD',
      outcome: 'SETTLEMENT_CHECKED',
    });
    expect(await sweptOf(legacy)).toMatchObject({ restored_ask_kind: 'HELD' });
  });

  test('review M-2 (PC-7 condition 2): a capture kept before the flag (NULL) re-joins by its operation id', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const asked = await captureAsked(paymentId);
    const operationId = followUpOf(asked).operationId;
    const ref = reference('ch');
    fake.scripts.capture.script(answer('SUCCEEDED', ref, job.price.amountMinor));
    await app.providerCalls.advance(followUpOf(asked));
    const legacy = await legacyFact({
      subject: 'CAPTURE',
      reference: ref,
      operationId,
      paymentId,
      amount: job.price,
    });
    await sweepLater(11);
    expect(await sweptOf(legacy)).toMatchObject({
      restored_ask_kind: 'RECORDED',
      restored_operation_id: operationId,
      outcome: 'SETTLEMENT_CHECKED',
    });
  });

  test('ADR-0023: a release kept without the flag (NULL) re-joins by its operation id, as a capture does', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const hold = reference('pi');
    const operationId = randomUUID();
    fake.scripts.releaseAuthorization.script(answer('SUCCEEDED', hold, job.price.amountMinor));
    await callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'releaseAuthorization',
        input: { operationId, authorizationReference: hold, amount: job.price },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
    const legacy = await legacyFact({
      subject: 'AUTHORIZATION_RELEASE',
      reference: hold,
      operationId,
      paymentId,
      amount: job.price,
    });
    await sweepLater(11);
    expect(await sweptOf(legacy)).toMatchObject({
      restored_ask_kind: 'RECORDED',
      restored_operation_id: operationId,
    });
  });

  test('review m-1 (T1): the sweep refuses to run inside a transaction', async () => {
    await expect(
      inTx(() => app.jobs.reconcileProviderFacts({ now: new Date(world.now.getTime()) })),
    ).rejects.toThrow(/runs outside any transaction/);
  });

  /** The test runtime, with the database or the fact repository wrapped. */
  const wrappedRuntime = (over: {
    readonly database?: Database;
    readonly providerEvents?: typeof providerEventRepository;
  }) => ({ ...runtimeFor(db(), world, fake.providers), ...over });

  test('review m-2: a fact that joins after the settlement step looked at it is left for the next run', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await authorizeAsked(job);
    const eventId = `evt_${randomUUID()}`;
    const ref = reference('pi');
    await deliver(eventId, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: ref,
      amount: job.price,
      operationId,
    });
    // the call completes between the fact's first restore (HELD) and its decision
    let armed = false;
    let fired = false;
    const real = db();
    const database: Database = Object.freeze({
      ...real,
      transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
        if (armed && !fired) {
          fired = true;
          fake.scripts.authorize.script(answer('SUCCEEDED', ref, job.price.amountMinor));
          await sendAuthorization(job, operationId);
        }
        return real.transaction(work);
      },
    });
    const providerEvents = {
      ...providerEventRepository,
      loadSweepFact: (
        tx: Transaction,
        id: string,
        options?: { readonly lock?: boolean },
      ): ReturnType<typeof providerEventRepository.loadSweepFact> => {
        if (options?.lock !== true) armed = true;
        return providerEventRepository.loadSweepFact(tx, id, options);
      },
    };
    const summary = await reconcileProviderFactsSweep(
      wrappedRuntime({ database, providerEvents }),
      { now: new Date(world.now.getTime() + MINUTE) },
    );
    expect(fired).toBe(true);
    expect(summary.outcomes).toMatchObject({ fact_joined_late: 1 });
    expect(await sweptOf(eventId)).toBeUndefined();
    // the next run settles it first, then applies it
    expect((await sweepLater(2)).outcomes).toMatchObject({ fact_applied: 1 });
    expect(await sweptOf(eventId)).toMatchObject({ settlement: 'NOT_OPEN', outcome: 'APPLIED' });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
  });

  test('review m-6: a write conflict is decided once more, then handed to a person', async () => {
    const eventId = `evt_${randomUUID()}`;
    await deliver(eventId, {
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: reference('dp'),
      amount: usd(100n),
    });
    let conflicts = 0;
    const providerEvents = {
      ...providerEventRepository,
      recordFactSweep: (
        tx: Transaction,
        record: Parameters<typeof providerEventRepository.recordFactSweep>[1],
      ): ReturnType<typeof providerEventRepository.recordFactSweep> => {
        if (record.reason !== 'SWEEP_FAILED') {
          conflicts += 1;
          return Promise.reject(new AppError(COMMERCE_WRITE_CONFLICT));
        }
        return providerEventRepository.recordFactSweep(tx, record);
      },
    };
    const summary = await reconcileProviderFactsSweep(wrappedRuntime({ providerEvents }), {
      now: new Date(world.now.getTime() + 11 * MINUTE),
    });
    expect(conflicts).toBe(2);
    expect(summary.outcomes).toEqual({
      fact_conflict_retried: 1,
      fact_failed: 1,
      fact_awaiting_sweep_failed: 1,
    });
    expect(await sweptOf(eventId)).toMatchObject({
      outcome: 'AWAITING_PERSON',
      awaiting_code: 'SWEEP_FAILED',
    });
  });

  test('review m-7: a run that waited on the fact lock sees the sweep the other run committed', async () => {
    const eventId = `evt_${randomUUID()}`;
    await deliver(eventId, {
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: reference('re'),
      amount: usd(100n),
    });
    const now = new Date(world.now.getTime() + 11 * MINUTE);
    // run A writes the sweep record and holds its transaction (and the fact's lock) open
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let written: () => void = () => undefined;
    const wrote = new Promise<void>((resolve) => {
      written = resolve;
    });
    const holding = {
      ...providerEventRepository,
      recordFactSweep: async (
        tx: Transaction,
        record: Parameters<typeof providerEventRepository.recordFactSweep>[1],
      ) => {
        const result = await providerEventRepository.recordFactSweep(tx, record);
        written();
        await gate;
        return result;
      },
    };
    // run B lists the fact before A commits, then waits on the lock
    let locking: () => void = () => undefined;
    const waits = new Promise<void>((resolve) => {
      locking = resolve;
    });
    const waiting = {
      ...providerEventRepository,
      listSweepFacts: async (
        tx: Transaction,
        input: Parameters<typeof providerEventRepository.listSweepFacts>[1],
      ) => {
        const listed = await providerEventRepository.listSweepFacts(tx, input);
        return listed.filter((kept) => kept.event.providerEventId === eventId);
      },
      loadSweepFact: (
        tx: Transaction,
        id: string,
        options?: { readonly lock?: boolean },
      ): ReturnType<typeof providerEventRepository.loadSweepFact> => {
        if (options?.lock === true) locking();
        return providerEventRepository.loadSweepFact(tx, id, options);
      },
    };
    const runA = reconcileProviderFactsSweep(wrappedRuntime({ providerEvents: holding }), { now });
    await wrote;
    const runB = reconcileProviderFactsSweep(wrappedRuntime({ providerEvents: waiting }), { now });
    await waits;
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    const [a, b] = await Promise.all([runA, runB]);
    expect(a.outcomes).toMatchObject({ fact_awaiting_still_held: 1 });
    expect(b.outcomes).toEqual({ fact_already_swept: 1 });
    expect(await sweptOf(eventId)).toMatchObject({ awaiting_code: 'STILL_HELD' });
  });

  test('review M-1: two runs at once read an unknown call once; the claim counts', async () => {
    const job = seedJob(world);
    const { operationId } = await lostCapture(job);
    fake.scripts.getPaymentStatus.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
    );
    await Promise.all([sweepLater(11), sweepLater(11)]);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(1);
    expect(await claimsOf(operationId)).toEqual([1]);
    expect(await attemptsOf(operationId)).toEqual([{ attempt: 1, outcome: 'READ_FAILED' }]);
  });

  test('review m-4: a call settled after a claimed read whose outcome was lost is concluded NOT_OPEN and advanced', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await lostCapture(job);
    const spacing = RECONCILE_PROVIDER_FACTS_SETTINGS.readSpacingMs / MINUTE;
    // a run claimed the read and read the call, then stopped before recording what it found
    expect(
      await inTx((tx) =>
        intentRepository.claimReadAttempt(tx, {
          operationId,
          maxAttempts: 3,
          lastBefore: new Date(world.now.getTime() + 11 * MINUTE),
          attemptedAt: new Date(world.now.getTime() + 11 * MINUTE),
        }),
      ),
    ).toEqual({ attempt: 1 });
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
    expect(
      await resolvePaymentCall(db(), fake.providers, operationId, {
        correlationId: 'test',
        cancellation: NEVER_CANCELLED,
      }),
    ).toMatchObject({ kind: 'RESOLVED' });
    // within the spacing of that claim: not read again
    expect((await sweepLater(12)).intents).toBe(0);
    expect((await sweepLater(12 + spacing)).outcomes).toMatchObject({ read_not_open: 1 });
    expect(await claimsOf(operationId)).toEqual([1, 2]);
    expect(await attemptsOf(operationId)).toEqual([{ attempt: 2, outcome: 'NOT_OPEN' }]);
    // only the one read before the lost outcome reached the provider for this call
    expect(
      fake
        .sentInputs('getPaymentStatus')
        .filter((input) => (input as { operationId?: string }).operationId === operationId),
    ).toHaveLength(1);
    // the record-only advance: a read-settled fact needs a person, the item stays open
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' }),
    ]);
    // concluded: never examined again
    await sweepLater(20 + 3 * spacing);
    expect(await claimsOf(operationId)).toEqual([1, 2]);
  });

  /** A confirmation webhook naming the authorization's operation id. */
  const confirmation = (eventId: string, job: Job, operationId: string) =>
    deliver(eventId, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference('pi'),
      amount: job.price,
      operationId,
    });
  /** The end state both orders reach: a person, nothing applied, the conflict an item of its own. */
  async function expectConflictBesideNotApplied(
    paymentId: string,
    operationId: string,
    state: 'AUTH_FAILED' | 'AUTHORIZATION_PENDING',
  ) {
    expect(await stateOf(paymentId)).toBe(state);
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    expect((await itemsOf(paymentId)).map((item) => `${item.kind}:${item.status}`).sort()).toEqual([
      'PROVIDER_ANSWER_CONFLICT:OPEN',
      'PROVIDER_NOT_APPLIED:OPEN',
    ]);
    expect(appended.filter((e) => e.event_type === 'fixora.commerce.payment_authorized')).toEqual(
      [],
    );
  }

  test('re-review MINOR-1, MINOR-2: a confirmation against a call answered not applied is a conflict of its own, in either order', async () => {
    // the answer first (PROVIDER_UNAVAILABLE: the payment ends, G-COM-002-2), then the webhook
    const first = seedJob(world);
    const a = await authorizeAsked(first);
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
    expect(await app.providerCalls.advance(followUpOf(a.asked))).toMatchObject({
      kind: 'RECONCILIATION',
      reconciliationKind: 'PROVIDER_NOT_APPLIED',
    });
    expect(await intentOf(a.operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    expect(await confirmation(`evt_${randomUUID()}`, first, a.operationId)).toMatchObject({
      disposition: 'RECONCILIATION',
    });
    await expectConflictBesideNotApplied(a.paymentId, a.operationId, 'AUTH_FAILED');

    // the webhook first (held: no call record yet), then the answer, then the sweep
    const second = seedJob(world);
    const b = await authorizeAsked(second);
    expect(await confirmation(`evt_${randomUUID()}`, second, b.operationId)).toMatchObject({
      disposition: 'HELD',
    });
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
    await app.providerCalls.advance(followUpOf(b.asked));
    expect((await sweepLater(1)).outcomes).toMatchObject({ fact_reconciliation: 1 });
    // a report was there already, so the payment was not ended: a person looks first
    await expectConflictBesideNotApplied(b.paymentId, b.operationId, 'AUTHORIZATION_PENDING');
  });

  test('re-review NOTE 1: a call answered by itself between the claim and the read is concluded NOT_OPEN and applied by the advance', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await authorizeAsked(job);
    // the call is in flight (the provider has not answered) and its caller stalls past the lease
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    fake.scripts.authorize.script(answer('SUCCEEDED', reference('pi'), job.price.amountMinor));
    const slow = registerPaymentProviders({
      gateway: {
        ...fake.gateway,
        provider: fake.gateway.provider,
        authorize: async (input, context) => {
          reached();
          await gate;
          return fake.gateway.authorize(input, context);
        },
      },
      payouts: fake.payouts,
    });
    const sending = callPaymentProvider(
      db(),
      slow,
      {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
          paymentMethodReference: 'pm_test_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
    try {
      await inFlight;
      await inTx((tx) => lapseTestPaymentCall(tx, operationId));
      // Part 1 hands the lapsed call to a person: an unknown item, the intent open
      await app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + 11 * MINUTE) });
      const handed = await intentOf(operationId);
      expect(handed?.resolution).toBeNull();
      expect(handed?.reconciliation_item_id).not.toBeNull();
      // the provider sweep claims the read; before it reads, the call's own answer arrives
      let armed = false;
      let fired = false;
      const real = db();
      const database: Database = Object.freeze({
        ...real,
        transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
          if (armed && !fired) {
            fired = true;
            release();
            await sending;
          }
          return real.transaction(work);
        },
      });
      const base = runtimeFor(db(), world, fake.providers);
      const intents = {
        ...base.intents,
        claimReadAttempt: async (
          tx: Transaction,
          input: Parameters<typeof base.intents.claimReadAttempt>[1],
        ) => {
          const claimed = await base.intents.claimReadAttempt(tx, input);
          if (input.operationId === operationId && claimed !== undefined) armed = true;
          return claimed;
        },
      };
      const summary = await reconcileProviderFactsSweep(
        { ...base, database, intents },
        { now: new Date(world.now.getTime() + 11 * MINUTE) },
      );
      expect(fired).toBe(true);
      expect(summary.outcomes).toMatchObject({ read_not_open: 1 });
    } finally {
      release();
      await sending;
    }
    expect(await attemptsOf(operationId)).toEqual([{ attempt: 1, outcome: 'NOT_OPEN' }]);
    // no read reached the provider: the call was no longer open
    expect(
      fake
        .sentInputs('getPaymentStatus')
        .filter((input) => (input as { operationId?: string }).operationId === operationId),
    ).toEqual([]);
    // the call's own answer needs no person: the record-only advance applies it
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'APPLIED' });
  });
});
