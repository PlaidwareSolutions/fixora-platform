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
  claimPaymentCall,
  completePaymentCall,
  dispatchPaymentCall,
  readPaymentCall,
  resolvePaymentCall,
} from './calls.js';
import { isPaymentProviderFact } from './facts.js';
import { readPaymentStatus } from './reads.js';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from './testing.js';

/**
 * The provider-call record of ADR-0019 against a real PostgreSQL (FIX-COM-006 plan D-5): claim
 * before dispatch, completion by compare-and-set, the asked and answered amounts and the provider's
 * own time stored, replays from the record, the retry after `PROVIDER_UNAVAILABLE`, the lease lapsing
 * into reconciliation and the resolution by a status read. Fails closed without `DATABASE_URL`.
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

  const claim = (fake: ScriptedPaymentProvider, call: PaymentCallRequest) =>
    db().transaction((tx) => claimPaymentCall(tx, { provider: fake.gateway.provider, call }));

  /** The whole protocol: claim (committed), dispatch outside any transaction, complete. */
  async function run(
    fake: ScriptedPaymentProvider,
    call: PaymentCallRequest,
  ): Promise<PaymentCallResult> {
    const claimed = await claim(fake, call);
    if (claimed.kind !== 'DISPATCH') throw new Error(`expected DISPATCH, got ${claimed.kind}`);
    const dispatched = await dispatchPaymentCall(fake, claimed.claim, CONTEXT);
    return db().transaction((tx) => completePaymentCall(tx, dispatched));
  }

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
      }>(
        'SELECT state, attempt, failure_code, provider_reference, provider_occurred_at, answered_at, settled_by FROM platform.payment_provider_calls WHERE operation_id = $1',
        [operationId],
      )
    )[0];
  const amounts = (operationId: string) =>
    adm().rows<{ role: string; amount_minor: string; currency: string }>(
      'SELECT role, amount_minor::text AS amount_minor, currency FROM platform.payment_provider_call_amounts WHERE operation_id = $1 ORDER BY role',
      [operationId],
    );

  test('a success stores the asked and answered amounts and the provider time, and mints the confirmed fact', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'ch_1',
        amount: USD(12_550n),
        occurredAt: PROVIDER_TIME,
      }),
    );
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
      askedAmount: USD(12_550n),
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
    // the provider's own time, durable and apart from Fixora's
    expect(stored?.provider_occurred_at).toEqual(PROVIDER_TIME);
    expect(stored?.answered_at).not.toBeNull();
    expect(await amounts(call.input.operationId)).toEqual([
      { role: 'ANSWERED', amount_minor: '12550', currency: 'USD' },
      { role: 'ASKED', amount_minor: '12550', currency: 'USD' },
    ]);
    // the provider received the operation id as its idempotency key (PC-1)
    expect(fake.sentOperationIds('capture')).toEqual([call.input.operationId]);
  });

  test('a replay of the same request answers from the record: no second call, the same fact (PC-8)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.refund.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 're_1',
        amount: USD(500n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const call: PaymentCallRequest = {
      operation: 'refund',
      input: { operationId: randomUUID(), captureReference: 'ch_1', amount: USD(500n) },
    };
    const first = await run(fake, call);
    const again = await claim(fake, call);
    expect(again.kind).toBe('RECORDED');
    if (
      again.kind !== 'RECORDED' ||
      first.status !== 'SUCCEEDED' ||
      again.result.status !== 'SUCCEEDED'
    )
      return;
    expect(again.result.answer).toBeNull();
    expect(again.result.fact).not.toBe(first.fact);
    expect({ ...again.result.fact, occurredAt: again.result.fact?.occurredAt }).toEqual({
      ...first.fact,
      occurredAt: first.fact?.occurredAt,
    });
    expect(fake.scripts.refund.callCount).toBe(1);
  });

  test('another request under the same operation id is a mismatch; nothing is sent', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'ch_2',
        amount: USD(100n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const call = capture(USD(100n));
    await run(fake, call);
    expect((await claim(fake, capture(USD(101n), call.input.operationId))).kind).toBe('MISMATCH');
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('a claim in flight within its lease is in progress; past its lease it needs reconciliation (PC-5, PC-6)', async () => {
    const fake = createScriptedPaymentProvider();
    const call = capture();
    expect((await claim(fake, call)).kind).toBe('DISPATCH');
    expect((await claim(fake, call)).kind).toBe('IN_PROGRESS');
    await adm().rows(
      "UPDATE platform.payment_provider_calls SET lease_expires_at = now() - interval '1 second' WHERE operation_id = $1",
      [call.input.operationId],
    );
    const lapsed = await claim(fake, call);
    expect(lapsed.kind).toBe('RECONCILE');
    if (lapsed.kind === 'RECONCILE') {
      expect(lapsed.result).toMatchObject({ status: 'UNKNOWN', code: null });
      if (lapsed.result.status === 'UNKNOWN') expect(lapsed.result.fact?.outcome).toBe('UNKNOWN');
    }
    expect(fake.scripts.capture.callCount).toBe(0);
  });

  test('each failure code is recorded: not applied, or unknown with a reconciliation, never re-dispatched', async () => {
    for (const [definition, state, retryable] of [
      [PROVIDER_REJECTED, 'NOT_APPLIED', false],
      [PROVIDER_OUTCOME_UNKNOWN, 'UNKNOWN', undefined],
      [PROVIDER_INVALID_RESPONSE, 'UNKNOWN', undefined],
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
      const again = await claim(fake, call);
      expect(again.kind).toBe(state === 'UNKNOWN' ? 'RECONCILE' : 'RECORDED');
      if (state === 'NOT_APPLIED' && result.status === 'NOT_APPLIED')
        expect(result.retryable).toBe(retryable);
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
    const first = await run(fake, call);
    expect(first).toMatchObject({
      status: 'NOT_APPLIED',
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    });
    const second = await run(fake, call);
    expect(second).toMatchObject({ status: 'PENDING', providerReference: 'po_1' });
    expect(await row(call.input.operationId)).toMatchObject({ state: 'PENDING', attempt: 2 });
    expect(fake.sentOperationIds('createPayout')).toEqual([
      call.input.operationId,
      call.input.operationId,
    ]);
  });

  test('a stale completion writes nothing and returns the recorded outcome', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'ch_3',
        amount: USD(200n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const call = capture(USD(200n));
    const claimed = await claim(fake, call);
    if (claimed.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
    const dispatched = await dispatchPaymentCall(fake, claimed.claim, CONTEXT);
    // the row moved meanwhile (a person's reconciliation, simulated): the completion must not overwrite it
    await adm().rows(
      "UPDATE platform.payment_provider_calls SET state = 'UNKNOWN', failure_code = 'PROVIDER_OUTCOME_UNKNOWN' WHERE operation_id = $1",
      [call.input.operationId],
    );
    const result = await db().transaction((tx) => completePaymentCall(tx, dispatched));
    expect(result.status).toBe('UNKNOWN');
    expect(await amounts(call.input.operationId)).toEqual([
      { role: 'ASKED', amount_minor: '200', currency: 'USD' },
    ]);
  });

  test('an unknown call is resolved only by a status read that finds its own subject settled (PC-5)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(USD(300n));
    expect((await run(fake, call)).status).toBe('UNKNOWN');
    const read = (answer: unknown) => {
      fake.scripts.getPaymentStatus.script(succeed(answer));
      return readPaymentStatus(
        fake.gateway,
        { subject: 'CAPTURE', operationId: call.input.operationId },
        CONTEXT,
      );
    };
    const resolve = async (answer: unknown) => {
      const r = await read(answer);
      return db().transaction((tx) => resolvePaymentCall(tx, call.input.operationId, r));
    };
    // absence is not proof; pending is not settled; another subject is not this call
    expect((await resolve({ found: false })).kind).toBe('UNRESOLVED');
    expect(
      (
        await resolve({
          found: true,
          subject: 'CAPTURE',
          status: 'PENDING',
          providerReference: 'ch_4',
          amount: null,
          occurredAt: PROVIDER_TIME,
        })
      ).kind,
    ).toBe('UNRESOLVED');
    expect(
      (
        await resolve({
          found: true,
          subject: 'REFUND',
          status: 'SUCCEEDED',
          providerReference: 're_9',
          amount: USD(300n),
          occurredAt: PROVIDER_TIME,
        })
      ).kind,
    ).toBe('UNRESOLVED');
    const resolved = await resolve({
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: 'ch_4',
      amount: USD(300n),
      occurredAt: PROVIDER_TIME,
    });
    expect(resolved.kind).toBe('RESOLVED');
    if (resolved.kind === 'RESOLVED' && resolved.result.status === 'SUCCEEDED') {
      expect(resolved.result.fact).toMatchObject({
        outcome: 'CONFIRMED',
        askedAmount: USD(300n),
        amount: USD(300n),
        origin: { kind: 'PROVIDER_READ', operationId: call.input.operationId },
      });
    }
    expect(await row(call.input.operationId)).toMatchObject({
      state: 'SUCCEEDED',
      settled_by: 'READ',
      failure_code: null,
    });
    // settled now: a later read cannot move it, and a replay answers the resolved outcome
    expect((await resolve({ found: false })).kind).toBe('NOT_OPEN');
    expect(
      (await db().transaction((tx) => readPaymentCall(tx, call.input.operationId)))?.status,
    ).toBe('SUCCEEDED');
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('the database refuses a record the protocol never writes', async () => {
    const id = randomUUID();
    const refused = async (sql: string) => expect(adm().rows(sql, [id])).rejects.toBeDefined();
    await refused(
      "INSERT INTO platform.payment_provider_calls (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at) VALUES ($1, 'getPaymentStatus', 'scripted', repeat('a', 64), 'IN_FLIGHT', 1, now())",
    );
    await refused(
      "INSERT INTO platform.payment_provider_calls (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at) VALUES ($1, 'capture', 'scripted', repeat('a', 64), 'SUCCEEDED', 1, now())",
    );
    await refused(
      "INSERT INTO platform.payment_provider_calls (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at, failure_code) VALUES ($1, 'capture', 'scripted', repeat('a', 64), 'NOT_APPLIED', 1, now(), 'PROVIDER_OUTCOME_UNKNOWN')",
    );
  });
});
