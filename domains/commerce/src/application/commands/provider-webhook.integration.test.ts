import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  providerFailure,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import {
  type PaymentFactSubject,
  type PaymentWebhookFact,
  callPaymentProvider,
  readPaymentCall,
  readPaymentCallStanding,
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
  keptCallAnswers,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceOutbox, CommerceOutboxEventInput } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { intentRepository } from '../../infrastructure/repositories/intent-repository.js';
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { answerOnResolvedIntent } from './advance.js';
import { reconcilePaymentCommand } from './reconcile.js';
import {
  type Job,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  approveChange,
  composeFor,
  followUpOf,
  runtimeFor,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  asCarriedOver,
  failingDatabase,
  failingReads,
  pausedAfterAnswer,
  sweepLater,
  type TestApplication as CommerceApplication,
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
const scriptedRejection = () =>
  providerFailure(PROVIDER_REJECTED, { provider: 'scripted', operation: 'capture' });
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
  readonly ask_operation_echoed: boolean | null;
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
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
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
        reason: 'the work is done',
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

  test('FIX-COM-004 box 11: a hold cancelled on the dashboard is one item on its payment; the payment stays as it is', async () => {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 8)}`;
    const paymentId = await authorized(job, app, hold);
    const sent = appended.length;
    // what the Stripe verifier makes of the cancellation: the hold's reference and no amount
    const { delivery, outcome } = await deliver(`evt_${randomUUID()}`, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: hold,
      amount: null,
    });
    expect(delivery.fact.outcome).toBe('UNKNOWN');
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(appended.slice(sent).map((e) => e.event_type)).toEqual([
      'fixora.commerce.reconciliation_exception_created',
    ]);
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
    // FIX-OPSW-008: the answer to the call itself stays; the state and the resolution show the end
    const view = await app.queries.getPaymentAsStaff(paymentId);
    expect(view.intents.find((i) => i.operation_id === operationId)?.provider_answer).toEqual({
      status: 'PENDING',
      amount: null,
      needs_confirmation: false,
    });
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
    // FIX-COM-005 (plan R-12): a charge reported for the declined call is not kept silently with the
    // item that says it was declined: it gets an item of its own, and nothing moves
    const later = await deliver('evt_decl_2', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(later.outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    expect((await itemsOf(paymentId)).map((i) => i.kind).sort()).toEqual([
      'PROVIDER_ANSWER_CONFLICT',
      'PROVIDER_DECLINED',
    ]);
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

  /**
   * A capture held in flight until the test releases it with `answer`, and its early webhook
   * (naming the operation id, `ch_event`, the asked amount) applied in the receipt's transaction.
   */
  async function earlyWebhookApplied(
    job: Job,
    answerOf: () => Record<string, unknown>,
    advanceOptions: { readonly resolverUserId?: string } = {},
    database = db(),
  ): Promise<{
    readonly operationId: string;
    readonly held: CommerceApplication;
    readonly paymentId: string;
    readonly delivery: PaymentWebhookFact;
    readonly release: () => Promise<unknown>;
  }> {
    let open: (value: unknown) => void = () => undefined;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    const gateway = {
      ...fake.gateway,
      capture: async () => {
        await gate;
        return answerOf();
      },
    };
    const held = composeFor(
      database,
      world,
      registerPaymentProviders({ gateway: gateway as never, payouts: fake.payouts }),
      { outbox },
    );
    const paymentId = await authorized(job, held);
    const asked = await captureAsked(paymentId, held);
    const operationId = followUpOf(asked).operationId;
    const advancing = held.providerCalls.advance(followUpOf(asked), advanceOptions);
    // the call is claimed (in flight) once its record exists; readPaymentCall reads it as UNKNOWN
    for (let i = 0; i < 100; i += 1) {
      if ((await inTx((tx) => readPaymentCall(tx, operationId))) !== undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { delivery, outcome } = await deliver(
      `evt_early_${randomUUID().slice(0, 8)}`,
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
    expect(await stateOf(paymentId)).toBe('CAPTURED');
    return {
      operationId,
      held,
      paymentId,
      delivery,
      release: () => {
        open(undefined);
        return advancing;
      },
    };
  }

  const answerWith =
    (job: Job, status: 'SUCCEEDED' | 'DECLINED', reference: string | null) => () => ({
      status,
      providerReference: reference,
      amount: status === 'SUCCEEDED' ? job.price : null,
      occurredAt: ANSWER_TIME,
    });

  test('PC-9: an answer disagreeing with an early webhook already applied reaches a person', async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, answerWith(job, 'SUCCEEDED', 'ch_answer'));
    // the settlement lands before the answer: the payments package reports the conflict
    expect(await settleCallFromWebhook(db(), early.delivery)).toBe('SETTLED');
    expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(early.paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(await stateOf(early.paymentId)).toBe('CAPTURED');
  });

  test('review MAJOR-1: the answer arrives before the after-commit settlement and disagrees: one item', async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, answerWith(job, 'SUCCEEDED', 'ch_answer'));
    // the answer completes first: the call record was never settled, so no conflict is reported
    expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(early.paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    // the settlement then finds the record answered and changes nothing
    expect(await settleCallFromWebhook(db(), early.delivery)).toBe('NOT_OPEN');
    expect(await itemsOf(early.paymentId)).toHaveLength(1);
    expect(await stateOf(early.paymentId)).toBe('CAPTURED');
  });

  test('review MAJOR-1: the settlement is lost and the answer declines: one item, nothing moves', async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, answerWith(job, 'DECLINED', null));
    const before = appended.length;
    expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(early.paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(appended.slice(before).map((e) => e.event_type)).toEqual([
      'fixora.commerce.reconciliation_exception_created',
    ]);
    expect(await stateOf(early.paymentId)).toBe('CAPTURED');
  });

  describe('G-COM-002-13: a contradiction nobody was told about', () => {
    const conflict = expect.objectContaining({
      kind: 'PROVIDER_ANSWER_CONFLICT',
      status: 'OPEN',
    }) as unknown;
    const sweepAnswers = (using = app, marginMs?: number) =>
      using.jobs.reconcilePayments({
        now: sweepLater(),
        ...(marginMs === undefined ? {} : { marginMs }),
      });
    const compared = (operationId: string) => inTx((tx) => keptCallAnswers(tx, operationId));
    const close = (paymentId: string, itemId: string) =>
      inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: itemId,
          reason: 'checked at the provider',
          expectedVersion: 1,
        }),
      );

    for (const how of ['STOP', 'ITEM'] as const) {
      for (const settled of [false, true]) {
        const what =
          how === 'STOP'
            ? 'the process stops after the answer is saved'
            : 'the database fails on the item';
        test(`a charge reported made, then declined, and ${what} (settled first: ${String(settled)}): the sweep tells a person once`, async () => {
          const failing = failingDatabase(db(), how);
          const job = seedJob(world);
          const early = await earlyWebhookApplied(
            job,
            answerWith(job, 'DECLINED', null),
            {},
            failing.database,
          );
          if (settled) expect(await settleCallFromWebhook(db(), early.delivery)).toBe('SETTLED');
          failing.arm();
          await expect(early.release()).rejects.toThrow();
          expect(await itemsOf(early.paymentId)).toEqual([]);
          expect(await compared(early.operationId)).toEqual([false]);

          await Promise.all([
            sweepAnswers(),
            sweepAnswers(composeFor(db(), world, fake.providers, { outbox })),
          ]);
          const items = await itemsOf(early.paymentId);
          expect(items).toEqual([conflict]);
          expect(await compared(early.operationId)).toEqual([true]);
          expect(await stateOf(early.paymentId)).toBe('CAPTURED');

          await close(early.paymentId, items[0]?.id ?? '');
          await sweepAnswers();
          expect(await itemsOf(early.paymentId)).toEqual([
            expect.objectContaining({ id: items[0]?.id, status: 'RESOLVED' }),
          ]);
        });
      }
    }

    test('an answer that cannot be compared for an hour goes to a person once; before that it is only counted', async () => {
      const failing = failingDatabase(db(), 'STOP');
      const job = seedJob(world);
      const early = await earlyWebhookApplied(
        job,
        answerWith(job, 'SUCCEEDED', 'ch_event'),
        {},
        failing.database,
      );
      failing.arm();
      await expect(early.release()).rejects.toThrow();
      const broken = composeFor(
        failingReads(db(), 'FROM commerce.payment_captures WHERE payment_id'),
        world,
        fake.providers,
        { outbox },
      );
      const run = (minutes: number) =>
        broken.jobs.reconcilePayments({ now: new Date(Date.now() + minutes * 60_000) });
      expect((await run(50)).outcomes).toMatchObject({ answer_failed: 1 });
      expect(await itemsOf(early.paymentId)).toEqual([]);
      await Promise.all([run(61), run(61)]);
      const items = await itemsOf(early.paymentId);
      expect(items).toEqual([conflict]);
      expect(await compared(early.operationId)).toEqual([true]);
      await close(early.paymentId, items[0]?.id ?? '');
      expect((await run(61)).outcomes.answer_failed).toBeUndefined();
      expect((await itemsOf(early.paymentId)).map((item) => item.status)).toEqual(['RESOLVED']);
      expect(await stateOf(early.paymentId)).toBe('CAPTURED');
    });

    test('an answer that cannot be compared for an hour, whose request is still open, goes to a person once, from the sweep of open requests', async () => {
      const failing = failingDatabase(db(), 'STOP');
      const held = composeFor(failing.database, world, fake.providers, { outbox });
      const job = seedJob(world);
      const paymentId = await authorized(job, held);
      const asked = followUpOf(await captureAsked(paymentId, held));
      fake.scripts.capture.script(answer('SUCCEEDED', 'ch_open', job.price.amountMinor));
      failing.arm();
      await expect(held.providerCalls.advance(asked)).rejects.toThrow();
      const broken = composeFor(
        failingReads(db(), 'payment_provider_calls WHERE operation_id'),
        world,
        fake.providers,
        { outbox },
      );
      const now = new Date(Date.now() + 61 * 60_000);
      expect((await broken.jobs.reconcilePayments({ now })).outcomes).toMatchObject({
        answer_failed: 1,
      });
      expect((await itemsOf(paymentId)).map((item) => item.kind)).toEqual(['SWEEP_ADVANCE_FAILED']);
      expect(await compared(asked.operationId)).toEqual([false]);
    });

    test('the answer and two sweeps at the same moment: one item, one mark, every time', async () => {
      const replica = composeFor(db(), world, fake.providers, { outbox });
      for (let round = 0; round < 8; round += 1) {
        const job = seedJob(world);
        const early = await earlyWebhookApplied(job, answerWith(job, 'DECLINED', null));
        if (round % 2 === 1) await settleCallFromWebhook(db(), early.delivery);
        await Promise.all([early.release(), sweepAnswers(app, 0), sweepAnswers(replica, 0)]);
        await sweepAnswers(app, 0);
        expect(await itemsOf(early.paymentId)).toEqual([conflict]);
        expect(await compared(early.operationId)).toEqual([true]);
      }
    });

    test('the sweep tells a person and they close it before the answer\u2019s own step runs: nothing opens again', async () => {
      const job = seedJob(world);
      const told: { step?: () => Promise<void> } = {};
      const early = await earlyWebhookApplied(
        job,
        answerWith(job, 'DECLINED', null),
        {},
        // the hold's own answer pauses first, and there is nothing to tell about it
        pausedAfterAnswer(db(), () => told.step?.() ?? Promise.resolve()),
      );
      let closed = 0;
      told.step = async () => {
        await sweepAnswers();
        const [item] = await itemsOf(early.paymentId);
        await close(early.paymentId, item?.id ?? '');
        closed += 1;
      };
      await early.release();
      expect(closed).toBe(1);
      await sweepAnswers();
      expect((await itemsOf(early.paymentId)).map((item) => item.status)).toEqual(['RESOLVED']);
    });

    test('the answer\u2019s own step told a person, who closed it: the sweep opens nothing again', async () => {
      const job = seedJob(world);
      const early = await earlyWebhookApplied(job, answerWith(job, 'DECLINED', null));
      await early.release();
      const [item] = await itemsOf(early.paymentId);
      await close(early.paymentId, item?.id ?? '');
      await sweepAnswers();
      expect((await itemsOf(early.paymentId)).map((row) => row.status)).toEqual(['RESOLVED']);
    });

    test('every answer of an ordinary payment is marked by the step that applied it, and a sweep adds nothing', async () => {
      const job = seedJob(world);
      const early = await earlyWebhookApplied(job, answerWith(job, 'SUCCEEDED', 'ch_event'));
      await early.release();
      const asked = await rows<{ operation_id: string }>(
        'SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1',
        [early.paymentId],
      );
      expect(asked).toHaveLength(2);
      for (const { operation_id: id } of asked) expect(await compared(id)).toEqual([true]);
      const before = appended.length;
      await sweepAnswers();
      expect(await itemsOf(early.paymentId)).toEqual([]);
      expect(appended.length).toBe(before);
    });

    test('answers from before the mark: an applied hold and a closed conflict tell nobody again; one never told opens one item', async () => {
      const job = seedJob(world);
      const closed = await earlyWebhookApplied(job, answerWith(job, 'DECLINED', null));
      await closed.release();
      const told = await itemsOf(closed.paymentId);
      await close(closed.paymentId, told[0]?.id ?? '');
      const holdOf = async (paymentId: string) =>
        (
          await rows<{ operation_id: string }>(
            "SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1 AND provider_operation = 'authorize'",
            [paymentId],
          )
        )[0]?.operation_id ?? '';
      const failing = failingDatabase(db(), 'STOP');
      const other = seedJob(world);
      const untold = await earlyWebhookApplied(
        other,
        answerWith(other, 'DECLINED', null),
        {},
        failing.database,
      );
      failing.arm();
      await expect(untold.release()).rejects.toThrow();
      const holds = [await holdOf(closed.paymentId), await holdOf(untold.paymentId)];
      await inTx(async (tx) => {
        await asCarriedOver(tx, holds[0] ?? '', 'BEFORE_CLOSING');
        // clocks that disagree: judged again, against a payment that has moved on, and it agrees
        await asCarriedOver(tx, holds[1] ?? '', 'AFTER_CLOSING');
        await asCarriedOver(tx, closed.operationId, 'AFTER_CLOSING');
        await asCarriedOver(tx, untold.operationId, 'AFTER_CLOSING');
      });
      await sweepAnswers();
      await sweepAnswers();
      expect((await itemsOf(closed.paymentId)).map((item) => item.status)).toEqual(['RESOLVED']);
      expect(await itemsOf(untold.paymentId)).toEqual([conflict]);
      for (const id of [...holds, closed.operationId, untold.operationId]) {
        expect(await compared(id)).toEqual([true]);
      }
    });
  });

  test('review MAJOR-1: the answer agrees with the early webhook: nothing more', async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, answerWith(job, 'SUCCEEDED', 'ch_event'));
    const before = appended.length;
    expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(early.paymentId)).toEqual([]);
    expect(appended.length).toBe(before);
  });

  test("G-COM-002-14: the call record drops the report's id once its own answer agrees; Commerce keeps the id and the time", async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, answerWith(job, 'SUCCEEDED', 'ch_event'));
    const kept = () =>
      rows(
        `SELECT e.provider_event_id, e.occurred_at, e.provider_object_reference, f.ask_operation_id, f.outcome, f.disposition
           FROM commerce.provider_events e
           JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
          WHERE e.provider_event_id = $1`,
        [early.delivery.eventId],
      );
    const standing = () => inTx((tx) => readPaymentCallStanding(tx, early.operationId));
    expect(await settleCallFromWebhook(db(), early.delivery)).toBe('SETTLED');
    expect((await standing())?.ownAnswer).toBeNull();
    const before = await kept();
    expect(before).toEqual([
      {
        provider_event_id: early.delivery.eventId,
        occurred_at: early.delivery.fact.occurredAt,
        provider_object_reference: 'ch_event',
        ask_operation_id: early.operationId,
        outcome: 'CONFIRMED',
        disposition: 'APPLIED',
      },
    ]);
    await early.release();
    expect((await standing())?.ownAnswer).toBe('SUCCEEDED');
    expect(await kept()).toEqual(before);
    expect(await itemsOf(early.paymentId)).toEqual([]);
  });

  /** A raise the provider declined: the intent is APPLIED with nothing written (FIX-COM-003 D-7). */
  async function declinedRaise(job: Job) {
    const paymentId = await authorized(job);
    approveChange(world, job, usd(15_000n));
    const before = await app.queries.getPaymentAsStaff(paymentId);
    fake.scripts.adjustAuthorization.script(answer('DECLINED', null, null));
    const asked = await inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: before.version,
      }),
    );
    const operationId = followUpOf(asked).operationId;
    await app.providerCalls.advance(followUpOf(asked));
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'APPLIED' });
    return { paymentId, operationId };
  }
  const authorizationsOf = (paymentId: string) =>
    rows('SELECT id FROM commerce.payment_authorizations WHERE payment_id = $1', [paymentId]);
  const versionOf = async (paymentId: string) =>
    (
      await rows<{ version: number }>('SELECT version FROM commerce.payments WHERE id = $1', [
        paymentId,
      ])
    )[0]?.version;

  test('review MAJOR-2: a raise declined by its answer, then confirmed by a webhook: one item, the hold unchanged', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await declinedRaise(job);
    const holds = (await authorizationsOf(paymentId)).length;
    const version = await versionOf(paymentId);
    const before = appended.length;
    const { outcome } = await deliver('evt_raise_late', {
      subject: 'AUTHORIZATION_ADJUSTMENT',
      outcome: 'CONFIRMED',
      providerReference: 'pi_1',
      amount: usd(15_000n),
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(await authorizationsOf(paymentId)).toHaveLength(holds);
    expect(await versionOf(paymentId)).toBe(version);
    expect(appended.slice(before).map((e) => e.event_type)).toEqual([
      'fixora.commerce.reconciliation_exception_created',
    ]);
  });

  test('review MINOR-2: the same decline twice (answer, then webhook) is already applied, no item', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await declinedRaise(job);
    const { outcome } = await deliver('evt_raise_declined', {
      subject: 'AUTHORIZATION_ADJUSTMENT',
      outcome: 'DECLINED',
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'ALREADY_APPLIED' });
    // a first hold declined by its answer, then by a webhook of its own
    const other = seedJob(world);
    const payment = await created(other);
    fake.scripts.authorize.script(answer('DECLINED', null, null));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(other.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(asked));
    expect(await stateOf(payment.id)).toBe('AUTH_FAILED');
    const again = await deliver('evt_auth_declined', {
      subject: 'AUTHORIZATION',
      outcome: 'DECLINED',
      operationId: followUpOf(asked).operationId,
    });
    expect(again.outcome).toMatchObject({ disposition: 'ALREADY_APPLIED' });
    expect(await itemsOf(paymentId)).toEqual([]);
    expect(await itemsOf(payment.id)).toEqual([]);
  });

  test('G-COM-002-2: a hold reported after its payment failed can never be charged; only the hold of the next payment is', async () => {
    const job = seedJob(world);
    const failed = await created(job);
    fake.scripts.authorize.script(answer('DECLINED', null, null));
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: failed.id,
        expectedVersion: failed.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(asked));
    expect(await stateOf(failed.id)).toBe('AUTH_FAILED');

    // the homeowner enters a card again; then the provider reports the first hold after all
    const { data } = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_second', job.price.amountMinor));
    const second = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: data.payment.id,
        expectedVersion: data.payment.version,
        paymentMethodReference: 'pm_test_2',
      }),
    );
    await app.providerCalls.advance(followUpOf(second));
    await deliver('evt_first_hold_late', {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: 'pi_first',
      amount: job.price,
      operationId: followUpOf(asked).operationId,
    });
    // the first hold is not recorded, a person is told, and staff cannot charge it
    expect(await stateOf(failed.id)).toBe('AUTH_FAILED');
    expect(
      await rows('SELECT 1 FROM commerce.payment_authorizations WHERE payment_id = $1', [
        failed.id,
      ]),
    ).toEqual([]);
    expect((await itemsOf(failed.id)).map((item) => item.kind)).toEqual([
      'PROVIDER_ANSWER_CONFLICT',
    ]);
    expect((await appRejection(captureAsked(failed.id))).code).toBe(
      'COMMERCE_INVALID_STATE_TRANSITION',
    );
    // the second is charged once
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_second', job.price.amountMinor));
    const captured = await captureAsked(data.payment.id);
    await app.providerCalls.advance(followUpOf(captured));
    expect(await stateOf(data.payment.id)).toBe('CAPTURED');
    expect((await appRejection(captureAsked(data.payment.id))).code).toBe(
      'COMMERCE_INVALID_STATE_TRANSITION',
    );
    expect(fake.scripts.capture.callCount).toBe(1);
    expect(fake.sentOperationIds('capture')).toEqual([followUpOf(captured).operationId]);
    // and that one charge names the second hold
    expect(fake.sentInputs('capture')).toEqual([
      expect.objectContaining({ authorizationReference: 'pi_second' }),
    ]);
  });

  test('review MINOR-3: a webhook that settles an intent with an open unknown item names that item', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    // the sweep hands the still-pending call to a person (record-only, past the margin)
    await app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + 60 * 60 * 1000) });
    const [unknown] = await itemsOf(paymentId);
    expect(unknown).toMatchObject({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' });
    const { outcome } = await deliver('evt_settles_item', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'APPLIED', reconciliationItemId: unknown?.id });
    expect(await factOf('evt_settles_item')).toMatchObject({
      disposition: 'APPLIED',
      reconciliation_item_id: unknown?.id,
    });
    // the item stays OPEN for a person to close (G-COM-004-8): nothing resolves it automatically
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ id: unknown?.id, status: 'OPEN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('CAPTURED');
  });

  test('review MINOR-1: a webhook amount of zero is an unknown fact for a person; the receipt commits', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    const { outcome } = await deliver('evt_zero_amount', {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: usd(0n),
      operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await factOf('evt_zero_amount')).toMatchObject({
      outcome: 'UNKNOWN',
      amount_minor: null,
    });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_OUTCOME_UNKNOWN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
  });

  test('re-review MINOR-2: a raise declined, another intent raising the same scope and price, then a late decline webhook of the first: no item', async () => {
    const job = seedJob(world);
    const first = await declinedRaise(job);
    // intent B asks for the same approved price again: a new hold, because the raise was declined (ADR-0023 RH-11)
    const before = await app.queries.getPaymentAsStaff(first.paymentId);
    fake.scripts.replaceAuthorization.script(answer('SUCCEEDED', 'pi_2', 15_000n));
    const second = await inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId: first.paymentId,
        expectedVersion: before.version,
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(second))).toMatchObject({ kind: 'APPLIED' });
    const { outcome } = await deliver('evt_raise_a_late', {
      subject: 'AUTHORIZATION_ADJUSTMENT',
      outcome: 'DECLINED',
      operationId: first.operationId,
    });
    expect(outcome).toMatchObject({ disposition: 'ALREADY_APPLIED' });
    expect(await itemsOf(first.paymentId)).toEqual([]);
  });

  test('re-review MINOR-A: a rejection answering a call a webhook already applied is one conflict item', async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, () => {
      throw scriptedRejection();
    });
    expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(early.paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(await stateOf(early.paymentId)).toBe('CAPTURED');
  });

  test('re-review MINOR-A: a pending answer on a call a webhook already applied says nothing against it', async () => {
    const job = seedJob(world);
    const early = await earlyWebhookApplied(job, () => ({
      status: 'PENDING',
      providerReference: 'ch_event',
      amount: null,
      occurredAt: ANSWER_TIME,
    }));
    expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
    expect(await itemsOf(early.paymentId)).toEqual([]);
  });

  for (const first of ['the after-commit step', 'a staff READ'] as const) {
    test(`re-review MINOR-B: two advances compare after the webhook applied, ${first} first: one item`, async () => {
      const job = seedJob(world);
      const early = await earlyWebhookApplied(
        job,
        answerWith(job, 'SUCCEEDED', 'ch_answer'),
        first === 'a staff READ' ? { resolverUserId: STAFF } : {},
      );
      expect(await early.release()).toMatchObject({ kind: 'RESOLVED', resolution: 'APPLIED' });
      // the other advance, prepared while the intent was open, reaches its own comparison now
      const runtime = runtimeFor(db(), world, fake.providers);
      await inTx(async (tx) => {
        const intent = await intentRepository.lockIntent(tx, early.operationId);
        const result = await readPaymentCall(tx, early.operationId);
        if (intent === undefined || result === undefined) throw new Error('setup');
        await answerOnResolvedIntent(
          runtime,
          tx,
          intent,
          { kind: 'RESULT', result, replayed: true, conflict: false },
          {
            actor:
              first === 'a staff READ'
                ? { type: 'system', id: COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'] }
                : { type: 'user', id: STAFF },
          },
        );
      });
      expect(await itemsOf(early.paymentId)).toEqual([
        expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
      ]);
    });
  }
  // FIX-COM-002 Part 2 (plan P2-D2, P2-D3; G-COM-004-8) -------------------------------------------

  /** A capture whose answer was lost, settled by its webhook and waiting for a person (PC-5a B). */
  async function lostAnswerSettledByWebhook(job: Job) {
    const paymentId = await authorized(job);
    const asked = await captureAsked(paymentId);
    const operationId = followUpOf(asked).operationId;
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    await app.providerCalls.advance(followUpOf(asked));
    const eventId = `evt_lost_${randomUUID().slice(0, 8)}`;
    const { delivery } = await deliver(eventId, {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
    const [item] = await itemsOf(paymentId);
    if (item === undefined) throw new Error('setup: no item');
    return { paymentId, operationId, eventId, item };
  }

  const confirm = async (actor: string, paymentId: string, operationId: string) => {
    const payment = await app.queries.getPaymentAsStaff(paymentId);
    return inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId,
        operationId,
        action: 'CONFIRM',
        reason: 'the provider dashboard shows the charge',
        expectedVersion: payment.version,
      }),
    );
  };

  const resolve = (actor: string, paymentId: string, itemId: string, expectedVersion = 1) =>
    inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(actor),
        paymentId,
        reconciliationItemId: itemId,
        reason: 'checked on the provider side; nothing more to do',
        expectedVersion,
      }),
    );

  test('Part 2: a staff CONFIRM applies a webhook-settled lost answer with the recorded event as its source', async () => {
    const job = seedJob(world);
    const { paymentId, operationId, eventId, item } = await lostAnswerSettledByWebhook(job);
    const result = await confirm(STAFF, paymentId, operationId);
    expect(result).toMatchObject({ outcome: 'changed', data: { result: 'APPLIED' } });
    expect(await stateOf(paymentId)).toBe('CAPTURED');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'APPLIED' });
    // the person who confirmed closes the item it settles
    const [closed] = await rows<{ status: string; resolved_by_user_id: string | null }>(
      'SELECT status, resolved_by_user_id FROM commerce.reconciliation_items WHERE id = $1',
      [item.id],
    );
    expect(closed).toEqual({ status: 'RESOLVED', resolved_by_user_id: STAFF });
    const event = await eventOf(eventId);
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === paymentId && row.action === 'payment.reconcile.confirm',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after_summary).toMatchObject({
      confirmed_by_user_id: STAFF,
      provider_event_id: event?.id,
      result: 'APPLIED',
    });
    expect(ofType('payment_captured')).toHaveLength(1);
  });

  test('Part 2: the payer and a member of the payee company may not confirm a webhook-settled fact', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await lostAnswerSettledByWebhook(job);
    expect((await appRejection(confirm(job.payerUserId, paymentId, operationId))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    world.memberships.set(OTHER_STAFF, [job.payeeOrganizationId]);
    expect((await appRejection(confirm(OTHER_STAFF, paymentId, operationId))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
  });

  test('Part 2: a webhook fact with no Commerce record of its event is never confirmed', async () => {
    const job = seedJob(world);
    const { paymentId, operationId, eventId } = await lostAnswerSettledByWebhook(job);
    // a runtime whose record of provider events has no row for it (a defect or a lost write)
    const runtime = runtimeFor(db(), world, fake.providers);
    const recorded = await eventOf(eventId);
    if (recorded === undefined) throw new Error('setup: no event');
    const payment = await app.queries.getPaymentAsStaff(paymentId);
    // review MINOR-3: and a record that names another payment is not this payment's
    for (const found of [
      undefined,
      { id: recorded.id, providerEventId: eventId, paymentId: randomUUID() },
    ]) {
      const blind = Object.freeze({
        ...runtime,
        memberships: { organizationsOf: () => Promise.resolve([]) },
        providerEvents: {
          ...runtime.providerEvents,
          loadProviderEvent: () => Promise.resolve(found),
        },
      }) as unknown as typeof runtime;
      const error = await appRejection(
        inTx((tx) =>
          reconcilePaymentCommand(blind, tx, {
            actor: person(STAFF),
            paymentId,
            operationId,
            action: 'CONFIRM',
            reason: 'the provider dashboard shows the charge',
            expectedVersion: payment.version,
          }),
        ),
      );
      expect(error.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
      expect(error.details).toMatchObject({ reason: 'EVENT_NOT_RECORDED' });
    }
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
  });

  test('Part 2: ResolveReconciliationItem closes an item a webhook settled; nothing else moves', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    await app.jobs.reconcilePayments({ now: new Date(world.now.getTime() + 60 * 60 * 1000) });
    const [unknown] = await itemsOf(paymentId);
    if (unknown === undefined) throw new Error('setup: no item');
    // while the call is open, the item is settled through ReconcilePayment, not closed by hand
    const open = await appRejection(resolve(STAFF, paymentId, unknown.id));
    expect(open.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
    expect(open.details).toMatchObject({ reason: 'INTENT_OPEN' });
    await deliver(`evt_settle_${randomUUID().slice(0, 8)}`, {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(await stateOf(paymentId)).toBe('CAPTURED');
    const paymentBefore = await app.queries.getPaymentAsStaff(paymentId);
    const before = appended.length;
    // a stale version is a conflict; the payer and the payee company are refused
    expect((await appRejection(resolve(STAFF, paymentId, unknown.id, 2))).code).toBe(
      'VERSION_CONFLICT',
    );
    expect((await appRejection(resolve(job.payerUserId, paymentId, unknown.id))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    world.memberships.set(OTHER_STAFF, [job.payeeOrganizationId]);
    expect((await appRejection(resolve(OTHER_STAFF, paymentId, unknown.id))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    const result = await resolve(STAFF, paymentId, unknown.id);
    expect(result).toMatchObject({
      outcome: 'changed',
      data: {
        reconciliation_item: {
          id: unknown.id,
          kind: 'PROVIDER_OUTCOME_UNKNOWN',
          status: 'RESOLVED',
          resolved_by_user_id: STAFF,
          version: 2,
        },
      },
    });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ id: unknown.id, status: 'RESOLVED' }),
    ]);
    // no money, state or event moves
    const paymentAfter = await app.queries.getPaymentAsStaff(paymentId);
    expect({ state: paymentAfter.state, version: paymentAfter.version }).toEqual({
      state: paymentBefore.state,
      version: paymentBefore.version,
    });
    expect(appended.length).toBe(before);
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) =>
        row.resource_id === paymentId && row.action === 'payment.reconciliation-item.resolve',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.reason).toBe('checked on the provider side; nothing more to do');
    expect(audit[0]?.after_summary).toMatchObject({
      reconciliation_item_id: unknown.id,
      reconciliation_kind: 'PROVIDER_OUTCOME_UNKNOWN',
      operation_id: operationId,
    });
    // once only
    const again = await appRejection(resolve(STAFF, paymentId, unknown.id, 2));
    expect(again.code).toBe('COMMERCE_RECONCILIATION_NOT_APPLICABLE');
    expect(again.details).toMatchObject({ reason: 'RESOLVED' });
  });

  test('Part 2: ResolveReconciliationItem closes an unlinked conflict item; another payment cannot name it', async () => {
    const job = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const paymentId = await authorized(job, app, reference);
    await deliver(`evt_conflict_${randomUUID().slice(0, 8)}`, {
      subject: 'AUTHORIZATION',
      outcome: 'DECLINED',
      providerReference: reference,
    });
    const [conflict] = await itemsOf(paymentId);
    if (conflict === undefined) throw new Error('setup: no item');
    const other = await authorized(seedJob(world), app, `pi_${randomUUID().slice(0, 8)}`);
    expect((await appRejection(resolve(STAFF, other, conflict.id))).code).toBe(
      'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND',
    );
    expect((await appRejection(resolve(STAFF, paymentId, randomUUID()))).code).toBe(
      'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND',
    );
    const result = await resolve(STAFF, paymentId, conflict.id);
    expect(result.data.reconciliation_item).toMatchObject({
      kind: 'PROVIDER_ANSWER_CONFLICT',
      status: 'RESOLVED',
    });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
  });
  test('Part 2 review MAJOR-1: a fact about a call whose item a person resolved opens an item of its own', async () => {
    const job = seedJob(world);
    const { paymentId, operationId } = await pendingCapture(job);
    await deliver(`evt_decl_${randomUUID().slice(0, 8)}`, {
      subject: 'CAPTURE',
      outcome: 'DECLINED',
      providerReference: 'ch_1',
      operationId,
    });
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    const [declined] = await itemsOf(paymentId);
    if (declined === undefined) throw new Error('setup: no item');
    // FIX-COM-005 box 4: only a report said declined, so its last alert cannot be closed any more
    expect((await appRejection(resolve(STAFF, paymentId, declined.id))).details).toEqual({
      reason: 'REQUEST_STUCK',
    });
    // one that a person closed before that rule
    await inTx((tx) =>
      reconciliationRepository.resolveReconciliationItem(tx, {
        id: declined.id,
        version: 1,
        resolvedByUserId: STAFF,
        resolvedAt: world.now,
      }),
    );
    const lateId = `evt_late_${randomUUID().slice(0, 8)}`;
    const { outcome } = await deliver(lateId, {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    const event = await eventOf(lateId);
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    // both items carry the same detection instant (the test clock), so their order is not fixed
    const items = await itemsOf(paymentId);
    expect(items).toHaveLength(2);
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: declined.id, status: 'RESOLVED' }),
        expect.objectContaining({
          kind: 'PROVIDER_ANSWER_CONFLICT',
          provider_event_id: event?.id,
          status: 'OPEN',
        }),
      ]),
    );
    // nothing is applied: the capture stays with a person
    expect(await stateOf(paymentId)).toBe('CAPTURE_PENDING');
    // re-review MINOR: the same decline again under a new event id disagrees with nothing
    const again = await deliver(`evt_decl_again_${randomUUID().slice(0, 8)}`, {
      subject: 'CAPTURE',
      outcome: 'DECLINED',
      providerReference: 'ch_1',
      operationId,
    });
    expect(again.outcome).toMatchObject({ disposition: 'KEPT', reconciliationItemId: declined.id });
    expect(await itemsOf(paymentId)).toHaveLength(2);
  });

  test('Part 2 review MINOR-1: resolving an unlinked item names its operation in the audit', async () => {
    const job = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const paymentId = await authorized(job, app, reference);
    const [intent] = await rows<{ operation_id: string }>(
      'SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1',
      [paymentId],
    );
    await deliver(`evt_conflict_${randomUUID().slice(0, 8)}`, {
      subject: 'AUTHORIZATION',
      outcome: 'DECLINED',
      providerReference: reference,
    });
    const [conflict] = await itemsOf(paymentId);
    if (conflict === undefined || intent === undefined) throw new Error('setup');
    await resolve(STAFF, paymentId, conflict.id);
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) =>
        row.resource_id === paymentId && row.action === 'payment.reconciliation-item.resolve',
    );
    expect(audit[0]?.after_summary).toMatchObject({
      operation_id: intent.operation_id,
      provider_event_id: conflict.provider_event_id,
      item_version_before: 1,
      item_version_after: 2,
    });
  });

  /** The call sent and answered at the provider, its answer never applied by Commerce (a crash). */
  async function answeredNotApplied(
    job: Job,
    status: 'SUCCEEDED' | 'DECLINED',
    reference: string,
  ): Promise<{ paymentId: string; operationId: string }> {
    const payment = await created(job);
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    const operationId = followUpOf(asked).operationId;
    fake.scripts.authorize.script(
      answer(status, reference, status === 'SUCCEEDED' ? job.price.amountMinor : null),
    );
    await callPaymentProvider(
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
    return { paymentId: payment.id, operationId };
  }

  test('Part 3 review B-1: a webhook contradicting the call answer Commerce has not applied is a conflict, nothing moves (PC-9)', async () => {
    const job = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const { paymentId, operationId } = await answeredNotApplied(job, 'DECLINED', reference);
    const eventId = `evt_b1_${randomUUID().slice(0, 8)}`;
    const { outcome } = await deliver(eventId, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: job.price,
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({
        kind: 'PROVIDER_ANSWER_CONFLICT',
        provider_event_id: (await eventOf(eventId))?.id,
        status: 'OPEN',
      }),
    ]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZATION_PENDING');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'RECONCILIATION' });
    expect(ofType('payment_authorized')).toEqual([]);
    expect(await factOf(eventId)).toMatchObject({
      ask_kind: 'RECORDED',
      ask_operation_echoed: false,
      needs_confirmation: false,
    });
  });

  test('Part 3 review B-1: another amount than the call answered is a conflict too', async () => {
    const job = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const { paymentId } = await answeredNotApplied(job, 'SUCCEEDED', reference);
    const { outcome } = await deliver(`evt_b1_${randomUUID().slice(0, 8)}`, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: usd(job.price.amountMinor + 1n),
    });
    expect(outcome).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await itemsOf(paymentId)).toEqual([
      expect.objectContaining({ kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' }),
    ]);
    expect(await stateOf(paymentId)).toBe('AUTHORIZATION_PENDING');
  });

  test('Part 3 review B-1: a webhook agreeing with the unapplied answer applies it', async () => {
    const job = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    const { paymentId, operationId } = await answeredNotApplied(job, 'SUCCEEDED', reference);
    const { outcome } = await deliver(`evt_b1_${randomUUID().slice(0, 8)}`, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: job.price,
    });
    expect(outcome).toMatchObject({ disposition: 'APPLIED' });
    expect(await stateOf(paymentId)).toBe('AUTHORIZED');
    expect(await intentOf(operationId)).toMatchObject({ resolution: 'APPLIED' });
    expect(await itemsOf(paymentId)).toEqual([]);
  });

  test('Part 3 review M-2: the recorder stores whether the provider echoed the operation id', async () => {
    const job = seedJob(world);
    const { operationId } = await pendingCapture(job);
    const echoed = `evt_echo_${randomUUID().slice(0, 8)}`;
    await deliver(echoed, {
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: job.price,
      operationId,
    });
    expect(await factOf(echoed)).toMatchObject({
      ask_kind: 'RECORDED',
      ask_operation_id: operationId,
      ask_operation_echoed: true,
    });
    const other = seedJob(world);
    const reference = `pi_${randomUUID().slice(0, 8)}`;
    await authorized(other, app, reference);
    const byReference = `evt_echo_${randomUUID().slice(0, 8)}`;
    await deliver(byReference, {
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      providerReference: reference,
      amount: other.price,
    });
    expect(await factOf(byReference)).toMatchObject({
      ask_kind: 'RECORDED',
      ask_operation_echoed: false,
    });
    const held = `evt_echo_${randomUUID().slice(0, 8)}`;
    await deliver(held, {
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: `re_${randomUUID().slice(0, 8)}`,
      amount: usd(100n),
    });
    expect(await factOf(held)).toMatchObject({ ask_kind: 'HELD', ask_operation_echoed: null });
  });
});
