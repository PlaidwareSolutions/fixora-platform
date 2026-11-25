import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type PaymentCallRequest,
  type PaymentCallResult,
  callPaymentProvider,
  claimPaymentCall,
  completePaymentCall,
  dispatchPaymentCall,
  readPaymentCall,
  resolvePaymentCall,
} from './calls.js';
import { isPaymentProviderFact } from './facts.js';
import { observeProviderFact } from './reads.js';
import { recordAmount } from './record.js';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from './testing.js';
import { readPaymentWebhook } from './webhook-facts.js';

/**
 * The provider-call record of ADR-0019 against a real PostgreSQL (FIX-COM-006 plan D-5, review round
 * one): the orchestrator's own transactions (claim, dispatch, completion), the asked and answered
 * amounts and the provider's own time stored, replays from the record, the retry after
 * `PROVIDER_UNAVAILABLE`, the lease lapsing into reconciliation, two racing claims, the resolution by a
 * read bound to the operation, and the join of webhooks and reads to the record (A1). Fails closed
 * without `DATABASE_URL`.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-COM-006 suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const CONTEXT = { correlationId: 'com006-integration', cancellation: NEVER_CANCELLED };
const USD = (minor: bigint) => money(minor, 'USD');
const PROVIDER_TIME = new Date('2026-11-25T09:59:58.000Z');

describe('FIX-COM-006 provider-call record against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const capture = (
    amount = USD(12_550n),
    operationId: string = randomUUID(),
  ): PaymentCallRequest => ({
    operation: 'capture',
    input: { operationId, authorizationReference: 'pi_1', amount },
  });
  const answer = (providerReference: string, amount: bigint) =>
    succeed({
      status: 'SUCCEEDED',
      providerReference,
      amount: USD(amount),
      occurredAt: PROVIDER_TIME,
    });

  /** The orchestrator; fails the test unless the call was dispatched now or replayed. */
  async function run(
    fake: ScriptedPaymentProvider,
    call: PaymentCallRequest,
  ): Promise<PaymentCallResult> {
    const outcome = await callPaymentProvider(db(), fake.providers, call, CONTEXT);
    if (outcome.kind !== 'RESULT') throw new Error(`expected a result, got ${outcome.kind}`);
    return outcome.result;
  }

  const claimInTx = (fake: ScriptedPaymentProvider, call: PaymentCallRequest) =>
    db().transaction((tx) => claimPaymentCall(tx, { provider: fake.providers.provider, call }));

  const row = async (operationId: string) =>
    (
      await adm().rows<{
        state: string;
        attempt: number;
        failure_code: string | null;
        provider_reference: string | null;
        provider_occurred_at: Date | null;
        answered_at: Date | null;
        settled_by: string | null;
        settled_event_id: string | null;
      }>(
        'SELECT state, attempt, failure_code, provider_reference, provider_occurred_at, answered_at, settled_by, settled_event_id FROM platform.payment_provider_calls WHERE operation_id = $1',
        [operationId],
      )
    )[0];
  const amounts = (operationId: string) =>
    adm().rows<{ role: string; amount_minor: string; currency: string }>(
      'SELECT role, amount_minor::text AS amount_minor, currency FROM platform.payment_provider_call_amounts WHERE operation_id = $1 ORDER BY role',
      [operationId],
    );
  const lapse = (operationId: string) =>
    adm().rows(
      "UPDATE platform.payment_provider_calls SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE operation_id = $1",
      [operationId],
    );

  test('a success stores the ask, the answer and the provider time, and the fact carries the recorded ask', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_1', 12_550n));
    const call = capture();
    const result = await run(fake, call);
    expect(result.status).toBe('SUCCEEDED');
    if (result.status !== 'SUCCEEDED') return;
    expect(isPaymentProviderFact(result.fact)).toBe(true);
    expect(result.fact).toMatchObject({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: USD(12_550n),
      ask: { kind: 'RECORDED', operationId: call.input.operationId, amount: USD(12_550n) },
      origin: { kind: 'PROVIDER_RESPONSE', operationId: call.input.operationId },
    });
    expect(result.fact?.occurredAt).toEqual(PROVIDER_TIME);
    const stored = await row(call.input.operationId);
    expect(stored).toMatchObject({
      state: 'SUCCEEDED',
      attempt: 1,
      provider_reference: 'ch_1',
      settled_by: 'ANSWER',
    });
    expect(stored?.provider_occurred_at).toEqual(PROVIDER_TIME);
    expect(stored?.answered_at).not.toBeNull();
    // every money call has its ASKED row (no CHECK can span the two tables)
    expect(await amounts(call.input.operationId)).toEqual([
      { role: 'ANSWERED', amount_minor: '12550', currency: 'USD' },
      { role: 'ASKED', amount_minor: '12550', currency: 'USD' },
    ]);
    expect(fake.sentOperationIds('capture')).toEqual([call.input.operationId]);
  });

  test('a replay answers from the record: no second call, the same fact (PC-8); the domain reads it back', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.refund.script(answer('re_1', 500n));
    const call: PaymentCallRequest = {
      operation: 'refund',
      input: { operationId: randomUUID(), captureReference: 'ch_1', amount: USD(500n) },
    };
    const first = await run(fake, call);
    const again = await callPaymentProvider(db(), fake.providers, call, CONTEXT);
    expect(again).toMatchObject({ kind: 'RESULT', replayed: true });
    const back = await db().transaction((tx) => readPaymentCall(tx, call.input.operationId));
    for (const replay of [again.kind === 'RESULT' ? again.result : undefined, back]) {
      if (replay?.status !== 'SUCCEEDED' || first.status !== 'SUCCEEDED') {
        throw new Error('expected a succeeded replay');
      }
      expect(replay.answer).toBeNull();
      expect({ ...replay.fact, occurredAt: replay.fact?.occurredAt }).toEqual({
        ...first.fact,
        occurredAt: first.fact?.occurredAt,
      });
    }
    expect(fake.scripts.refund.callCount).toBe(1);
  });

  test('another request under the same operation id is a mismatch; nothing is sent', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_2', 100n));
    const call = capture(USD(100n));
    await run(fake, call);
    const other = capture(USD(101n), call.input.operationId);
    expect((await callPaymentProvider(db(), fake.providers, other, CONTEXT)).kind).toBe('MISMATCH');
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('two claims racing on two connections: one dispatches, the other is in progress', async () => {
    const fake = createScriptedPaymentProvider();
    const call = capture();
    const outcomes = await Promise.all([claimInTx(fake, call), claimInTx(fake, call)]);
    expect(outcomes.map((o) => o.kind).sort()).toEqual(['DISPATCH', 'IN_PROGRESS']);
  });

  test('in flight within its lease is in progress; past its lease it needs reconciliation, never a re-send', async () => {
    const fake = createScriptedPaymentProvider();
    const call = capture();
    expect((await claimInTx(fake, call)).kind).toBe('DISPATCH');
    expect((await callPaymentProvider(db(), fake.providers, call, CONTEXT)).kind).toBe(
      'IN_PROGRESS',
    );
    await lapse(call.input.operationId);
    const lapsed = await callPaymentProvider(db(), fake.providers, call, CONTEXT);
    expect(lapsed.kind).toBe('RECONCILE');
    if (lapsed.kind === 'RECONCILE') {
      expect(lapsed.result).toMatchObject({ status: 'UNKNOWN', code: null });
    }
    expect(fake.scripts.capture.callCount).toBe(0);
  });

  test('each failure code is recorded: not applied, or unknown with a reconciliation, never re-dispatched', async () => {
    for (const [definition, state] of [
      [PROVIDER_REJECTED, 'NOT_APPLIED'],
      [PROVIDER_OUTCOME_UNKNOWN, 'UNKNOWN'],
      [PROVIDER_INVALID_RESPONSE, 'UNKNOWN'],
    ] as const) {
      const fake = createScriptedPaymentProvider();
      fake.scripts.authorize.script(scriptedFailure(definition, 'authorize'));
      const call: PaymentCallRequest = {
        operation: 'authorize',
        input: {
          operationId: randomUUID(),
          customerReference: 'cus_1',
          paymentMethodReference: 'pm_1',
          amount: USD(9_000n),
        },
      };
      const result = await run(fake, call);
      expect(result.status).toBe(state);
      expect((await row(call.input.operationId))?.failure_code).toBe(definition.code);
      const again = await callPaymentProvider(db(), fake.providers, call, CONTEXT);
      expect(again.kind).toBe(state === 'UNKNOWN' ? 'RECONCILE' : 'RESULT');
      expect(fake.scripts.authorize.callCount).toBe(1);
    }
  });

  test('after PROVIDER_UNAVAILABLE the same operation id is claimed again as attempt 2 (PC-3)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createPayout.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'),
      succeed({
        status: 'PENDING',
        providerReference: 'po_1',
        amount: null,
        occurredAt: PROVIDER_TIME,
      }),
    );
    const call: PaymentCallRequest = {
      operation: 'createPayout',
      input: { operationId: randomUUID(), payeeReference: 'acct_1', amount: USD(8_700n) },
    };
    expect(await run(fake, call)).toMatchObject({
      status: 'NOT_APPLIED',
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    });
    expect(await run(fake, call)).toMatchObject({ status: 'PENDING', providerReference: 'po_1' });
    expect(await row(call.input.operationId)).toMatchObject({ state: 'PENDING', attempt: 2 });
    expect(fake.sentOperationIds('createPayout')).toEqual([
      call.input.operationId,
      call.input.operationId,
    ]);
  });

  test('a repeated completion is harmless; a completion whose row moved writes nothing (review A6)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_3', 200n), answer('ch_3b', 200n));
    const call = capture(USD(200n));
    const claimed = await claimInTx(fake, call);
    if (claimed.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
    const dispatched = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
    const first = await db().transaction((tx) => completePaymentCall(tx, dispatched));
    const repeated = await db().transaction((tx) => completePaymentCall(tx, dispatched));
    expect(repeated.status).toBe(first.status);
    expect(await amounts(call.input.operationId)).toHaveLength(2);
    const moved = capture(USD(200n));
    const claimedAgain = await claimInTx(fake, moved);
    if (claimedAgain.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
    const late = await dispatchPaymentCall(fake.providers, claimedAgain.claim, CONTEXT);
    await adm().rows(
      "UPDATE platform.payment_provider_calls SET state = 'UNKNOWN', failure_code = 'PROVIDER_OUTCOME_UNKNOWN' WHERE operation_id = $1",
      [moved.input.operationId],
    );
    expect((await db().transaction((tx) => completePaymentCall(tx, late))).status).toBe('UNKNOWN');
    expect(await amounts(moved.input.operationId)).toEqual([
      { role: 'ASKED', amount_minor: '200', currency: 'USD' },
    ]);
  });

  test('another ANSWERED amount for a recorded call fails loudly', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_4', 300n));
    const call = capture(USD(300n));
    await run(fake, call);
    await expect(
      db().transaction((tx) => recordAmount(tx, call.input.operationId, 'ANSWERED', USD(301n))),
    ).rejects.toThrow(/another value/);
    await db().transaction((tx) => recordAmount(tx, call.input.operationId, 'ANSWERED', USD(300n)));
  });

  test('an unknown call is resolved only by a read bound to it, of its own subject and asked amount (PC-5, C3)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(USD(300n));
    expect((await run(fake, call)).status).toBe('UNKNOWN');
    const resolve = (status: unknown) => {
      fake.scripts.getPaymentStatus.script(succeed(status));
      return resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT);
    };
    const found = (extra: Record<string, unknown>) => ({
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: 'ch_5',
      amount: USD(300n),
      occurredAt: PROVIDER_TIME,
      ...extra,
    });
    // absence is not proof; pending is not settled; another amount is not this ask
    expect((await resolve({ found: false })).kind).toBe('UNRESOLVED');
    expect((await resolve(found({ status: 'PENDING', amount: null }))).kind).toBe('UNRESOLVED');
    expect((await resolve(found({ amount: USD(299n) }))).kind).toBe('UNRESOLVED');
    // the read was bound to the operation id, since the record holds no reference yet
    expect(fake.sentInputs('getPaymentStatus')[0]).toEqual({
      operationId: call.input.operationId,
      subject: 'CAPTURE',
    });
    const resolved = await resolve(found({}));
    expect(resolved.kind).toBe('RESOLVED');
    if (resolved.kind === 'RESOLVED' && resolved.result.status === 'SUCCEEDED') {
      expect(resolved.result.fact).toMatchObject({
        outcome: 'CONFIRMED',
        ask: { kind: 'RECORDED', amount: USD(300n) },
        origin: { kind: 'PROVIDER_READ', operationId: call.input.operationId },
      });
    }
    expect(await row(call.input.operationId)).toMatchObject({
      state: 'SUCCEEDED',
      settled_by: 'READ',
      failure_code: null,
    });
    const after = await resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT);
    expect(after.kind).toBe('NOT_OPEN');
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('an unknown call that moves no money is not resolvable by a read: it goes to a person (PC-5)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'onboardPayee'));
    const call: PaymentCallRequest = {
      operation: 'onboardPayee',
      input: { operationId: randomUUID(), payeeOrganizationId: randomUUID() },
    };
    expect((await run(fake, call)).status).toBe('UNKNOWN');
    const outcome = await resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT);
    expect(outcome.kind).toBe('NOT_RESOLVABLE');
  });

  test('review A1: a webhook about an object Fixora asked for joins its record and carries the ask', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_6', 400n));
    const call = capture(USD(400n));
    await run(fake, call);
    const data = (providerReference: string) =>
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference,
        amount: USD(400n),
        occurredAt: PROVIDER_TIME,
      });
    const event = await verifiedPaymentWebhook('evt_ch_6', data('ch_6'));
    const { fact } = await readPaymentWebhook(db(), event, fake.providers.provider);
    expect(fact.ask).toEqual({
      kind: 'RECORDED',
      operationId: call.input.operationId,
      amount: USD(400n),
    });
    // a reference no record holds is not joined
    const stray = await verifiedPaymentWebhook('evt_ch_x', data('ch_nobody'));
    expect((await readPaymentWebhook(db(), stray, fake.providers.provider)).fact.ask).toEqual({
      kind: 'UNJOINED',
    });
  });

  test('a joined verified webhook settles a record its call left unknown, only for the asked amount', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
    );
    const wrong = capture(USD(500n));
    const right = capture(USD(500n));
    await run(fake, wrong);
    await run(fake, right);
    const deliver = async (eventId: string, operationId: string, amount: bigint) =>
      readPaymentWebhook(
        db(),
        await verifiedPaymentWebhook(
          eventId,
          paymentWebhookData({
            subject: 'CAPTURE',
            outcome: 'CONFIRMED',
            providerReference: `ch_${eventId}`,
            amount: USD(amount),
            occurredAt: PROVIDER_TIME,
            operationId,
          }),
        ),
        fake.providers.provider,
      );
    await deliver('evt_w', wrong.input.operationId, 499n);
    expect((await row(wrong.input.operationId))?.state).toBe('UNKNOWN');
    const { fact } = await deliver('evt_r', right.input.operationId, 500n);
    expect(fact.ask).toMatchObject({ kind: 'RECORDED', operationId: right.input.operationId });
    expect(await row(right.input.operationId)).toMatchObject({
      state: 'SUCCEEDED',
      settled_by: 'EVENT',
      settled_event_id: 'evt_r',
      provider_reference: 'ch_evt_r',
    });
    const back = await db().transaction((tx) => readPaymentCall(tx, right.input.operationId));
    expect(back?.status === 'SUCCEEDED' ? back.fact?.origin : undefined).toEqual({
      kind: 'PROVIDER_EVENT',
      source: 'payments.scripted',
      eventId: 'evt_r',
    });
  });

  test('a payout paid read joins the createPayout record by its reference; a dispute has no ask', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createPayout.script(answer('po_7', 8_700n));
    const call: PaymentCallRequest = {
      operation: 'createPayout',
      input: { operationId: randomUUID(), payeeReference: 'acct_1', amount: USD(8_700n) },
    };
    await run(fake, call);
    fake.scripts.getPayoutStatus.script(
      succeed({
        found: true,
        subject: 'PAYOUT_PAID',
        status: 'SUCCEEDED',
        providerReference: 'po_7',
        amount: USD(8_700n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const paid = await observeProviderFact(
      db(),
      fake.providers,
      { subject: 'PAYOUT_PAID', providerReference: 'po_7' },
      CONTEXT,
    );
    expect(paid).toMatchObject({
      subject: 'PAYOUT_PAID',
      ask: { kind: 'RECORDED', operationId: call.input.operationId, amount: USD(8_700n) },
      origin: { kind: 'PROVIDER_READ', operationId: call.input.operationId },
    });
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'DISPUTE',
        status: 'SUCCEEDED',
        providerReference: 'dp_1',
        amount: USD(100n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const dispute = await observeProviderFact(
      db(),
      fake.providers,
      { subject: 'DISPUTE', providerReference: 'dp_1' },
      CONTEXT,
    );
    expect(dispute?.ask).toEqual({ kind: 'NONE' });
  });

  test('the database refuses a record the protocol never writes', async () => {
    const refused = (sql: string) => expect(adm().rows(sql, [randomUUID()])).rejects.toBeDefined();
    const insert =
      'INSERT INTO platform.payment_provider_calls (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at';
    await refused(
      `${insert}) VALUES ($1, 'getPaymentStatus', 'scripted', repeat('a', 64), 'IN_FLIGHT', 1, now())`,
    );
    await refused(
      `${insert}) VALUES ($1, 'capture', 'scripted', repeat('a', 64), 'SUCCEEDED', 1, now())`,
    );
    await refused(
      `${insert}, failure_code) VALUES ($1, 'capture', 'scripted', repeat('a', 64), 'NOT_APPLIED', 1, now(), 'PROVIDER_OUTCOME_UNKNOWN')`,
    );
    // a settled success names the provider's object (review minor)
    await refused(
      `${insert}, settled_by, answered_at, provider_occurred_at) VALUES ($1, 'capture', 'scripted', repeat('a', 64), 'SUCCEEDED', 1, now(), 'ANSWER', now(), now())`,
    );
    // an EVENT settlement names its webhook
    await refused(
      `${insert}, settled_by, answered_at, provider_occurred_at, provider_reference) VALUES ($1, 'capture', 'scripted', repeat('a', 64), 'SUCCEEDED', 1, now(), 'EVENT', now(), now(), 'ch_1')`,
    );
  });
});
