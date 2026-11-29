import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import { PROVIDER_OUTCOME_UNKNOWN } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PaymentFactSubject,
  type PaymentWebhookFact,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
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
 * FIX-COM-004 Part 2 (plan P2-D2 to P2-D9; ADR-0019 PC-5a, PC-7, PC-9) on a real PostgreSQL with the
 * scripted provider: a verified payment webhook is read into a provider fact (`readPaymentWebhook`,
 * the route's own call) and recorded by Commerce's recorder in ONE transaction, the receipt's: the
 * provider event and the fact Commerce keeps with it are written there, and the fact is applied,
 * held, kept or handed to a person. Test amounts and test references only.
 */
const WEBHOOK_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.provider-webhook'];
const ANSWER_TIME = new Date('2026-11-27T09:59:58.000Z');
const EVENT_TIME = new Date('2026-11-27T09:59:59.000Z');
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

interface EventRow {
  readonly id: string;
  readonly provider: string;
  readonly provider_event_id: string;
  readonly event_kind: string;
  readonly provider_object_reference: string | null;
  readonly payment_id: string | null;
  readonly occurred_at: Date;
  readonly received_at: Date;
}
interface FactRow {
  readonly disposition: string;
  readonly ask_kind: string;
  readonly ask_operation_id: string | null;
  readonly echoed_operation_id: string | null;
  readonly needs_confirmation: boolean;
  readonly reconciliation_item_id: string | null;
  readonly subject: string;
  readonly outcome: string;
  readonly amount_minor: string | null;
}

describe('FIX-COM-004 Part 2: the provider webhook recorder (ProcessProviderWebhook)', () => {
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
  const ofType = (suffix: string): CommerceOutboxEventInput[] =>
    appended.filter((e) => e.event_type === `fixora.commerce.${suffix}`);
  const eventOf = async (eventId: string): Promise<EventRow | undefined> =>
    (
      await rows<EventRow>('SELECT * FROM commerce.provider_events WHERE provider_event_id = $1', [
        eventId,
      ])
    )[0];
  const factOf = async (eventId: string): Promise<FactRow | undefined> =>
    (
      await rows<FactRow>(
        `SELECT f.*, a.amount_minor::text AS amount_minor FROM commerce.provider_event_facts f
         JOIN commerce.provider_events e ON e.id = f.provider_event_id
         LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = f.provider_event_id
         WHERE e.provider_event_id = $1`,
        [eventId],
      )
    )[0];
  const itemsOf = (paymentId: string) =>
    rows<{ id: string; kind: string; provider_event_id: string | null; status: string }>(
      'SELECT id, kind, provider_event_id, status FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY detected_at, id',
      [paymentId],
    );
  const intentOf = async (operationId: string) =>
    (
      await rows<{ resolution: string | null; reconciliation_item_id: string | null }>(
        'SELECT resolution, reconciliation_item_id FROM commerce.provider_call_intents WHERE operation_id = $1',
        [operationId],
      )
    )[0];
  const stateOf = async (paymentId: string) =>
    (
      await rows<{ state: string }>('SELECT state FROM commerce.payments WHERE id = $1', [
        paymentId,
      ])
    )[0]?.state;

  /** The route's two steps in one transaction: the fact read, then Commerce's record. */
  async function deliver(
    eventId: string,
    data: {
      readonly subject: PaymentFactSubject;
      readonly outcome: 'CONFIRMED' | 'DECLINED';
      readonly providerReference?: string | null;
      readonly amount?: Money | null;
      readonly operationId?: string | null;
    },
    using: CommerceApplication = app,
  ): Promise<{ delivery: PaymentWebhookFact; outcome: unknown }> {
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({ ...data, occurredAt: EVENT_TIME }),
    );
    return inTx(async (tx) => {
      const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
      const outcome = await using.providerWebhooks.record(tx, delivery);
      return { delivery, outcome };
    });
  }

  async function created(job: Job, using: CommerceApplication = app) {
    await inTx((tx) => seedProfile(tx, job.payerUserId, fake.providers.provider));
    return (
      await inTx((tx) =>
        using.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment;
  }

  async function authorizeAsked(job: Job) {
    const payment = await created(job);
    return inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
  }

  async function authorized(
    job: Job,
    using: CommerceApplication = app,
    reference = 'pi_1',
  ): Promise<string> {
    const payment = await created(job, using);
    fake.scripts.authorize.script(answer('SUCCEEDED', reference, job.price.amountMinor));
    const asked = await inTx((tx) =>
      using.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    expect(await using.providerCalls.advance(followUpOf(asked))).toMatchObject({
      kind: 'APPLIED',
    });
    return payment.id;
  }

  async function captureAsked(paymentId: string, using: CommerceApplication = app) {
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    const before = await using.queries.getPaymentAsStaff(paymentId);
    return inTx((tx) =>
      using.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: before.version,
      }),
    );
  }

  /** A capture the provider accepted and will settle later (the pending-then-final flow). */
  async function pendingCapture(job: Job): Promise<{ paymentId: string; operationId: string }> {
    const paymentId = await authorized(job);
    const asked = await captureAsked(paymentId);
    fake.scripts.capture.script(answer('PENDING', 'ch_1', null));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({
      kind: 'WAITING',
      reason: 'PENDING',
    });
    return { paymentId, operationId: followUpOf(asked).operationId };
  }

  test('a webhook ahead of its call is HELD with the echoed operation id: no item, nothing moves', async () => {
    const job = seedJob(world);
    const asked = await authorizeAsked(job);
    const operationId = followUpOf(asked).operationId;
    const before = appended.length;
    const { outcome } = await deliver('evt_held_1', {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: 'pi_1',
      amount: job.price,
      operationId,
    });
    expect(outcome).toMatchObject({ kind: 'RECORDED', disposition: 'HELD' });
    const event = await eventOf('evt_held_1');
    expect(event).toMatchObject({
      provider: fake.providers.provider,
      event_kind: 'AUTHORIZATION_CONFIRMED',
      provider_object_reference: 'pi_1',
      payment_id: null,
      occurred_at: EVENT_TIME,
      received_at: world.now,
    });
    expect(await factOf('evt_held_1')).toMatchObject({
      disposition: 'HELD',
      ask_kind: 'HELD',
      ask_operation_id: null,
      echoed_operation_id: operationId,
      amount_minor: job.price.amountMinor.toString(),
      reconciliation_item_id: null,
    });
    const paymentId = asked.aggregateId;
    expect(await itemsOf(paymentId)).toEqual([]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZATION_PENDING');
    expect(appended.length).toBe(before);
  });

  test('a refund made on the provider dashboard joins no ask: HELD, never applied', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const before = appended.length;
    const { outcome } = await deliver('evt_dash_1', {
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: 're_dashboard_1',
      amount: usd(100n),
    });
    expect(outcome).toMatchObject({ disposition: 'HELD' });
    expect(await factOf('evt_dash_1')).toMatchObject({ echoed_operation_id: null });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await itemsOf(paymentId)).toEqual([]);
    expect(appended.length).toBe(before);
  });

  test('the pending-then-final flow applies without a person, under commerce.provider-webhook', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    const { outcome } = await deliver('evt_cap_1', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'APPLIED', reconciliationItemId: null });
    expect(await stateOf(paymentId)).toBe('CAPTURED');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'APPLIED' });
    const [captured] = ofType('payment_captured');
    expect(captured).toMatchObject({
      actor_type: 'system',
      actor_id: WEBHOOK_ACTOR,
      aggregate_id: paymentId,
    });
    expect((await eventOf('evt_cap_1'))?.payment_id).toBe(paymentId);
    expect(await factOf('evt_cap_1')).toMatchObject({
      disposition: 'APPLIED',
      ask_kind: 'RECORDED',
      ask_operation_id: operationId,
      needs_confirmation: false,
    });
    const audit = (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
      (row) => row.resource_id === paymentId,
    );
    expect(audit.map((row) => row.action)).toEqual(['payment.provider-answer.apply']);
    expect(audit[0]?.after_summary).toMatchObject({ state: 'CAPTURED', operation_id: operationId });

    // the same event again (the receipt would answer it as a duplicate first): nothing changes
    const count = appended.length;
    expect(
      (
        await deliver('evt_cap_1', {
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: 'ch_1',
          amount: job.price,
          operationId,
        })
      ).outcome,
    ).toEqual({ kind: 'DUPLICATE' });
    // another event about the same capture: already applied, nothing published or audited again
    expect(
      (
        await deliver('evt_cap_2', {
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: 'ch_1',
          amount: job.price,
          operationId,
        })
      ).outcome,
    ).toMatchObject({ disposition: 'ALREADY_APPLIED', reconciliationItemId: null });
    expect(appended.length).toBe(count);
    expect(
      (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
        (row) => row.resource_id === paymentId,
      ),
    ).toHaveLength(1);
    expect(await itemsOf(paymentId)).toEqual([]);
  });

  test('a webhook repeating an answer already applied, joined by reference, is ALREADY_APPLIED', async () => {
    const job = seedJob(world);
    // a reference no other suite's call holds: a join by reference needs exactly one record
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const paymentId = await authorized(job, app, reference);
    const before = appended.length;
    const { outcome } = await deliver('evt_auth_dup', {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: job.price,
    });
    expect(outcome).toMatchObject({ disposition: 'ALREADY_APPLIED' });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(appended.length).toBe(before);
    expect(await itemsOf(paymentId)).toEqual([]);
  });

  test('a decline of an answer already applied is a conflict for a person, never applied (PC-9)', async () => {
    const job = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const paymentId = await authorized(job, app, reference);
    const before = appended.length;
    const { outcome } = await deliver('evt_auth_conflict', {
      subject: 'AUTHORIZATION',
      outcome: 'DECLINED',
      providerReference: reference,
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    const event = await eventOf('evt_auth_conflict');
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({
        kind: 'PROVIDER_ANSWER_CONFLICT',
        provider_event_id: event?.id,
        status: 'OPEN',
      }),
    ]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(appended.slice(before).map((e) => e.event_type)).toEqual([
      'fixora.commerce.reconciliation_exception_created',
    ]);
  });

  test('a fact that settles a lost answer waits for a person on the intent item (PC-5a B)', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const asked = await captureAsked(paymentId);
    const operationId = followUpOf(asked).operationId;
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const advanced = await app.providerCalls.advance(followUpOf(asked));
    expect(advanced).toMatchObject({ kind: 'RECONCILIATION', resolved: false });
    const [item] = await itemsOf(paymentId);
    const before = appended.length;
    const { delivery, outcome } = await deliver('evt_lost_1', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(delivery.fact.needsConfirmation).toBe(true);
    expect(outcome).toMatchObject({
      disposition: 'RECONCILIATION',
      reconciliationItemId: item?.id,
    });
    expect(await itemsOf(paymentId)).toHaveLength(1);
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
    expect(appended.length).toBe(before);
    expect(await factOf('evt_lost_1')).toMatchObject({ needs_confirmation: true });
    // the route's after-commit step settles the call record for the person's confirmation
    expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
  });

  test('a declined capture by webhook goes to a person and publishes PAYMENT_CAPTURE_FAILED once', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    const { outcome } = await deliver('evt_decl_1', {
      subject: 'CAPTURE',
      outcome: 'DECLINED',
      providerReference: 'ch_1',
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    const items = await itemsOf(paymentId);
    const event = await eventOf('evt_decl_1');
    expect(items).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_DECLINED', provider_event_id: event?.id }),
    ]);
    expect(ofType('payment_capture_failed')).toHaveLength(1);
    expect(ofType('reconciliation_exception_created')).toEqual([
      expect.objectContaining({ actor_id: WEBHOOK_ACTOR }),
    ]);
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    // a later webhook about the same call: the intent is with a person, the fact is KEPT
    const later = await deliver('evt_decl_2', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(later.outcome).toMatchObject({
      disposition: 'KEPT',
      reconciliationItemId: items[0]?.id,
    });
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
  });

  test('a confirmation without the provider amount is UNKNOWN: an item naming the event, intent open', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    const { outcome } = await deliver('evt_unk_1', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: null,
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    const event = await eventOf('evt_unk_1');
    expect(event?.event_kind).toBe('CAPTURE_UNKNOWN');
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_OUTCOME_UNKNOWN', provider_event_id: event?.id }),
    ]);
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
  });

  test('a dispute is KEPT for a person: nothing moves, no event is published', async () => {
    const job = seedJob(world);
    const paymentId = await authorized(job);
    const before = appended.length;
    const { outcome } = await deliver('evt_disp_1', {
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: 'dp_1',
      amount: usd(100n),
    });
    expect(outcome).toMatchObject({ disposition: 'KEPT', reconciliationItemId: null });
    expect(await factOf('evt_disp_1')).toMatchObject({ ask_kind: 'NONE', disposition: 'KEPT' });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(appended.length).toBe(before);
  });

  test('a receipt rolled back keeps nothing: no event, no fact, no change, no audit row', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    const verified = await verifiedPaymentWebhook(
      'evt_rb_1',
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_1',
        amount: job.price,
        operationId,
        occurredAt: EVENT_TIME,
      }),
    );
    await expect(
      inTx(async (tx) => {
        const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
        await app.providerWebhooks.record(tx, delivery);
        throw new Error('the receipt failed after the record');
      }),
    ).rejects.toThrow('the receipt failed after the record');
    expect(await eventOf('evt_rb_1')).toBeUndefined();
    expect(await rows('SELECT 1 FROM commerce.provider_event_facts')).toHaveLength(
      (await rows('SELECT 1 FROM commerce.provider_events')).length,
    );
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: null });
    expect(
      (await readAuditEvents(db(), { actorId: WEBHOOK_ACTOR })).filter(
        (row) => row.resource_id === paymentId,
      ),
    ).toEqual([]);
  });

  test('a hand-built or mismatched delivery is refused before any write', async () => {
    await expect(
      inTx((tx) => app.providerWebhooks.record(tx, { eventId: 'evt_x', fact: {} } as never)),
    ).rejects.toThrow(TypeError);
    const verified = await verifiedPaymentWebhook(
      'evt_y',
      paymentWebhookData({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        amount: usd(1n),
        occurredAt: EVENT_TIME,
      }),
    );
    await expect(
      inTx(async (tx) => {
        const delivery = await readPaymentWebhook(tx, verified, fake.providers.provider);
        await app.providerWebhooks.record(tx, { ...delivery, eventId: 'evt_other' });
      }),
    ).rejects.toThrow(TypeError);
    expect(await eventOf('evt_y')).toBeUndefined();
    expect(await eventOf('evt_other')).toBeUndefined();
  });

  test('PC-9: an answer disagreeing with an early webhook already applied reaches a person', async () => {
    const job = seedJob(world);
    // a capture that stays in flight until the test releases it
    let release: (value: unknown) => void = () => undefined;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const gateway = {
      ...fake.gateway,
      capture: async () => {
        await gate;
        return {
          status: 'SUCCEEDED',
          providerReference: 'ch_answer',
          amount: job.price,
          occurredAt: ANSWER_TIME,
        };
      },
    };
    const held = composeFor(
      db(),
      world,
      registerPaymentProviders({ gateway: gateway as never, payouts: fake.payouts }),
      { outbox },
    );
    const paymentId = await authorized(job, held);
    const asked = await captureAsked(paymentId, held);
    const operationId = followUpOf(asked).operationId;
    const advancing = held.providerCalls.advance(followUpOf(asked));
    for (let i = 0; i < 100; i += 1) {
      const [call] = await rows<{ state: string }>(
        'SELECT state FROM platform.payment_provider_calls WHERE operation_id = $1',
        [operationId],
      );
      if (call?.state === 'IN_FLIGHT') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { delivery, outcome } = await deliver(
      'evt_early_1',
      {
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_event',
        amount: job.price,
        operationId,
      },
      held,
    );
    expect(delivery.fact.needsConfirmation).toBe(false);
    expect(outcome).toMatchObject({ disposition: 'APPLIED' });
    expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
    release(undefined);
    expect(await advancing).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('CAPTURED');
  });
});
