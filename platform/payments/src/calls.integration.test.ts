import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

import { type Money, money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  LOCK_WAIT_MS,
  createDatabase,
  databaseSection,
  isInsideTransaction,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  findCallOfAnswer,
  listCallsOfAnswer,
  listCallsSharingAnswer,
  listOwnAnswers,
  listUncomparedAnswers,
  markAnswerCompared,
  readUncomparedAnswer,
} from './call-answers.js';
import {
  type PaymentCallRequest,
  PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  type PaymentCallResult,
  callPaymentProvider,
  claimPaymentCall,
  completePaymentCall,
  completeWithConflict,
  dispatchPaymentCall,
  isPaymentCallInRepeatWindow,
  readPaymentCall,
  readPaymentCallStanding,
  resolvePaymentCall,
} from './calls.js';
import {
  closedCallDoubts,
  closedCallLastShown,
  closedCallShowedCharge,
  isClosedCallReadReplaced,
  latestClosedCallRead,
  readClosedCall,
} from './closed-calls.js';
import { isPaymentProviderFact } from './facts.js';
import { MONEY_OPERATION_SUBJECT, type MoneyOperation } from './ports.js';
import {
  latestPayoutFailureRead,
  latestSilentPayoutRead,
  readSilentPayout,
  readPayoutByList,
  readStuckPayout,
} from './silent-payouts.js';
import { registerPaymentProviders } from './providers.js';
import { observeProviderFact, rejoinPaymentFact } from './reads.js';
import { recordAmount } from './record.js';
import { INSERT_CLOSED_CALL_READ_SQL, LIST_UNCOMPARED_ANSWERS_SQL } from './sql.js';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  setTestPaymentCall,
  createScriptedPaymentProvider,
  fail,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
  forgetTestReadStart,
} from './testing.js';
import {
  readPaymentWebhook,
  settleCallFromWebhook,
  settleFromRecordedEvent,
} from './webhook-facts.js';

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
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
      // FIX-COM-002 P3-7: a stand-in for a calling domain's intent row, locked by `beforeSend`
      probeTables: [
        {
          name: 'platform.p37_probe_intent',
          columns: 'operation_id uuid PRIMARY KEY, resolved boolean NOT NULL DEFAULT false',
        },
      ],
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

  /** The state after the clock was set back (G-COM-005-39): what is kept of the call is an hour ahead of now. */
  const clockWasAhead = (
    table: 'payment_closed_call_reads' | 'payment_payout_reads',
    operationId: string,
  ) =>
    db().transaction(async (tx) => {
      // these rows can never be changed; only a test puts their triggers aside
      await tx.query('SET LOCAL session_replication_role = replica');
      await tx.query(
        `UPDATE platform.${table} SET started_at = started_at + interval '1 hour' WHERE operation_id = $1`,
        [operationId],
      );
    });

  /** The newest read of the call, as the version before the counter keeps it during a deploy. */
  const forgetStart = (operationId: string) =>
    db().transaction(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      await forgetTestReadStart(tx, operationId);
    });

  const capture = (
    amount = USD(12_550n),
    operationId: string = randomUUID(),
  ): PaymentCallRequest => ({
    operation: 'capture',
    input: { operationId, authorizationReference: 'pi_1', amount, platformFee: USD(0n) },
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

  // G-PROD-006-5: so a report of the call, which is numbered when it is accepted, always comes after its claim
  test('the number of a claim is committed when the provider is asked, and a retry keeps it', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'),
      answer('ch_no', 12_550n),
    );
    const call = capture();
    const number = async () =>
      (
        await adm().rows<{ claimed: string | null }>(
          'SELECT claimed_no::text AS claimed FROM platform.payment_provider_calls WHERE operation_id = $1',
          [call.input.operationId],
        )
      )[0]?.claimed ?? null;
    const seen: (string | null)[] = [];
    const providers = registerPaymentProviders({
      gateway: Object.freeze({
        ...fake.gateway,
        capture: async (...asked: Parameters<typeof fake.gateway.capture>) => {
          // another connection, while the request is on its way
          seen.push(await number());
          return fake.gateway.capture(...asked);
        },
      }),
      payouts: fake.payouts,
    });
    await callPaymentProvider(db(), providers, call, CONTEXT);
    await callPaymentProvider(db(), providers, call, CONTEXT);
    expect(seen).toHaveLength(2);
    expect(Number(seen[0])).toBeGreaterThan(0);
    expect(seen[1]).toBe(seen[0]);
    const [later] = await adm().rows<{ no: string }>(
      "SELECT nextval('platform.event_order_seq')::text AS no",
    );
    expect(Number(later?.no)).toBeGreaterThan(Number(seen[0]));
  });

  // FIX-COM-006 box 10 (ADR-0019 PC-2): the record keeps what Fixora asked for, whatever comes back.
  // Keyed by the money operations, so a new one does not compile without its request
  const ref = 'ref_1';
  const MONEY_REQUESTS: Readonly<
    Record<MoneyOperation, (ask: { operationId: string; amount: Money }) => PaymentCallRequest>
  > = {
    authorize: (ask) => ({
      operation: 'authorize',
      input: { ...ask, customerReference: ref, paymentMethodReference: ref },
    }),
    adjustAuthorization: (ask) => ({
      operation: 'adjustAuthorization',
      input: { ...ask, authorizationReference: ref },
    }),
    replaceAuthorization: (ask) => ({
      operation: 'replaceAuthorization',
      input: { ...ask, replacedAuthorizationReference: ref, customerReference: ref },
    }),
    releaseAuthorization: (ask) => ({
      operation: 'releaseAuthorization',
      input: { ...ask, authorizationReference: ref },
    }),
    capture: (ask) => ({
      operation: 'capture',
      input: { ...ask, authorizationReference: ref, platformFee: USD(0n) },
    }),
    refund: (ask) => ({ operation: 'refund', input: { ...ask, captureReference: ref } }),
    createPayout: (ask) => ({ operation: 'createPayout', input: { ...ask, payeeReference: ref } }),
  };
  test('the recorded ask covers every operation that moves money', () => {
    expect(Object.keys(MONEY_REQUESTS).sort()).toEqual(Object.keys(MONEY_OPERATION_SUBJECT).sort());
  });
  test.each(Object.entries(MONEY_REQUESTS))(
    '%s: the amount asked for is on the record before the answer, stays when the answer is lost, and is what another amount is checked against',
    async (operation, requestOf) => {
      const asked = { role: 'ASKED', amount_minor: '12550', currency: 'USD' };
      const fake = createScriptedPaymentProvider();
      const script = fake.scripts[operation as MoneyOperation];

      // on the record with the claim: nothing was sent yet
      const claimed = randomUUID();
      const outcome = await claimInTx(
        fake,
        requestOf({ operationId: claimed, amount: USD(12_550n) }),
      );
      expect(outcome.kind).toBe('DISPATCH');
      expect(script.callCount).toBe(0);
      expect(await amounts(claimed)).toEqual([asked]);

      const lost = randomUUID();
      script.script(fail(new Error('the answer was lost')));
      await run(fake, requestOf({ operationId: lost, amount: USD(12_550n) }));
      expect(await row(lost)).toMatchObject({ state: 'UNKNOWN' });
      expect(await amounts(lost)).toEqual([asked]);

      // the provider states another amount: both are kept, and the fact carries the ask
      const differs = randomUUID();
      // the reference asked with: a release accepts news of its own hold only
      script.script(answer(ref, 9_900n));
      const result = await run(fake, requestOf({ operationId: differs, amount: USD(12_550n) }));
      expect(await amounts(differs)).toEqual([
        { role: 'ANSWERED', amount_minor: '9900', currency: 'USD' },
        asked,
      ]);
      expect(result.status === 'SUCCEEDED' && result.fact).toMatchObject({
        amount: USD(9_900n),
        ask: { kind: 'RECORDED', operationId: differs, amount: USD(12_550n) },
      });
    },
  );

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

  test('FIX-COM-002 P3-7: beforeSend runs in the claim before it commits; a throw rolls the claim back and nothing is sent', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_7', 100n), answer('ch_7', 100n));
    const call = capture(USD(100n));
    const operationId = call.input.operationId;
    const refused = new Error('the ask was closed');
    let sawOwnClaim: boolean | undefined;
    const withheld = callPaymentProvider(db(), fake.providers, call, CONTEXT, {
      beforeSend: async (tx) => {
        // the claim's row is visible to its own transaction, and to nobody else yet
        sawOwnClaim = (await readPaymentCall(tx, operationId)) !== undefined;
        expect(await row(operationId)).toBeUndefined();
        throw refused;
      },
    });
    await expect(withheld).rejects.toBe(refused);
    expect(sawOwnClaim).toBe(true);
    expect(await row(operationId)).toBeUndefined();
    expect(await amounts(operationId)).toEqual([]);
    expect(fake.scripts.capture.callCount).toBe(0);
    // a check that passes: claimed, sent once, answered; a replay does not run the check again
    let checks = 0;
    const beforeSend = (): Promise<void> => {
      checks += 1;
      return Promise.resolve();
    };
    const sent = await callPaymentProvider(db(), fake.providers, call, CONTEXT, { beforeSend });
    expect(sent).toMatchObject({ kind: 'RESULT', replayed: false });
    const replay = await callPaymentProvider(db(), fake.providers, call, CONTEXT, { beforeSend });
    expect(replay).toMatchObject({ kind: 'RESULT', replayed: true });
    expect(checks).toBe(1);
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('ADR-0019 PC-4 amendment: beforeSend gets a read-only handle, sealed once it returns', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_8', 100n));
    for (const sql of [
      "UPDATE platform.p37_probe_intent SET resolved = true WHERE operation_id = '00000000-0000-0000-0000-000000000000'",
      'WITH gone AS (DELETE FROM platform.p37_probe_intent RETURNING 1) SELECT * FROM gone',
      'SELECT 1 INTO platform.p37_copy',
      'SELECT 1; DELETE FROM platform.p37_probe_intent',
      'SELECT 1; UPDATE platform.p37_probe_intent SET operation_id = operation_id',
    ]) {
      const call = capture(USD(100n));
      const refused = callPaymentProvider(db(), fake.providers, call, CONTEXT, {
        beforeSend: async (tx) => {
          await tx.query(sql);
        },
      });
      await expect(refused).rejects.toThrow('beforeSend: only a SELECT may run in the claim');
      expect(await row(call.input.operationId)).toBeUndefined();
    }
    let kept: Transaction | undefined;
    const call = capture(USD(100n));
    await callPaymentProvider(db(), fake.providers, call, CONTEXT, {
      beforeSend: async (tx) => {
        await tx.query('SELECT 1');
        kept = tx;
      },
    });
    await expect(kept?.query('SELECT 1')).rejects.toThrow('beforeSend: the claim handle is sealed');
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('FIX-COM-002 P3-7: a claim whose beforeSend waits on the domain row lock, closed meanwhile, rolls back and sends nothing', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_9', 100n));
    const call = capture(USD(100n));
    const operationId = call.input.operationId;
    await adm().rows('INSERT INTO platform.p37_probe_intent (operation_id) VALUES ($1)', [
      operationId,
    ]);
    const closed = new Error('the intent was closed before the send');
    let seen: boolean | undefined;
    const beforeSend = async (tx: Transaction): Promise<void> => {
      const locked = await tx.query<{ resolved: boolean }>(
        'SELECT resolved FROM platform.p37_probe_intent WHERE operation_id = $1 FOR UPDATE',
        [operationId],
      );
      seen = locked.rows[0]?.resolved;
      if (seen !== false) throw closed;
    };
    // a second connection holds the domain row's lock; the claim (started outside that
    // transaction) blocks on it; the second connection then closes the intent and commits
    let locked: () => void = () => undefined;
    let close: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const closing = new Promise<void>((resolve) => {
      close = resolve;
    });
    const holder = db().transaction(async (other) => {
      await other.query(
        'SELECT resolved FROM platform.p37_probe_intent WHERE operation_id = $1 FOR UPDATE',
        [operationId],
      );
      locked();
      await closing;
      await other.query(
        'UPDATE platform.p37_probe_intent SET resolved = true WHERE operation_id = $1',
        [operationId],
      );
    });
    await isLocked;
    const claim = callPaymentProvider(db(), fake.providers, call, CONTEXT, { beforeSend }).catch(
      (error: unknown) => error,
    );
    for (let tries = 0; ; tries += 1) {
      const waiting = await adm().rows<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT resolved FROM platform.p37_probe_intent%'",
      );
      if (waiting[0]?.n === 1) break;
      if (tries > 500) throw new Error('the claim never waited on the domain row');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // the claim's row is written but not committed: nobody else sees it yet
    expect(await row(operationId)).toBeUndefined();
    close();
    await holder;
    expect(await claim).toBe(closed);
    expect(seen).toBe(true);
    expect(await row(operationId)).toBeUndefined();
    expect(await amounts(operationId)).toEqual([]);
    expect(fake.scripts.capture.callCount).toBe(0);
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

  test('G-COM-005-9: the repeat window runs from the first claim, on the database clock, and a second attempt does not restart it', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createPayout.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'),
    );
    const operationId = randomUUID();
    const call: PaymentCallRequest = {
      operation: 'createPayout',
      input: { operationId, payeeReference: 'acct_1', amount: USD(8_700n) },
    };
    const inWindow = (id: string = operationId) =>
      db().transaction((tx) => isPaymentCallInRepeatWindow(tx, id));
    const age = (seconds: number) =>
      db().transaction((tx) => ageTestPaymentCall(tx, operationId, seconds));
    // never sent: nothing to repeat
    expect(await inWindow()).toBe(false);
    await run(fake, call);
    expect(await inWindow()).toBe(true);
    // one hour less than the 24 hours the provider promises
    expect(PAYMENT_CALL_REPEAT_WINDOW_SECONDS).toBe(23 * 3_600);
    await age(PAYMENT_CALL_REPEAT_WINDOW_SECONDS - 30);
    expect(await inWindow()).toBe(true);
    await run(fake, call);
    await age(PAYMENT_CALL_REPEAT_WINDOW_SECONDS + 1);
    expect(await inWindow()).toBe(false);
    await expect(inWindow('not-an-id')).rejects.toThrow(TypeError);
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
    // the read was bound to the operation id, since the record holds no reference yet; it carries
    // the record's own claim time (FIX-COM-006 P2-D3, ADR-0021 SC-7) and no scope the caller did
    // not give
    const [claimed] = await adm().rows<{ created_at: Date }>(
      'SELECT created_at FROM platform.payment_provider_calls WHERE operation_id = $1',
      [call.input.operationId],
    );
    const first = fake.sentInputs('getPaymentStatus')[0] as Record<string, unknown>;
    expect(first).toEqual({
      operationId: call.input.operationId,
      subject: 'CAPTURE',
      notBefore: claimed?.created_at,
    });
    expect(first.notBefore).toBeInstanceOf(Date);
    // P2-D3: the caller's recorded scope travels with a read by operation id, and only with one
    fake.scripts.getPaymentStatus.script(succeed({ found: false }));
    await resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT, {
      accountReference: 'acct_1',
      paymentReference: 'acct_1/pi_1',
    });
    expect(fake.sentInputs('getPaymentStatus').at(-1)).toMatchObject({
      operationId: call.input.operationId,
      accountReference: 'acct_1',
      paymentReference: 'acct_1/pi_1',
      notBefore: first.notBefore,
    });
    await expect(
      resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT, {
        accountReference: 'acct 1',
      }),
    ).rejects.toThrow(TypeError);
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

  /** As the API route does: the read in the receipt's transaction, the settlement after it commits. */
  async function receive(eventId: string, data: unknown, provider = 'scripted') {
    const event = await verifiedPaymentWebhook(eventId, data);
    const delivery = await db().transaction((tx) => readPaymentWebhook(tx, event, provider));
    const settled = await settleCallFromWebhook(db(), delivery);
    return { ...delivery, settled };
  }

  test('review A1: a webhook about an object Fixora asked for joins its record and carries the ask', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.refund.script(answer('re_6', 400n));
    const call: PaymentCallRequest = {
      operation: 'refund',
      input: { operationId: randomUUID(), captureReference: 'ch_1', amount: USD(400n) },
    };
    await run(fake, call);
    const data = (providerReference: string) =>
      paymentWebhookData({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference,
        amount: USD(400n),
        occurredAt: PROVIDER_TIME,
      });
    const { fact, settled } = await receive('evt_re_6', data('re_6'));
    expect(fact.ask).toEqual({
      kind: 'RECORDED',
      operationId: call.input.operationId,
      amount: USD(400n),
      joinedBy: 'REFERENCE',
    });
    // the ordinary flow: the answer was not lost, so this is not a correction (PC-5a)
    expect(fact.needsConfirmation).toBe(false);
    // the call was answered: there is nothing open to settle
    expect(settled).toBe('NOT_OPEN');
    // a reference no record holds is held, not applicable yet (second review M3)
    expect((await receive('evt_re_x', data('re_nobody'))).fact.ask).toEqual({ kind: 'HELD' });
  });

  test('second review Maj2: a capture or a raise joins only by the echoed operation id, never by a reference alone', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_6', 400n));
    const call = capture(USD(400n));
    await run(fake, call);
    const data = (operationId: string | null) =>
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_6',
        amount: USD(400n),
        occurredAt: PROVIDER_TIME,
        operationId,
      });
    expect((await receive('evt_ch_6a', data(null))).fact.ask).toEqual({ kind: 'HELD' });
    expect((await receive('evt_ch_6b', data(call.input.operationId))).fact.ask).toMatchObject({
      kind: 'RECORDED',
      operationId: call.input.operationId,
    });
  });

  test('second review M3: a webhook before the completion commits is held, and joins once it has', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.refund.script(answer('re_9', 900n));
    const call: PaymentCallRequest = {
      operation: 'refund',
      input: { operationId: randomUUID(), captureReference: 'ch_1', amount: USD(900n) },
    };
    const early = await receive(
      'evt_re_9',
      paymentWebhookData({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: 're_9',
        amount: USD(900n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    expect(early.fact.ask).toEqual({ kind: 'HELD' });
    await run(fake, call);
    const joined = await db().transaction((tx) => rejoinPaymentFact(tx, early.fact));
    expect(joined).not.toBe(early.fact);
    expect(joined.ask).toMatchObject({ kind: 'RECORDED', operationId: call.input.operationId });
    expect(isPaymentProviderFact(joined)).toBe(true);
  });

  test('a joined verified webhook settles a call whose answer was lost, after the receipt, and needs a person', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'),
    );
    const wrong = capture(USD(500n));
    const right = capture(USD(500n));
    await run(fake, wrong);
    await run(fake, right);
    const deliver = (eventId: string, operationId: string, amount: bigint) =>
      receive(
        eventId,
        paymentWebhookData({
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: `ch_${eventId}`,
          amount: USD(amount),
          occurredAt: PROVIDER_TIME,
          operationId,
        }),
      );
    expect((await deliver('evt_w', wrong.input.operationId, 499n)).settled).toBe('NONE');
    expect((await row(wrong.input.operationId))?.state).toBe('UNKNOWN');
    const { fact, settled } = await deliver('evt_r', right.input.operationId, 500n);
    expect(settled).toBe('SETTLED');
    expect(fact).toMatchObject({
      ask: { kind: 'RECORDED', operationId: right.input.operationId },
      needsConfirmation: true,
    });
    expect(await row(right.input.operationId)).toMatchObject({
      state: 'SUCCEEDED',
      settled_by: 'EVENT',
      settled_event_id: 'evt_r',
      provider_reference: 'ch_evt_r',
    });
    // PC-8 with PC-5a: the replay of an event-settled row also needs a person
    const back = await db().transaction((tx) => readPaymentCall(tx, right.input.operationId));
    expect(back?.status === 'SUCCEEDED' ? back.fact : undefined).toMatchObject({
      origin: { kind: 'PROVIDER_EVENT', source: 'payments.scripted', eventId: 'evt_r' },
      needsConfirmation: true,
    });
  });

  describe('ADR-0023: the release of a hold', () => {
    const HOLD = 'acct_1/pi_rel';
    const release = (
      operationId: string = randomUUID(),
      authorizationReference = HOLD,
    ): PaymentCallRequest => ({
      operation: 'releaseAuthorization',
      input: { operationId, authorizationReference, amount: USD(30_000n) },
    });
    const ended = (extra: Record<string, unknown> = {}) =>
      succeed({
        status: 'SUCCEEDED',
        providerReference: HOLD,
        amount: USD(30_000n),
        occurredAt: PROVIDER_TIME,
        ...extra,
      });
    const report = (operationId: string | null, providerReference: string | null = HOLD) =>
      paymentWebhookData({
        subject: 'AUTHORIZATION_RELEASE',
        outcome: 'CONFIRMED',
        providerReference,
        amount: USD(30_000n),
        occurredAt: PROVIDER_TIME,
        operationId,
      });
    const recorded = (operationId: string) =>
      db().transaction((tx) => readPaymentCall(tx, operationId));

    test('sent once; whether the hold had already ended is kept, so a replay after a crash says it', async () => {
      for (const holdAlreadyEnded of [false, true]) {
        const fake = createScriptedPaymentProvider();
        fake.scripts.releaseAuthorization.script(ended({ holdAlreadyEnded }));
        const call = release();
        const first = await run(fake, call);
        expect(first).toMatchObject({ status: 'SUCCEEDED', holdAlreadyEnded });
        expect(first.status === 'SUCCEEDED' ? first.fact : null).toMatchObject({
          subject: 'AUTHORIZATION_RELEASE',
          outcome: 'CONFIRMED',
          amount: USD(30_000n),
          ask: { kind: 'RECORDED', amount: USD(30_000n) },
          needsConfirmation: false,
        });
        // asked again under the same operation id: answered from the record, nothing sent
        expect(await run(fake, call)).toMatchObject({ holdAlreadyEnded, answer: null });
        expect(await recorded(call.input.operationId)).toMatchObject({ holdAlreadyEnded });
        expect(fake.sentOperationIds('releaseAuthorization')).toEqual([call.input.operationId]);
      }
    });

    test('two askers at once send it once; a request the provider never took is sent again', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'releaseAuthorization'),
        ended(),
      );
      const call = release();
      expect(await run(fake, call)).toMatchObject({ status: 'NOT_APPLIED', retryable: true });
      const outcomes = await Promise.all([
        callPaymentProvider(db(), fake.providers, call, CONTEXT),
        callPaymentProvider(db(), fake.providers, call, CONTEXT),
      ]);
      expect(outcomes.some((o) => o.kind === 'RESULT' && !o.replayed)).toBe(true);
      expect(fake.scripts.releaseAuthorization.callCount).toBe(2);
      expect(await recorded(call.input.operationId)).toMatchObject({
        status: 'SUCCEEDED',
        holdAlreadyEnded: false,
      });
    });

    test('an unclear release is settled by a read of its hold, which keeps an expired hold apart', async () => {
      for (const [said, kept] of [
        [{ holdAlreadyEnded: true }, true],
        [{}, null],
      ] as const) {
        const fake = createScriptedPaymentProvider();
        fake.scripts.releaseAuthorization.script(
          scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
        );
        const call = release();
        expect((await run(fake, call)).status).toBe('UNKNOWN');
        fake.scripts.getPaymentStatus.script(
          succeed({ found: false }),
          succeed({
            found: true,
            subject: 'AUTHORIZATION_RELEASE',
            status: 'SUCCEEDED',
            providerReference: HOLD,
            amount: USD(30_000n),
            occurredAt: PROVIDER_TIME,
            ...said,
          }),
        );
        const scope = { accountReference: 'acct_1', paymentReference: HOLD };
        const resolve = () =>
          resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT, scope);
        // still held: no proof either way
        expect((await resolve()).kind).toBe('UNRESOLVED');
        expect(await resolve()).toMatchObject({
          kind: 'RESOLVED',
          result: {
            status: 'SUCCEEDED',
            holdAlreadyEnded: kept,
            fact: { needsConfirmation: true },
          },
        });
        expect(fake.sentInputs('getPaymentStatus')[0]).toMatchObject({
          subject: 'AUTHORIZATION_RELEASE',
          operationId: call.input.operationId,
          ...scope,
        });
        expect(fake.scripts.releaseAuthorization.callCount).toBe(1);
      }
    });

    test('a release whose answer was lost is never sent again, also when a repeat is asked for (G-COM-002-9)', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
        ended(),
      );
      const call = release();
      const again = () =>
        callPaymentProvider(db(), fake.providers, call, CONTEXT, { repeatUnclear: true });
      expect((await run(fake, call)).status).toBe('UNKNOWN');
      expect(await again()).toMatchObject({ kind: 'RECONCILE', result: { status: 'UNKNOWN' } });
      // the hold ended with another amount than the recorded one: a person looks, and still no send
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'AUTHORIZATION_RELEASE',
          status: 'SUCCEEDED',
          providerReference: HOLD,
          amount: USD(29_999n),
          occurredAt: PROVIDER_TIME,
        }),
      );
      const { operationId } = call.input;
      expect(
        await resolvePaymentCall(db(), fake.providers, operationId, CONTEXT, {
          accountReference: 'acct_1',
          paymentReference: HOLD,
        }),
      ).toEqual({ kind: 'UNRESOLVED' });
      expect(await again()).toMatchObject({ kind: 'RECONCILE' });

      // the process stopped after the claim: it may have been sent, so the lapsed claim is not taken up
      const stopped = release();
      expect((await claimInTx(fake, stopped)).kind).toBe('DISPATCH');
      await lapse(stopped.input.operationId);
      expect(
        await callPaymentProvider(db(), fake.providers, stopped, CONTEXT, { repeatUnclear: true }),
      ).toMatchObject({ kind: 'RECONCILE' });
      expect(fake.sentOperationIds('releaseAuthorization')).toEqual([operationId]);
    });

    test('its own webhook settles a lost answer as this call; a report with no key never joins it', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
      );
      // a hold no other test names: then exactly one record holds its reference
      const hold = 'acct_1/pi_rel_only';
      const call = release(randomUUID(), hold);
      await run(fake, call);
      // the hold expired by itself: the same reference, no key of Fixora's
      const lapsed = await receive('evt_rel_lapsed', report(null, hold));
      expect(lapsed).toMatchObject({ fact: { ask: { kind: 'HELD' } }, settled: 'NONE' });
      expect(await recorded(call.input.operationId)).toMatchObject({ status: 'UNKNOWN' });
      const own = await receive('evt_rel_own', report(call.input.operationId, hold));
      expect(own).toMatchObject({
        fact: { ask: { kind: 'RECORDED', joinedBy: 'OPERATION_ID' }, needsConfirmation: true },
        settled: 'SETTLED',
      });
      expect(await recorded(call.input.operationId)).toMatchObject({
        status: 'SUCCEEDED',
        holdAlreadyEnded: false,
      });
      // the record names the hold now, and the reference alone still says nothing about which call
      expect(await receive('evt_rel_no_key', report(null, hold))).toMatchObject({
        fact: { ask: { kind: 'HELD' } },
        settled: 'NONE',
      });
    });

    test('news of another hold of the same amount settles nothing: a read, a report, the answer itself', async () => {
      const other = 'acct_1/pi_other_hold';
      const fake = createScriptedPaymentProvider();
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'releaseAuthorization'),
      );
      const call = release();
      const { operationId } = call.input;
      await run(fake, call);
      const read = (providerReference: string, status: 'SUCCEEDED' | 'DECLINED') => {
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'AUTHORIZATION_RELEASE',
            status,
            providerReference,
            amount: status === 'SUCCEEDED' ? USD(30_000n) : null,
            occurredAt: PROVIDER_TIME,
          }),
        );
        return resolvePaymentCall(db(), fake.providers, operationId, CONTEXT, {
          accountReference: 'acct_1',
          paymentReference: providerReference,
        });
      };
      // neither "that hold ended" nor "that hold was charged" says anything about this one
      expect(await read(other, 'SUCCEEDED')).toEqual({ kind: 'UNRESOLVED' });
      expect(await read(other, 'DECLINED')).toEqual({ kind: 'UNRESOLVED' });
      // this release's own key, naming the other hold or none: kept as held, so it reaches a person
      for (const [eventId, named] of [
        ['evt_rel_other', other],
        ['evt_rel_no_hold', null],
      ] as const) {
        expect(await receive(eventId, report(operationId, named))).toMatchObject({
          fact: { ask: { kind: 'HELD' } },
          settled: 'NONE',
        });
      }
      expect(await recorded(operationId)).toMatchObject({ status: 'UNKNOWN' });
      // its own hold still settles it
      expect(await read(HOLD, 'SUCCEEDED')).toMatchObject({
        kind: 'RESOLVED',
        result: { status: 'SUCCEEDED', providerReference: HOLD },
      });

      for (const status of ['SUCCEEDED', 'DECLINED'] as const) {
        fake.scripts.releaseAuthorization.script(ended({ status, providerReference: other }));
        expect(await run(fake, release())).toMatchObject({
          status: 'UNKNOWN',
          code: 'PROVIDER_INVALID_RESPONSE',
        });
      }
    });

    test('its webhook before its answer settles the same call; the answer then agrees', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.releaseAuthorization.script(ended());
      const call = release();
      const claimed = await claimInTx(fake, call);
      if (claimed.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
      const early = await receive('evt_rel_early', report(call.input.operationId));
      expect(early).toMatchObject({ fact: { needsConfirmation: false }, settled: 'SETTLED' });
      const dispatched = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
      const completed = await db().transaction((tx) => completeWithConflict(tx, dispatched));
      expect(completed).toMatchObject({
        applied: false,
        conflict: false,
        result: { status: 'SUCCEEDED', holdAlreadyEnded: false },
      });
    });

    test('a hold already charged is a decline; the database keeps the mark on a succeeded release only', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.releaseAuthorization.script(
        succeed({
          status: 'DECLINED',
          providerReference: HOLD,
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      fake.scripts.capture.script(answer('ch_rel', 100n));
      const declined = release();
      expect((await run(fake, declined)).status).toBe('DECLINED');
      const charged = capture(USD(100n));
      const other = await run(fake, charged);
      expect(other).not.toHaveProperty('holdAlreadyEnded');
      for (const id of [declined.input.operationId, charged.input.operationId]) {
        await expect(
          adm().rows(
            'UPDATE platform.payment_provider_calls SET hold_already_ended = true WHERE operation_id = $1',
            [id],
          ),
        ).rejects.toBeDefined();
      }
    });
  });

  test('second review m3: an answer that disagrees with a settlement received meanwhile is a conflict', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_late', 600n));
    const call = capture(USD(600n));
    const claimed = await claimInTx(fake, call);
    if (claimed.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
    await lapse(call.input.operationId);
    // the webhook settles the lapsed call first, with another reference
    expect(
      (
        await receive(
          'evt_late',
          paymentWebhookData({
            subject: 'CAPTURE',
            outcome: 'CONFIRMED',
            providerReference: 'ch_other',
            amount: USD(600n),
            occurredAt: PROVIDER_TIME,
            operationId: call.input.operationId,
          }),
        )
      ).settled,
    ).toBe('SETTLED');
    const dispatched = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
    const outcome = await db().transaction((tx) => completeWithConflict(tx, dispatched));
    expect(outcome.conflict).toBe(true);
  });

  test('second review m1: callPaymentProvider refuses to run inside a caller transaction', async () => {
    const fake = createScriptedPaymentProvider();
    await expect(
      db().transaction(() => callPaymentProvider(db(), fake.providers, capture(), CONTEXT)),
    ).rejects.toThrow(/inside a caller's transaction/);
    expect(fake.scripts.capture.callCount).toBe(0);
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

  test('third review Maj1: every later fact about a call settled other than by its answer needs a person', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(USD(700n));
    await run(fake, call);
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: 'ch_m1',
        amount: USD(700n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    expect(
      (await resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT)).kind,
    ).toBe('RESOLVED');
    const data = paymentWebhookData({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_m1',
      amount: USD(700n),
      occurredAt: PROVIDER_TIME,
      operationId: call.input.operationId,
    });
    // a webhook after the read settled the call still needs a person
    const afterRead = await receive('evt_m1_a', data);
    expect(afterRead.fact.needsConfirmation).toBe(true);
    expect(afterRead.settled).toBe('NOT_OPEN');
    // a second webhook after a first
    expect((await receive('evt_m1_b', data)).fact.needsConfirmation).toBe(true);
    // a held fact re-joined to such a call takes its need from the row, not from the held fact
    const held = await receive(
      'evt_m1_c',
      paymentWebhookData({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: 're_m1',
        amount: USD(100n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    expect(held.fact).toMatchObject({ ask: { kind: 'HELD' }, needsConfirmation: false });
    fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
    const refund: PaymentCallRequest = {
      operation: 'refund',
      input: { operationId: randomUUID(), captureReference: 'ch_m1', amount: USD(100n) },
    };
    await run(fake, refund);
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'SUCCEEDED',
        providerReference: 're_m1',
        amount: USD(100n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    await resolvePaymentCall(db(), fake.providers, refund.input.operationId, CONTEXT);
    const rejoined = await db().transaction((tx) => rejoinPaymentFact(tx, held.fact));
    expect(rejoined).toMatchObject({ ask: { kind: 'RECORDED' }, needsConfirmation: true });
  });

  test('third review Maj3: the settlement from a recorded event is idempotent, so a sweep can redo it', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(USD(800n));
    await run(fake, call);
    const event = await verifiedPaymentWebhook(
      'evt_m3',
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_m3',
        amount: USD(800n),
        occurredAt: PROVIDER_TIME,
        operationId: call.input.operationId,
      }),
    );
    // the after-commit step was lost: only the fact was recorded
    const { fact } = await db().transaction((tx) => readPaymentWebhook(tx, event, 'scripted'));
    expect((await row(call.input.operationId))?.state).toBe('UNKNOWN');
    expect(await settleFromRecordedEvent(db(), fact)).toBe('SETTLED');
    expect(await settleFromRecordedEvent(db(), fact)).toBe('NOT_OPEN');
    expect(await row(call.input.operationId)).toMatchObject({
      state: 'SUCCEEDED',
      settled_by: 'EVENT',
    });
  });

  test('third review minor 7: a decline without a reference never erases a recorded one', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'authorize'));
    const call: PaymentCallRequest = {
      operation: 'authorize',
      input: {
        operationId: randomUUID(),
        customerReference: 'cus_1',
        paymentMethodReference: 'pm_1',
        amount: USD(900n),
      },
    };
    await run(fake, call);
    await adm().rows(
      "UPDATE platform.payment_provider_calls SET provider_reference = 'pi_kept' WHERE operation_id = $1",
      [call.input.operationId],
    );
    const declined = await receive(
      'evt_m7',
      paymentWebhookData({
        subject: 'AUTHORIZATION',
        outcome: 'DECLINED',
        occurredAt: PROVIDER_TIME,
        operationId: call.input.operationId,
      }),
    );
    expect(declined.settled).toBe('SETTLED');
    expect(await row(call.input.operationId)).toMatchObject({
      state: 'DECLINED',
      provider_reference: 'pi_kept',
    });
  });

  test('third review minor 5: isInsideTransaction is true inside, on a second database too, and false after', async () => {
    const other = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    try {
      expect(isInsideTransaction()).toBe(false);
      const seen = await db().transaction(async () => {
        const inner = await other.transaction(() => Promise.resolve(isInsideTransaction()));
        return [isInsideTransaction(), inner];
      });
      expect(seen).toEqual([true, true]);
      expect(isInsideTransaction()).toBe(false);
    } finally {
      await other.close();
    }
  });

  test('third review minor 2: an unknown answer after a settlement is not a conflict', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(USD(650n));
    const claimed = await claimInTx(fake, call);
    if (claimed.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
    await lapse(call.input.operationId);
    await receive(
      'evt_m2',
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_m2',
        amount: USD(650n),
        occurredAt: PROVIDER_TIME,
        operationId: call.input.operationId,
      }),
    );
    const dispatched = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
    expect((await db().transaction((tx) => completeWithConflict(tx, dispatched))).conflict).toBe(
      false,
    );
  });

  /** A claimed capture whose answer is not in yet: the row stays in flight within its lease. */
  async function inFlightCapture(fake: ScriptedPaymentProvider, amount: bigint) {
    const call = capture(USD(amount));
    const claimed = await claimInTx(fake, call);
    if (claimed.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
    return { call, claim: claimed.claim };
  }
  const early = (
    eventId: string,
    operationId: string,
    outcome: 'CONFIRMED' | 'DECLINED',
    amount: bigint,
  ) =>
    receive(
      eventId,
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome,
        providerReference: `ch_${eventId}`,
        amount: outcome === 'CONFIRMED' ? USD(amount) : null,
        occurredAt: PROVIDER_TIME,
        operationId,
      }),
    );

  test('final check: a webhook during the call, then a timed-out answer: settled by the early event, no person, nothing open', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const { call, claim } = await inFlightCapture(fake, 1_100n);
    const webhook = await early('evt_fc1', call.input.operationId, 'CONFIRMED', 1_100n);
    expect(webhook.fact.needsConfirmation).toBe(false);
    expect(webhook.settled).toBe('SETTLED');
    const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
    const done = await db().transaction((tx) => completeWithConflict(tx, dispatched));
    expect(done.conflict).toBe(false);
    expect(await row(call.input.operationId)).toMatchObject({
      state: 'SUCCEEDED',
      settled_by: 'EARLY_EVENT',
      settled_event_id: 'evt_fc1',
    });
    const back = await db().transaction((tx) => readPaymentCall(tx, call.input.operationId));
    expect(back?.status === 'SUCCEEDED' ? back.fact?.needsConfirmation : undefined).toBe(false);
  });

  test('final check: a declining webhook during the call, then a succeeded answer, is a conflict', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_fc2_answer', 1_200n));
    const { call, claim } = await inFlightCapture(fake, 1_200n);
    expect((await early('evt_fc2', call.input.operationId, 'DECLINED', 1_200n)).settled).toBe(
      'SETTLED',
    );
    const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
    expect((await db().transaction((tx) => completeWithConflict(tx, dispatched))).conflict).toBe(
      true,
    );
  });

  test('final check: a confirming webhook during the call, then the same answer, is no conflict', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_evt_fc3', 1_300n));
    const { call, claim } = await inFlightCapture(fake, 1_300n);
    expect((await early('evt_fc3', call.input.operationId, 'CONFIRMED', 1_300n)).settled).toBe(
      'SETTLED',
    );
    const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
    expect((await db().transaction((tx) => completeWithConflict(tx, dispatched))).conflict).toBe(
      false,
    );
  });

  test.each([
    // the event's outcome, the answer's reference and amount against it, whether they disagree
    ['the same reference, no amount', 'CONFIRMED', '', null, false],
    ['the same reference and amount', 'CONFIRMED', '', 0n, false],
    ['the same reference, an amount after a report without one', 'DECLINED', '', 0n, false],
    ['another reference', 'CONFIRMED', '_other', null, true],
    ['another reference after a decline', 'DECLINED', '_other', null, true],
    ['another amount', 'CONFIRMED', '', 1n, true],
  ] as const)(
    'FIX-COM-002 Part 14: a pending answer after a settlement, %s',
    async (_name, outcome, suffix, over, conflict) => {
      const event = `evt_p14_${randomUUID().slice(0, 8)}`;
      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(
        succeed({
          status: 'PENDING',
          providerReference: `ch_${event}${suffix}`,
          amount: over === null ? null : USD(1_310n + over),
          occurredAt: PROVIDER_TIME,
        }),
      );
      const { call, claim } = await inFlightCapture(fake, 1_310n);
      expect((await early(event, call.input.operationId, outcome, 1_310n)).settled).toBe('SETTLED');
      const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
      const done = await db().transaction((tx) => completeWithConflict(tx, dispatched));
      expect(done.conflict).toBe(conflict);
      // the event's result stands on the record
      expect(done.result.status).toBe(outcome === 'CONFIRMED' ? 'SUCCEEDED' : 'DECLINED');
    },
  );

  describe('G-COM-002-14: whether a call answered for itself', () => {
    const standing = (operationId: string) =>
      db().transaction((tx) => readPaymentCallStanding(tx, operationId));
    const settledRow = async (operationId: string) =>
      (
        await adm().rows<Record<string, unknown>>(
          'SELECT state, attempt, provider_reference, provider_occurred_at, settled_by, settled_event_source, settled_event_id FROM platform.payment_provider_calls WHERE operation_id = $1',
          [operationId],
        )
      )[0];
    /** A capture on its way, settled early by a report, then answered by `result`. */
    async function reported(
      outcome: 'CONFIRMED' | 'DECLINED',
      result: (
        reference: string,
      ) => Parameters<ScriptedPaymentProvider['scripts']['capture']['script']>[0],
    ) {
      const event = `evt_own_${randomUUID().slice(0, 8)}`;
      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(result(`ch_${event}`));
      const { call, claim } = await inFlightCapture(fake, 1_500n);
      const { operationId } = call.input;
      expect((await early(event, operationId, outcome, 1_500n)).settled).toBe('SETTLED');
      const before = await settledRow(operationId);
      expect(before).toMatchObject({ settled_by: 'EARLY_EVENT', settled_event_id: event });
      expect(await standing(operationId)).toMatchObject({ ownAnswer: null, answerExpected: true });
      const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
      const complete = () => db().transaction((tx) => completeWithConflict(tx, dispatched));
      const done = await complete();
      return { operationId, before, done, complete, after: await settledRow(operationId) };
    }
    const money = (
      status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
      providerReference: string | null,
      amount: bigint | null,
    ) =>
      succeed({
        status,
        providerReference,
        amount: amount === null ? null : USD(amount),
        occurredAt: new Date(PROVIDER_TIME.getTime() + 5_000),
      }) as never;

    test.each([
      ['declined', 'DECLINED', (ref: string) => money('DECLINED', ref, null)],
      ['declined, naming nothing', 'DECLINED', () => money('DECLINED', null, null)],
      ['succeeded', 'CONFIRMED', (ref: string) => money('SUCCEEDED', ref, 1_500n)],
    ] as const)(
      'an early report, then the same answer (%s): the call answered for itself; only how it was settled changes',
      async (_name, outcome, result) => {
        const { operationId, before, done, complete, after } = await reported(outcome, result);
        expect(done.conflict).toBe(false);
        expect(after).toEqual({
          ...before,
          settled_by: 'ANSWER',
          settled_event_source: null,
          settled_event_id: null,
        });
        expect(await standing(operationId)).toMatchObject({
          ownAnswer: outcome === 'CONFIRMED' ? 'SUCCEEDED' : 'DECLINED',
          answerExpected: false,
        });
        const back = await db().transaction((tx) => readPaymentCall(tx, operationId));
        expect(back).toEqual(done.result);
        // the completion is tried again after an unknown commit: nothing changes
        const again = await complete();
        expect(again).toEqual(done);
        expect(await settledRow(operationId)).toEqual(after);
      },
    );

    test.each([
      ['succeeded instead', 'DECLINED', (ref: string) => money('SUCCEEDED', ref, 1_500n), true],
      [
        'declined another payment',
        'DECLINED',
        (ref: string) => money('DECLINED', `${ref}_other`, null),
        true,
      ],
      ['pending', 'DECLINED', (ref: string) => money('PENDING', ref, null), false],
      ['unknown', 'DECLINED', () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'), false],
      ['not taken', 'DECLINED', () => scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'), true],
    ] as const)(
      'an early report, then an answer that does not say the same (%s): the report still settles it',
      async (name, outcome, result, conflict) => {
        const { operationId, before, done, after } = await reported(outcome, result as never);
        expect(done.conflict).toBe(conflict);
        expect(after).toEqual(before);
        // G-COM-002-13: the kept answer says that the call has answered; an unknown outcome keeps none
        expect(await standing(operationId)).toMatchObject({
          ownAnswer: null,
          answerExpected: name === 'unknown',
        });
        await lapse(operationId);
        expect(await standing(operationId)).toMatchObject({
          ownAnswer: null,
          answerExpected: false,
        });
      },
    );

    test('a call never claimed, in flight, past its lease, and answered', async () => {
      const fake = createScriptedPaymentProvider();
      expect(await standing(randomUUID())).toBeUndefined();
      const { call } = await inFlightCapture(fake, 1_510n);
      const waiting = await standing(call.input.operationId);
      expect(waiting).toMatchObject({ ownAnswer: null, answerExpected: true });
      expect(waiting?.answerPossibleUntil.getTime()).toBeGreaterThan(Date.now());
      await lapse(call.input.operationId);
      expect(await standing(call.input.operationId)).toMatchObject({
        ownAnswer: null,
        answerExpected: false,
      });
      for (const [script, ownAnswer] of [
        [money('SUCCEEDED', 'ch_own', 1_520n), 'SUCCEEDED'],
        [money('DECLINED', null, null), 'DECLINED'],
        [money('PENDING', 'ch_own_pending', null), 'PENDING'],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'), 'NOT_APPLIED'],
        [scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'), null],
      ] as const) {
        const asked = capture(USD(1_520n));
        fake.scripts.capture.script(script);
        await run(fake, asked);
        expect(await standing(asked.input.operationId)).toMatchObject({
          ownAnswer,
          answerExpected: false,
        });
      }
    });

    test('a lost call settled by a later report or by a read has not answered for itself', async () => {
      const fake = createScriptedPaymentProvider();
      for (const how of ['EVENT', 'READ'] as const) {
        const call = capture(USD(1_530n));
        const { operationId } = call.input;
        fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
        await run(fake, call);
        if (how === 'EVENT')
          await early(`evt_own_late_${operationId}`, operationId, 'DECLINED', 1n);
        else {
          fake.scripts.getPaymentStatus.script(
            succeed({
              found: true,
              subject: 'CAPTURE',
              status: 'DECLINED',
              providerReference: 'ch_own_read',
              amount: null,
              occurredAt: PROVIDER_TIME,
            }),
          );
          await resolvePaymentCall(db(), fake.providers, operationId, CONTEXT);
        }
        expect(await row(operationId)).toMatchObject({ state: 'DECLINED', settled_by: how });
        // it ended unknown before: nobody waits for the rest of the lease, and a check made from now on
        // counts
        const said = await standing(operationId);
        expect(said).toMatchObject({ ownAnswer: null, answerExpected: false });
        expect(said?.answerPossibleUntil.getTime()).toBeLessThan(Date.now() + 60_000);
      }
    });

    test('a call past its lease that a report settled: its answer was possible to the end of the lease only', async () => {
      const fake = createScriptedPaymentProvider();
      const { call } = await inFlightCapture(fake, 1_536n);
      const { operationId } = call.input;
      await lapse(operationId);
      const lapsed = await standing(operationId);
      await early(`evt_own_lapsed_${operationId}`, operationId, 'DECLINED', 1n);
      expect(await row(operationId)).toMatchObject({ state: 'DECLINED' });
      expect(await standing(operationId)).toEqual(lapsed);
    });

    test('the answer of an earlier attempt never speaks for the latest one', async () => {
      const event = `evt_own_attempt_${randomUUID().slice(0, 8)}`;
      const fake = createScriptedPaymentProvider();
      const { call, claim } = await inFlightCapture(fake, 1_537n);
      const { operationId } = call.input;
      // the first attempt's answer is held back while its row says it was not taken
      fake.scripts.capture.script(money('DECLINED', `ch_${event}`, null));
      const stray = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
      await adm().rows(
        "UPDATE platform.payment_provider_calls SET state = 'NOT_APPLIED', failure_code = 'PROVIDER_UNAVAILABLE' WHERE operation_id = $1",
        [operationId],
      );
      const second = await claimInTx(fake, call);
      if (second.kind !== 'DISPATCH') throw new Error('expected DISPATCH');
      await early(event, operationId, 'DECLINED', 1_537n);
      const before = await settledRow(operationId);
      expect(before).toMatchObject({ attempt: 2, settled_by: 'EARLY_EVENT' });
      await db().transaction((tx) => completeWithConflict(tx, stray));
      expect(await settledRow(operationId)).toEqual(before);
      expect(await standing(operationId)).toMatchObject({ ownAnswer: null, answerExpected: true });
      // the second attempt's own answer does
      fake.scripts.capture.script(money('DECLINED', `ch_${event}`, null));
      const own = await dispatchPaymentCall(fake.providers, second.claim, CONTEXT);
      await db().transaction((tx) => completeWithConflict(tx, own));
      expect(await standing(operationId)).toMatchObject({ ownAnswer: 'DECLINED', attempts: 2 });
    });

    test('a read settled a lost call, then its late answer agrees: it stays settled by the read, which needs a person', async () => {
      const fake = createScriptedPaymentProvider();
      const { call, claim } = await inFlightCapture(fake, 1_535n);
      const { operationId } = call.input;
      await lapse(operationId);
      const lapsed = await standing(operationId);
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'CAPTURE',
          status: 'DECLINED',
          providerReference: 'ch_own_late',
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      await resolvePaymentCall(db(), fake.providers, operationId, CONTEXT);
      const before = await settledRow(operationId);
      expect(before).toMatchObject({ settled_by: 'READ' });
      // its answer was possible to the end of its lease, not until somebody asked
      expect(await standing(operationId)).toEqual({ ...lapsed, settledAfterLoss: true });
      fake.scripts.capture.script(money('DECLINED', 'ch_own_late', null));
      const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
      const done = await db().transaction((tx) => completeWithConflict(tx, dispatched));
      expect(done.conflict).toBe(false);
      expect(await settledRow(operationId)).toEqual(before);
      expect((await standing(operationId))?.ownAnswer).toBeNull();
    });

    test('a call tried again counts its attempts; its own answer is that of the latest', async () => {
      const fake = createScriptedPaymentProvider();
      const asked = capture(USD(1_538n));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
      await run(fake, asked);
      expect(await standing(asked.input.operationId)).toMatchObject({
        ownAnswer: 'NOT_APPLIED',
        attempts: 1,
      });
      fake.scripts.capture.script(money('DECLINED', null, null));
      await run(fake, asked);
      expect(await standing(asked.input.operationId)).toMatchObject({
        ownAnswer: 'DECLINED',
        attempts: 2,
      });
    });

    test('it is one plain read: it runs in the claim, and refuses a malformed id', async () => {
      const fake = createScriptedPaymentProvider();
      const first = capture(USD(1_540n));
      fake.scripts.capture.script(money('DECLINED', null, null));
      await run(fake, first);
      const second = capture(USD(1_540n));
      fake.scripts.capture.script(money('DECLINED', null, null));
      let seen: unknown;
      await callPaymentProvider(db(), fake.providers, second, CONTEXT, {
        beforeSend: async (tx) => {
          seen = await readPaymentCallStanding(tx, first.input.operationId);
        },
      });
      expect(seen).toMatchObject({ ownAnswer: 'DECLINED' });
      await expect(standing('NOT-A-UUID')).rejects.toThrow('must be a lower-case uuid');
    });
  });

  test('final check: a webhook for a call whose answer was already lost still needs a person', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(USD(1_400n));
    await run(fake, call);
    const late = await early('evt_fc4', call.input.operationId, 'CONFIRMED', 1_400n);
    expect(late.fact.needsConfirmation).toBe(true);
    expect(await row(call.input.operationId)).toMatchObject({ settled_by: 'EVENT' });
  });

  describe('G-COM-002-10: a person asks about a payout never reported on (ADR-0019 PC-5, 2026-12-24)', () => {
    const ASKED = 8_700n;
    /** A payout the provider accepted as pending, under a reference of its own. */
    async function pendingPayout(fake: ScriptedPaymentProvider) {
      const reference = `po_${randomUUID().slice(0, 8)}`;
      const operationId = randomUUID();
      fake.scripts.createPayout.script(
        succeed({
          status: 'PENDING',
          providerReference: reference,
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      await run(fake, {
        operation: 'createPayout',
        input: { operationId, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      return { operationId, reference };
    }
    const shows = (
      status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
      providerReference: string,
      minor: bigint | null,
    ) =>
      succeed({
        found: true,
        subject: 'PAYOUT_RELEASE',
        status,
        providerReference,
        amount: minor === null ? null : USD(minor),
        occurredAt: PROVIDER_TIME,
      });
    const ask = (fake: ScriptedPaymentProvider, operationId: string) =>
      readSilentPayout(db(), fake.providers, operationId, CONTEXT);
    const latest = (operationId: string) =>
      db().transaction((tx) => latestSilentPayoutRead(tx, operationId));

    test.each([
      ['paid', 'SUCCEEDED', 'PAID', 'CONFIRMED'],
      ['failed or canceled', 'DECLINED', 'FAILED', 'DECLINED'],
    ] as const)(
      'a payout the provider shows %s is kept as a finding for a person; the call stays pending',
      async (_name, status, finding, outcome) => {
        const fake = createScriptedPaymentProvider();
        const { operationId, reference } = await pendingPayout(fake);
        const before = await row(operationId);
        expect(await latest(operationId)).toBeUndefined();
        fake.scripts.getPayoutStatus.script(shows(status, reference, ASKED));
        expect(await ask(fake, operationId)).toEqual({
          kind: 'READ',
          finding,
          failureCode: null,
          shownNotFailed: finding === 'PAID',
        });
        const read = await latest(operationId);
        expect(read?.finding).toBe(finding);
        expect(isPaymentProviderFact(read?.fact)).toBe(true);
        expect(read?.fact).toMatchObject({
          subject: 'PAYOUT_PAID',
          outcome,
          providerReference: reference,
          amount: USD(ASKED),
          ask: { kind: 'RECORDED', operationId, amount: USD(ASKED) },
          origin: { kind: 'PROVIDER_READ', operationId },
          needsConfirmation: true,
        });
        expect(await row(operationId)).toEqual(before);
        expect(fake.sentOperationIds('createPayout')).toEqual([operationId]);
      },
    );

    test('an answer that is not exactly that payout counts for nothing, and replaces an earlier finding', async () => {
      const fake = createScriptedPaymentProvider();
      const { operationId, reference } = await pendingPayout(fake);
      const answers = [
        shows('PENDING', reference, ASKED),
        shows('SUCCEEDED', reference, null),
        shows('SUCCEEDED', reference, ASKED + 1n),
        shows('DECLINED', reference, null),
        shows('DECLINED', reference, ASKED - 1n),
        shows('SUCCEEDED', `${reference}x`, ASKED),
        succeed({ found: false as const }),
      ];
      for (const answered of answers) {
        fake.scripts.getPayoutStatus.script(shows('SUCCEEDED', reference, ASKED), answered);
        expect(await ask(fake, operationId)).toMatchObject({ finding: 'PAID' });
        expect(await ask(fake, operationId)).toMatchObject({ kind: 'READ', finding: 'NOTHING' });
        expect(await latest(operationId)).toMatchObject({ finding: 'NOTHING', fact: null });
      }
      fake.scripts.getPayoutStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus'));
      expect(await ask(fake, operationId)).toEqual({
        kind: 'READ',
        finding: 'NOTHING',
        failureCode: 'PROVIDER_UNAVAILABLE',
        shownNotFailed: false,
      });
    });

    test('the read that started last is the latest, even when an older one is written after it', async () => {
      const fake = createScriptedPaymentProvider();
      const { operationId, reference } = await pendingPayout(fake);
      fake.scripts.getPayoutStatus.script(shows('DECLINED', reference, ASKED));
      await ask(fake, operationId);
      await db().transaction((tx) =>
        tx.query(
          `INSERT INTO platform.payment_payout_reads
             (operation_id, finding, provider_occurred_at, started_at, started_no)
           VALUES ($1, 'PAID', now(), now() - interval '1 minute', 1)`,
          [operationId],
        ),
      );
      expect(await latest(operationId)).toMatchObject({ finding: 'FAILED' });
    });

    test('only a payout call the provider accepted is read, outside any transaction, and the reads are append only', async () => {
      const fake = createScriptedPaymentProvider();
      expect(await ask(fake, randomUUID())).toEqual({ kind: 'NOT_ACCEPTED' });
      fake.scripts.capture.script(
        succeed({
          status: 'PENDING',
          providerReference: 'ch_pending',
          amount: null,
          occurredAt: PROVIDER_TIME,
        }),
      );
      const held = capture();
      await run(fake, held);
      expect(await ask(fake, held.input.operationId)).toEqual({ kind: 'NOT_ACCEPTED' });
      fake.scripts.createPayout.script(answer('po_done', ASKED));
      const done = randomUUID();
      await run(fake, {
        operation: 'createPayout',
        input: { operationId: done, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      expect(fake.scripts.getPayoutStatus.callCount).toBe(0);
      // review M1: an accepted payout whose call is settled is read too, by its reference
      fake.scripts.getPayoutStatus.script(shows('SUCCEEDED', 'po_done', ASKED));
      expect(await ask(fake, done)).toMatchObject({ kind: 'READ', finding: 'PAID' });
      expect(await row(done)).toMatchObject({ state: 'SUCCEEDED', settled_by: 'ANSWER' });
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'createPayout'));
      const lost = randomUUID();
      await run(fake, {
        operation: 'createPayout',
        input: { operationId: lost, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      expect(await ask(fake, lost)).toEqual({ kind: 'NOT_ACCEPTED' });

      const { operationId, reference } = await pendingPayout(fake);
      await expect(db().transaction(() => ask(fake, operationId))).rejects.toThrow(/transaction/);
      fake.scripts.getPayoutStatus.script(shows('SUCCEEDED', reference, ASKED));
      await ask(fake, operationId);
      for (const sql of [
        "UPDATE platform.payment_payout_reads SET finding = 'FAILED' WHERE operation_id = $1",
        'DELETE FROM platform.payment_payout_reads WHERE operation_id = $1',
      ]) {
        await expect(db().transaction((tx) => tx.query(sql, [operationId]))).rejects.toThrow();
      }
      expect(await latest(operationId)).toMatchObject({ finding: 'PAID' });
    });

    test('a stuck payout (G-COM-005-9): every reference is asked about and kept with the finding; one without references, inside a transaction or of another call is refused', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_REJECTED, 'createPayout'));
      const operationId = randomUUID();
      await run(fake, {
        operation: 'createPayout',
        input: { operationId, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      const before = await row(operationId);
      const stuck = (references: readonly string[], id = operationId) =>
        readStuckPayout(
          db(),
          fake.providers,
          id,
          { references, reports: 2, undeclined: 1 },
          CONTEXT,
        );
      fake.scripts.getPayoutStatus.script(
        shows('DECLINED', 'po_a', ASKED),
        shows('SUCCEEDED', 'po_b', ASKED),
      );
      expect(await stuck(['po_a', 'po_b', 'po_a'])).toEqual({
        kind: 'READ',
        finding: 'PAID',
        failureCode: null,
        shownNotFailed: true,
      });
      const read = await latest(operationId);
      expect(read).toMatchObject({
        finding: 'PAID',
        basis: { references: ['po_a', 'po_b'], reports: 2, undeclined: 1 },
        fact: { providerReference: 'po_b', outcome: 'CONFIRMED', needsConfirmation: true },
      });
      fake.scripts.getPayoutStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus'));
      expect(await stuck(['po_a'])).toMatchObject({
        finding: 'NOTHING',
        failureCode: 'PROVIDER_UNAVAILABLE',
      });
      expect(await latest(operationId)).toMatchObject({ finding: 'NOTHING', fact: null });
      expect(await row(operationId)).toEqual(before);

      await expect(stuck([])).rejects.toThrow(TypeError);
      await expect(db().transaction(() => stuck(['po_a']))).rejects.toThrow(/transaction/);
      expect(await stuck(['po_a'], randomUUID())).toEqual({ kind: 'NOT_ACCEPTED' });
      // the table refuses a finding about a payout that was not asked about
      await expect(
        db().transaction((tx) =>
          tx.query(
            `INSERT INTO platform.payment_payout_reads (operation_id, finding, provider_occurred_at,
               started_at, asked_references, reports_seen, undeclined_reports_seen, provider_reference, shown_not_failed)
             VALUES ($1, 'PAID', now(), now(), '{po_a}', 0, 0, 'po_z', true)`,
            [operationId],
          ),
        ),
      ).rejects.toMatchObject({ code: 'DATABASE_CONSTRAINT_VIOLATION' });
    });

    test('G-COM-005-39: a payout read as failed before the clock was set back does not outlive a newer look', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      const operationId = randomUUID();
      await run(fake, {
        operation: 'createPayout',
        input: { operationId, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      const look = async (status: 'SUCCEEDED' | 'DECLINED') => {
        fake.scripts.getPayoutStatus.script(shows(status, 'po_a', ASKED));
        await readStuckPayout(
          db(),
          fake.providers,
          operationId,
          { references: ['po_a'], reports: 1, undeclined: 0 },
          CONTEXT,
        );
      };
      const failure = () => db().transaction((tx) => latestPayoutFailureRead(tx, operationId));
      await look('DECLINED');
      expect(await failure()).toMatchObject({ contradicted: false });
      await clockWasAhead('payment_payout_reads', operationId);
      await look('SUCCEEDED');
      expect(await latest(operationId)).toMatchObject({ finding: 'PAID' });
      expect(await failure()).toMatchObject({ contradicted: true });
    });

    test('G-COM-005-39: a payout read by the version before the counter during a deploy ends the read before it, and proves nothing itself', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      const operationId = randomUUID();
      await run(fake, {
        operation: 'createPayout',
        input: { operationId, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      const look = async (status: 'SUCCEEDED' | 'DECLINED', byOldVersion = false) => {
        fake.scripts.getPayoutStatus.script(shows(status, 'po_a', ASKED));
        const basis = { references: ['po_a'], reports: 1, undeclined: 0 };
        await readStuckPayout(db(), fake.providers, operationId, basis, CONTEXT);
        if (byOldVersion) await forgetStart(operationId);
      };
      const failure = () => db().transaction((tx) => latestPayoutFailureRead(tx, operationId));
      await look('DECLINED');
      await look('SUCCEEDED', true);
      expect(await latest(operationId)).toMatchObject({ finding: 'NOTHING', fact: null });
      expect(await failure()).toMatchObject({ contradicted: true });
      // the other way round it ends the finding too, and is no proof that the payout failed
      await look('SUCCEEDED');
      await look('DECLINED', true);
      expect(await latest(operationId)).toMatchObject({ finding: 'NOTHING', fact: null });
      expect(await failure()).toMatchObject({ contradicted: true });
      await look('DECLINED');
      expect(await latest(operationId)).toMatchObject({ finding: 'FAILED' });
      expect(await failure()).toMatchObject({ contradicted: false });
    });

    test('the whole payout list of the account (G-COM-005-19): what it proves about one request, and what it does not', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.createPayout.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'createPayout'));
      const operationId = randomUUID();
      await run(fake, {
        operation: 'createPayout',
        input: { operationId, payeeReference: 'acct_1', amount: USD(ASKED) },
      });
      const before = await row(operationId);
      type Status = 'SUCCEEDED' | 'PENDING' | 'DECLINED';
      const one = (
        providerReference: string,
        status: Status,
        named: string | null = operationId,
        amount: bigint | null = ASKED,
      ) => ({
        providerReference,
        status,
        operationId: named,
        amount: amount === null ? null : USD(amount),
        occurredAt: PROVIDER_TIME,
      });
      const account = { payeeReference: 'acct_1', notBefore: PROVIDER_TIME };
      const kept: string[] = [];
      const list = async (
        payouts: readonly ReturnType<typeof one>[] | null,
        references: readonly string[] = [],
      ) => {
        fake.scripts.listPayouts.script(
          succeed(payouts === null ? { complete: false } : { complete: true, payouts }),
        );
        const read = await readPayoutByList(
          db(),
          fake.providers,
          operationId,
          { references, reports: 2, undeclined: 1, listedAttempts: 1 },
          account,
          CONTEXT,
          (_tx, { finding, paidReference }) => {
            kept.push(`${finding} ${String(paidReference)}`);
            return Promise.resolve();
          },
        );
        return read.kind === 'READ' ? `${read.finding} ${String(read.shownNotFailed)}` : read.kind;
      };
      const strange = (status: Status, amount = ASKED) => one('po_x', status, null, amount);

      // too soon after the last attempt: one whose answer was lost may still make a payout
      expect(await list([one('po_b', 'SUCCEEDED'), one('po_a', 'DECLINED')])).toBe('NOTHING true');
      expect(await list([one('po_a', 'DECLINED')])).toBe('NOTHING false');
      const early = await latest(operationId);
      expect(early).toMatchObject({ finding: 'NOTHING', fact: null });
      expect(early?.tooEarlyUntil?.getTime()).toBeGreaterThan(early?.readAt.getTime() ?? Infinity);
      expect(await row(operationId)).toEqual(before);
      kept.length = 0;
      await db().transaction((tx) => setTestPaymentCall(tx, operationId, 'LONG_AGO'));
      const aged = await row(operationId);

      // found by the request's id, although nobody named it
      expect(await list([one('po_b', 'SUCCEEDED'), one('po_a', 'DECLINED')])).toBe('PAID true');
      expect(kept).toEqual(['PAID po_b']);
      expect(await latest(operationId)).toMatchObject({
        finding: 'PAID',
        basis: { references: ['po_a', 'po_b'], reports: 2, undeclined: 1, listedAttempts: 1 },
        fact: { providerReference: 'po_b', outcome: 'CONFIRMED', needsConfirmation: true },
      });
      expect(await list([one('po_a', 'DECLINED'), one('po_b', 'DECLINED')])).toBe('FAILED false');
      // named for the request by a report, while the payout's own data says nothing
      expect(await list([one('po_a', 'SUCCEEDED', null)], ['po_a'])).toBe('PAID true');
      // or names another request: nobody can say whose it is, whatever the others show
      const other = randomUUID();
      expect(await list([one('po_a', 'DECLINED', other)], ['po_a'])).toBe('NOTHING false');
      expect(
        await list([one('po_a', 'DECLINED'), one('po_b', 'SUCCEEDED', other)], ['po_a', 'po_b']),
      ).toBe('NOTHING true');

      // no proof: a list half read, no payout of the request, a named one missing, one still under way,
      // two that were paid, and a payment of another amount
      expect(await list(null, ['po_a'])).toBe('NOTHING false');
      expect(await list([])).toBe('NOTHING false');
      expect(await latest(operationId)).toMatchObject({
        finding: 'NOTHING',
        fact: null,
        basis: { references: [], listedAttempts: 1 },
      });
      expect(await list([one('po_b', 'DECLINED')], ['po_a'])).toBe('NOTHING false');
      expect(await list([one('po_a', 'DECLINED'), one('po_b', 'PENDING')])).toBe('NOTHING true');
      expect(await list([one('po_a', 'SUCCEEDED'), one('po_b', 'SUCCEEDED')])).toBe('NOTHING true');
      expect(await list([one('po_a', 'SUCCEEDED', operationId, 1n)])).toBe('NOTHING true');
      expect(await list([one('po_a', 'SUCCEEDED', operationId, null)])).toBe('NOTHING true');

      // a payout of the same amount that names no request may be this one, unless it failed
      const failed = one('po_a', 'DECLINED');
      expect(await list([failed, strange('SUCCEEDED')])).toBe('NOTHING false');
      expect(await list([failed, strange('PENDING')])).toBe('NOTHING false');
      expect(await list([one('po_a', 'SUCCEEDED'), strange('SUCCEEDED')])).toBe('NOTHING true');
      expect(await list([failed, strange('DECLINED')])).toBe('FAILED false');
      // of another amount: it settles nothing by itself, and the read keeps how many there are
      expect(await list([failed, strange('SUCCEEDED', ASKED + 1n)])).toBe('FAILED false');
      expect(await latest(operationId)).toMatchObject({ finding: 'FAILED', unnamedPayouts: 1 });
      const another = { ...strange('PENDING', 2n), providerReference: 'po_z' };
      expect(
        await list([one('po_a', 'SUCCEEDED'), strange('SUCCEEDED', ASKED + 1n), another]),
      ).toBe('PAID true');
      expect(await latest(operationId)).toMatchObject({ finding: 'PAID', unnamedPayouts: 2 });
      expect(await list([one('po_a', 'SUCCEEDED', null)], ['po_a'])).toBe('PAID true');
      expect(await latest(operationId)).toMatchObject({ unnamedPayouts: 0 });
      expect(await list(null)).toBe('NOTHING false');
      expect(await latest(operationId)).toMatchObject({
        unnamedPayouts: null,
        tooEarlyUntil: null,
      });
      // one of another Fixora request is not
      expect(await list([failed, one('po_y', 'SUCCEEDED', randomUUID())])).toBe('FAILED false');

      fake.scripts.listPayouts.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listPayouts'));
      const ask = (id = operationId, listedAttempts = 1) =>
        readPayoutByList(
          db(),
          fake.providers,
          id,
          { references: [], reports: 0, undeclined: 0, listedAttempts },
          account,
          CONTEXT,
        );
      expect(await ask()).toMatchObject({
        finding: 'NOTHING',
        failureCode: 'PROVIDER_UNAVAILABLE',
      });
      expect(await row(operationId)).toEqual(aged);
      expect(await ask(randomUUID())).toEqual({ kind: 'NOT_ACCEPTED' });
      await expect(ask(operationId, 0)).rejects.toThrow(TypeError);
      await expect(db().transaction(() => ask())).rejects.toThrow(/transaction/);
      // the table refuses an empty list from a read of named payouts, and one that found something
      const insert = (finding: string, attempts: number | null) =>
        db().transaction((tx) =>
          tx.query(
            `INSERT INTO platform.payment_payout_reads (operation_id, finding, provider_occurred_at,
               started_at, asked_references, reports_seen, undeclined_reports_seen, shown_not_failed, attempts_listed)
             VALUES ($1, $2, CASE WHEN $2 = 'NOTHING' THEN NULL ELSE now() END, now(), '{}', 0, 0, false, $3)`,
            [operationId, finding, attempts],
          ),
        );
      const refused = { code: 'DATABASE_CONSTRAINT_VIOLATION' };
      await expect(insert('NOTHING', null)).rejects.toMatchObject(refused);
      await expect(insert('FAILED', 2)).rejects.toMatchObject(refused);
      await insert('NOTHING', 2);
    });

    test('the table refuses a payout reference that is not one word of 1 to 255 plain characters without an at sign (G-COM-005-9)', async () => {
      const { operationId } = await pendingPayout(createScriptedPaymentProvider());
      const insert = (references: readonly string[], shown: string | null) =>
        db().transaction((tx) =>
          tx.query(
            `INSERT INTO platform.payment_payout_reads (operation_id, finding, provider_occurred_at,
               started_at, asked_references, reports_seen, undeclined_reports_seen, provider_reference, shown_not_failed)
             VALUES ($1, $2, CASE WHEN $4::text IS NULL THEN NULL ELSE now() END, now(), $3::text[], 0, 0, $4, $5)`,
            [operationId, shown === null ? 'NOTHING' : 'PAID', references, shown, shown !== null],
          ),
        );
      const refused = { code: 'DATABASE_CONSTRAINT_VIOLATION' };
      for (const wrong of [
        '',
        ' ',
        'Ana called us',
        'po_a ',
        'po\na',
        'po_\u00e9',
        'ana@example.test',
        'x'.repeat(256),
      ]) {
        for (const references of [[wrong], ['po_a', wrong], [wrong, 'po_a']]) {
          await expect(insert(references, null), JSON.stringify(references)).rejects.toMatchObject(
            refused,
          );
        }
        await expect(insert([wrong], wrong), JSON.stringify(wrong)).rejects.toMatchObject(refused);
      }
      const longest = 'x'.repeat(255);
      await insert(['acct_1/po_a', longest], null);
      await insert([longest, 'acct_1/po_a'], 'acct_1/po_a');
    });

    test('the finding that every payout failed (G-COM-005-9) outlives a later read that found nothing, and is contradicted by one that showed a payout pending or paid', async () => {
      const refused = async () => {
        const fake = createScriptedPaymentProvider();
        fake.scripts.createPayout.script(scriptedFailure(PROVIDER_REJECTED, 'createPayout'));
        const operationId = randomUUID();
        await run(fake, {
          operation: 'createPayout',
          input: { operationId, payeeReference: 'acct_1', amount: USD(ASKED) },
        });
        return { operationId, fake };
      };
      const failure = (operationId: string) =>
        db().transaction((tx) => latestPayoutFailureRead(tx, operationId));
      for (const [late, contradicted] of [
        [succeed({ found: false }), false],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus'), false],
        [shows('PENDING', 'po_a', ASKED), true],
        [shows('SUCCEEDED', 'po_a', ASKED), true],
        [shows('SUCCEEDED', 'po_a', ASKED - 1n), true],
      ] as const) {
        const { operationId, fake } = await refused();
        const read = () =>
          readStuckPayout(
            db(),
            fake.providers,
            operationId,
            { references: ['po_a'], reports: 2, undeclined: 1 },
            CONTEXT,
          );
        // one that showed it pending BEFORE the finding contradicts nothing
        fake.scripts.getPayoutStatus.script(shows('PENDING', 'po_a', ASKED));
        await read();
        expect(await failure(operationId)).toBeUndefined();
        fake.scripts.getPayoutStatus.script(shows('DECLINED', 'po_a', ASKED));
        await read();
        const basis = { references: ['po_a'], reports: 2, undeclined: 1, listedAttempts: null };
        expect(await failure(operationId)).toEqual({
          id: expect.any(String) as string,
          basis,
          contradicted: false,
        });
        fake.scripts.getPayoutStatus.script(late);
        expect(await read()).toMatchObject({ shownNotFailed: contradicted });
        expect(await failure(operationId)).toEqual({
          id: expect.any(String) as string,
          basis,
          contradicted,
        });
      }
      await expect(failure('nope')).rejects.toThrow(TypeError);
    });
  });

  describe('G-COM-002-13: the provider\u2019s own answer is kept until the domain compared it', () => {
    const LATER = () => new Date(Date.now() + 3_600_000);
    const inTx = <T>(work: (tx: Transaction) => Promise<T>) => db().transaction(work);
    const answers = (operationId: string) =>
      adm().rows<{
        attempt: number;
        state: string;
        conflict: boolean;
        reference: string | null;
        carried_over: boolean;
        compared: boolean;
      }>(
        'SELECT attempt, state, conflict, provider_reference AS reference, carried_over, compared_at IS NOT NULL AS compared FROM platform.payment_call_answers WHERE operation_id = $1 ORDER BY attempt',
        [operationId],
      );
    /** A capture reported declined, then answered as made. */
    async function contradicted(amount = 1_200n) {
      const fake = createScriptedPaymentProvider();
      const event = `evt_g13_${randomUUID().slice(0, 8)}`;
      fake.scripts.capture.script(answer(`ch_${event}`, amount));
      const { call, claim } = await inFlightCapture(fake, amount);
      const operationId = call.input.operationId;
      expect((await early(event, operationId, 'DECLINED', amount)).settled).toBe('SETTLED');
      const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
      return { fake, call, operationId, dispatched, reference: `ch_${event}` };
    }
    const asCaptured = async (amount: bigint) => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(answer(`ch_${randomUUID().slice(0, 8)}`, amount));
      const call = capture(USD(amount));
      return { fake, call, operationId: call.input.operationId, result: await run(fake, call) };
    };

    test('an answer that contradicts a settled row is kept with the completion, and a replay still shows it until it is marked', async () => {
      const c = await contradicted();
      expect((await inTx((tx) => completeWithConflict(tx, c.dispatched))).conflict).toBe(true);
      // a completion tried again keeps one
      await inTx((tx) => completeWithConflict(tx, c.dispatched));
      expect(await answers(c.operationId)).toEqual([
        {
          attempt: 1,
          state: 'SUCCEEDED',
          conflict: true,
          reference: c.reference,
          carried_over: false,
          compared: false,
        },
      ]);
      const replay = await callPaymentProvider(db(), c.fake.providers, c.call, CONTEXT);
      expect(replay).toMatchObject({
        kind: 'RESULT',
        replayed: true,
        conflict: true,
        result: { status: 'DECLINED' },
      });
      expect(await inTx((tx) => markAnswerCompared(tx, c.operationId))).toBe('MARKED');
      expect(await inTx((tx) => markAnswerCompared(tx, c.operationId))).toBe('SEEN');
      expect(await inTx((tx) => readUncomparedAnswer(tx, c.operationId))).toBeUndefined();
      expect(await callPaymentProvider(db(), c.fake.providers, c.call, CONTEXT)).toMatchObject({
        kind: 'RESULT',
        conflict: false,
      });
    });

    test('G-COM-002-19: the own answers of a call name what it answered, also one that contradicts the record, compared or not', async () => {
      const c = await contradicted();
      expect(await inTx((tx) => listOwnAnswers(tx, c.operationId))).toEqual([]);
      await inTx((tx) => completeWithConflict(tx, c.dispatched));
      // G-COM-005-13: with the amount, which the call's record does not show either
      const own = [
        {
          state: 'SUCCEEDED',
          conflict: true,
          providerReference: c.reference,
          amount: USD(1_200n),
          savedAt: expect.any(Date) as Date,
          savedOrder: expect.any(Number) as number,
        },
      ];
      expect(await inTx((tx) => listOwnAnswers(tx, c.operationId))).toEqual(own);
      await inTx((tx) => markAnswerCompared(tx, c.operationId));
      expect(await inTx((tx) => listOwnAnswers(tx, c.operationId))).toEqual(own);
      expect(await inTx((tx) => listOwnAnswers(tx, randomUUID()))).toEqual([]);
      await expect(inTx((tx) => listOwnAnswers(tx, 'nope'))).rejects.toThrow(TypeError);
      await expect(listOwnAnswers(db() as never, randomUUID())).rejects.toThrow(TypeError);
    });

    test('G-COM-002-20: the call one of whose own answers named a provider object, by provider and operation', async () => {
      const c = await contradicted();
      const provider = c.fake.providers.provider;
      const find = (input: object) =>
        inTx((tx) =>
          findCallOfAnswer(tx, {
            provider,
            operation: c.call.operation,
            providerReference: c.reference,
            ...input,
          } as never),
        );
      expect(await find({})).toBeUndefined();
      await inTx((tx) => completeWithConflict(tx, c.dispatched));
      expect(await find({})).toBe(c.operationId);
      expect(await find({ provider: 'another' })).toBeUndefined();
      expect(await find({ operation: 'createPayout' })).toBeUndefined();
      expect(await find({ providerReference: `${c.reference}x` })).toBeUndefined();
      await expect(find({ operation: 'getPayoutStatus' })).rejects.toThrow(TypeError);
      await expect(findCallOfAnswer(db() as never, {} as never)).rejects.toThrow(TypeError);
    });

    test('G-COM-005-56: every call whose own answer named one provider object, and the calls that share one', async () => {
      const one = await contradicted();
      const other = await contradicted();
      const operation = one.call.operation as 'authorize';
      const list = () =>
        inTx((tx) =>
          listCallsOfAnswer(tx, {
            provider: one.fake.providers.provider,
            operation,
            providerReference: one.reference,
          }),
        );
      const sharing = async () =>
        (await inTx((tx) => listCallsSharingAnswer(tx, operation))).filter((id) =>
          [one.operationId, other.operationId].includes(id),
        );
      expect([await list(), await sharing()]).toEqual([[], []]);
      await inTx((tx) => completeWithConflict(tx, one.dispatched));
      await inTx((tx) => completeWithConflict(tx, other.dispatched));
      expect([await list(), await sharing()]).toEqual([[one.operationId], []]);
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          'UPDATE platform.payment_call_answers SET provider_reference = $1 WHERE operation_id = $2',
          [one.reference, other.operationId],
        );
      });
      expect(await list()).toEqual([one.operationId, other.operationId]);
      expect((await sharing()).sort()).toEqual([one.operationId, other.operationId].sort());
      expect(await inTx((tx) => listCallsSharingAnswer(tx, 'refund'))).not.toContain(
        one.operationId,
      );
      for (const call of [listCallsOfAnswer, listCallsSharingAnswer]) {
        await expect(call(db() as never, { operation } as never)).rejects.toThrow(TypeError);
        await expect(inTx((tx) => call(tx, 'getPayoutStatus' as never))).rejects.toThrow(TypeError);
      }
    });

    test('a completion that rolls back keeps no answer; an unknown outcome is no answer', async () => {
      const c = await contradicted();
      await expect(
        inTx(async (tx) => {
          await completeWithConflict(tx, c.dispatched);
          throw new Error('stopped');
        }),
      ).rejects.toThrow('stopped');
      expect(await answers(c.operationId)).toEqual([]);

      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      const lost = capture(USD(77n));
      await run(fake, lost);
      expect(await answers(lost.input.operationId)).toEqual([]);
    });

    test('a mark names the answer the caller holds: a report\u2019s outcome marks nothing, two marks at once give one', async () => {
      const c = await contradicted();
      const done = await inTx((tx) => completeWithConflict(tx, c.dispatched));
      // the caller holds what the report settled, not the answer
      expect(
        await inTx((tx) =>
          markAnswerCompared(tx, c.operationId, { result: done.result, conflict: false }),
        ),
      ).toBe('NONE');
      const held = { result: done.result, conflict: true };
      const both = await Promise.all([
        inTx((tx) => markAnswerCompared(tx, c.operationId, held)),
        inTx((tx) => markAnswerCompared(tx, c.operationId, held)),
      ]);
      expect([...both].sort()).toEqual(['MARKED', 'SEEN']);
      expect(await inTx((tx) => markAnswerCompared(tx, randomUUID()))).toBe('NONE');
    });

    test('two answers with the same result and another reference: only the contradiction the caller holds is marked', async () => {
      const event = `evt_g13_${randomUUID().slice(0, 8)}`;
      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(answer('ch_g13_other', 640n));
      const { call, claim } = await inFlightCapture(fake, 640n);
      const id = call.input.operationId;
      await early(event, id, 'CONFIRMED', 640n);
      const dispatched = await dispatchPaymentCall(fake.providers, claim, CONTEXT);
      const { result, conflict } = await inTx((tx) => completeWithConflict(tx, dispatched));
      expect([result.status, conflict]).toEqual(['SUCCEEDED', true]);
      const mark = (held: boolean) =>
        inTx((tx) => markAnswerCompared(tx, id, { result, conflict: held }));
      expect(await mark(false)).toBe('NONE');
      expect(await mark(true)).toBe('MARKED');
    });

    test('a call tried again: the latest answer counts, the earlier one is history', async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'),
        answer('ch_g13_again', 90n),
      );
      const call = capture(USD(90n));
      await run(fake, call);
      await run(fake, call);
      const id = call.input.operationId;
      expect((await answers(id)).map((a) => [a.attempt, a.state])).toEqual([
        [1, 'NOT_APPLIED'],
        [2, 'SUCCEEDED'],
      ]);
      await inTx((tx) => markAnswerCompared(tx, id));
      expect((await answers(id)).map((a) => a.compared)).toEqual([false, true]);
      const page = await inTx((tx) =>
        listUncomparedAnswers(tx, { operations: ['capture'], savedBefore: LATER(), limit: 1000 }),
      );
      expect(page.answers.map((a) => a.operationId)).not.toContain(id);
    });

    test('the list pages through every answer once, oldest first, by kind and by age', async () => {
      const mine: string[] = [];
      for (let i = 0; i < 5; i += 1) mine.push((await asCaptured(BigInt(500 + i))).operationId);
      const list = async (limit: number, savedBefore = LATER()) => {
        const seen: string[] = [];
        let after: string | null = null;
        do {
          const from: string | null = after;
          const page: Awaited<ReturnType<typeof listUncomparedAnswers>> = await inTx((tx) =>
            listUncomparedAnswers(tx, {
              operations: ['capture'],
              savedBefore,
              limit,
              after: from,
            }),
          );
          expect(page.answers.length).toBeLessThanOrEqual(limit);
          // a cursor that does not move on fails here instead of reading for ever
          expect(new Set(seen).size).toBe(seen.length);
          seen.push(...page.answers.map((a) => a.operationId));
          after = page.next;
        } while (after !== null);
        return seen;
      };
      const paged = await list(2);
      expect(new Set(paged).size).toBe(paged.length);
      expect(paged.filter((id) => mine.includes(id))).toEqual(mine);
      expect(await list(1000)).toEqual(paged);
      expect(await list(1000, new Date(0))).toEqual([]);
      const payouts = await inTx((tx) =>
        listUncomparedAnswers(tx, {
          operations: ['createPayout'],
          savedBefore: LATER(),
          limit: 1000,
        }),
      );
      expect(payouts.answers.map((a) => a.operationId)).not.toContain(mine[0]);
    });

    // On a table of a few rows PostgreSQL rightly reads all of it, by whichever index is cheapest at the
    // moment, so this is measured at size, with fresh statistics, and names no index
    test.each([
      ['a few answers wait beside many compared ones', 5, 100],
      ['every answer waits', 20_000, 10],
    ] as const)(
      'a page of the list reads and sorts a few rows of a large table: %s',
      async (_name, waiting, limit) => {
        const size = 20_000;
        const undo = new Error('the rows of this test are not kept');
        interface PlanNode {
          readonly 'Node Type': string;
          readonly 'Actual Rows': number;
          readonly 'Actual Loops': number;
          readonly [key: string]: unknown;
          readonly Plans?: readonly PlanNode[];
        }
        const nodesOf = (node: PlanNode): readonly PlanNode[] => [
          node,
          ...(node.Plans ?? []).flatMap(nodesOf),
        ];
        const measured: { rows: number; read: number; sorted: number }[] = [];
        const work = inTx(async (tx) => {
          await tx.query(
            `INSERT INTO platform.payment_provider_calls
               (operation_id, operation, provider, request_fingerprint, state, attempt, lease_expires_at,
                provider_reference, provider_occurred_at, answered_at, settled_by)
             SELECT gen_random_uuid(), 'capture', 'plan', repeat('a', 64), 'SUCCEEDED', 1, now(),
                    'ch_plan_' || i, now(), now(), 'ANSWER'
               FROM generate_series(1, $1::int) i`,
            [size],
          );
          // what earlier tests left waiting is not part of the measurement
          await tx.query(
            'UPDATE platform.payment_call_answers SET compared_at = now() WHERE compared_at IS NULL',
          );
          // the answers that wait are the newest: a read in order of age passes every other one first
          await tx.query(
            `INSERT INTO platform.payment_call_answers
               (operation_id, attempt, state, conflict, provider_reference, saved_at, compared_at)
             SELECT operation_id, 1, state, false, provider_reference, now() - n * interval '1 second',
                    CASE WHEN n > $1::int THEN now() END
               FROM (SELECT *, row_number() OVER () AS n FROM platform.payment_provider_calls
                      WHERE provider = 'plan') c`,
            [waiting],
          );
          await tx.query('ANALYZE platform.payment_provider_calls, platform.payment_call_answers');
          const middle = (
            await tx.query<{ saved_at: string; operation_id: string }>(
              `SELECT saved_at::text, operation_id::text FROM platform.payment_call_answers
                WHERE compared_at IS NULL ORDER BY payment_call_answers.saved_at, payment_call_answers.operation_id
               OFFSET (SELECT count(*) / 2 FROM platform.payment_call_answers WHERE compared_at IS NULL)
                LIMIT 1`,
            )
          ).rows[0];
          // the first page, and one from the middle
          for (const [savedAt, id] of [
            [null, null],
            [middle?.saved_at ?? '', middle?.operation_id ?? ''],
          ] as const) {
            const { rows } = await tx.query<{ 'QUERY PLAN': readonly { Plan: PlanNode }[] }>(
              `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${LIST_UNCOMPARED_ANSWERS_SQL}`,
              [['capture'], LATER(), savedAt, id, limit],
            );
            const plan = rows[0]?.['QUERY PLAN'][0]?.Plan;
            if (plan === undefined) throw new Error('no plan');
            const nodes = nodesOf(plan);
            // what each scan returned and what it read and threw away, each time it ran
            const read = nodes
              .filter((node) => typeof node['Relation Name'] === 'string')
              .reduce((sum, node) => {
                const dropped = Object.entries(node)
                  .filter(([key]) => key.startsWith('Rows Removed by'))
                  .reduce((all, [, count]) => all + Number(count), 0);
                return sum + (node['Actual Rows'] + dropped) * node['Actual Loops'];
              }, 0);
            measured.push({
              rows: plan['Actual Rows'],
              read,
              // what each sort was given; a limit above it hides that in the sort's own count
              sorted: nodes
                .filter((node) => node['Node Type'].includes('Sort'))
                .flatMap((node) => node.Plans ?? [])
                .reduce((sum, node) => sum + node['Actual Rows'] * node['Actual Loops'], 0),
            });
          }
          throw undo;
        });
        await expect(work).rejects.toBe(undo);
        expect(measured).toHaveLength(2);
        for (const page of measured) {
          expect(page.rows).toBeGreaterThan(0);
          expect(page.read).toBeLessThan(size / 100);
          expect(page.sorted).toBeLessThan(size / 100);
        }
      },
    );

    test('the table keeps every answer: only the mark is set, once', async () => {
      const { operationId } = await asCaptured(610n);
      for (const sql of [
        'UPDATE platform.payment_call_answers SET conflict = true WHERE operation_id = $1',
        'UPDATE platform.payment_call_answers SET conflict = true, compared_at = now() WHERE operation_id = $1',
        'DELETE FROM platform.payment_call_answers WHERE operation_id = $1',
      ]) {
        await expect(inTx((tx) => tx.query(sql, [operationId]))).rejects.toThrow();
      }
      await inTx((tx) => markAnswerCompared(tx, operationId));
      for (const value of ['NULL', 'now()']) {
        await expect(
          inTx((tx) =>
            tx.query(
              `UPDATE platform.payment_call_answers SET compared_at = ${value} WHERE operation_id = $1`,
              [operationId],
            ),
          ),
        ).rejects.toThrow();
      }
      await expect(
        inTx((tx) => tx.query('TRUNCATE platform.payment_call_answers')),
      ).rejects.toThrow();
      expect((await answers(operationId))[0]).toMatchObject({ conflict: false, compared: true });
    });

    test('the migration copies the answers from before the table, and only answers', async () => {
      const answered = (await asCaptured(710n)).operationId;
      const fake = createScriptedPaymentProvider();
      fake.scripts.capture.script(scriptedFailure(PROVIDER_REJECTED, 'capture'));
      const refused = capture(USD(711n));
      await run(fake, refused);
      const c = await contradicted(712n);
      await inTx((tx) => completeWithConflict(tx, c.dispatched));
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      const lost = capture(USD(713n));
      await run(fake, lost);

      // the number is settled at merge, so the file is found by its name
      const folder = new URL('../../database/migrations/', import.meta.url);
      const file = readdirSync(folder).find((name) =>
        name.endsWith('_platform-payment-call-answers.sql'),
      );
      const copy = /^INSERT INTO platform\.payment_call_answers[^;]*;/m.exec(
        readFileSync(new URL(file ?? '', folder), 'utf8'),
      )?.[0];
      if (copy === undefined) throw new Error('the migration has no copy statement');
      const ids = [answered, refused.input.operationId, c.operationId, lost.input.operationId];
      const copied = await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query('DELETE FROM platform.payment_call_answers');
        await tx.query('SET LOCAL session_replication_role = origin');
        await tx.query(copy);
        const { rows } = await tx.query(
          'SELECT a.operation_id::text AS id, a.state, a.conflict, a.carried_over, a.compared_at, a.saved_at = c.answered_at AS same FROM platform.payment_call_answers a JOIN platform.payment_provider_calls c USING (operation_id) WHERE operation_id = ANY($1::uuid[])',
          [ids],
        );
        return new Map(rows.map((r) => [r.id, r]));
      });
      const old = { conflict: false, carried_over: true, compared_at: null };
      expect(copied.get(answered)).toMatchObject({
        ...old,
        state: 'SUCCEEDED',
        same: true,
      });
      expect(copied.get(refused.input.operationId)).toMatchObject({
        ...old,
        state: 'NOT_APPLIED',
      });
      // settled by a report: its own answer was never stored, so there is nothing to copy
      expect(copied.has(c.operationId)).toBe(false);
      expect(copied.has(lost.input.operationId)).toBe(false);
    });

    test('malformed input is refused before any read', async () => {
      await expect(inTx((tx) => readUncomparedAnswer(tx, 'nope'))).rejects.toThrow(TypeError);
      await expect(inTx((tx) => markAnswerCompared(tx, 'nope'))).rejects.toThrow(TypeError);
      await expect(readUncomparedAnswer(db() as never, randomUUID())).rejects.toThrow(TypeError);
      for (const bad of [
        { operations: [], limit: 1 },
        { operations: ['getPayoutStatus'], limit: 1 },
        { operations: ['capture'], limit: 0 },
      ]) {
        await expect(
          inTx((tx) => listUncomparedAnswers(tx, { ...bad, savedBefore: LATER() } as never)),
        ).rejects.toThrow(TypeError);
      }
    });
  });

  describe('G-COM-005-13: a person asks about a refund whose request was closed (ADR-0019 PC-5, second amendment of 2026-12-24)', () => {
    const ASKED = 5_000n;
    const SCOPE = { accountReference: 'acct_1', paymentReference: 'pi_paid' };
    const declinedAnswer = (reference: string | null) =>
      succeed({
        status: 'DECLINED',
        providerReference: reference,
        amount: null,
        occurredAt: PROVIDER_TIME,
      });
    /** A refund the provider declined, holding `reference` when the answer named one. */
    async function declinedRefund(fake: ScriptedPaymentProvider, reference: string | null) {
      const operationId = randomUUID();
      fake.scripts.refund.script(declinedAnswer(reference));
      await run(fake, {
        operation: 'refund',
        input: { operationId, captureReference: 'pi_paid', amount: USD(ASKED) },
      });
      return operationId;
    }
    const shows = (
      status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
      providerReference: string,
      amount: Money | null = USD(ASKED),
      subject: 'REFUND' | 'CAPTURE' = 'REFUND',
    ) =>
      succeed({
        found: true,
        subject,
        status,
        providerReference,
        amount,
        occurredAt: PROVIDER_TIME,
      });
    const ask = (fake: ScriptedPaymentProvider, operationId: string) =>
      readClosedCall(db(), fake.providers, operationId, CONTEXT, SCOPE);
    const latest = (operationId: string) =>
      db().transaction((tx) => latestClosedCallRead(tx, operationId));

    test.each([
      ['paid', 'SUCCEEDED', 'CONFIRMED'],
      ['not paid', 'DECLINED', 'DECLINED'],
    ] as const)(
      'a refund the provider shows %s is kept as a finding for a person; the first answer stays',
      async (_name, status, outcome) => {
        const fake = createScriptedPaymentProvider();
        const reference = `re_${randomUUID().slice(0, 8)}`;
        const operationId = await declinedRefund(fake, reference);
        const before = await row(operationId);
        expect(await latest(operationId)).toBeUndefined();
        fake.scripts.getPaymentStatus.script(shows(status, reference));
        const asked = await ask(fake, operationId);
        expect(asked).toMatchObject({ kind: 'READ', finding: status, failureCode: null });
        const read = await latest(operationId);
        expect(read?.id).toBe(asked.kind === 'READ' ? asked.readId : undefined);
        expect(isPaymentProviderFact(read?.fact)).toBe(true);
        expect(read?.fact).toMatchObject({
          subject: 'REFUND',
          outcome,
          providerReference: reference,
          amount: USD(ASKED),
          ask: { kind: 'RECORDED', operationId, amount: USD(ASKED) },
          origin: { kind: 'PROVIDER_READ', operationId },
          needsConfirmation: true,
        });
        expect(await row(operationId)).toEqual(before);
        expect(fake.sentOperationIds('refund')).toEqual([operationId]);
      },
    );

    test('bound to the recorded reference; without one, to its id on the same account and payment since the call', async () => {
      const fake = createScriptedPaymentProvider();
      const known = await declinedRefund(fake, 're_known');
      fake.scripts.getPaymentStatus.script(shows('SUCCEEDED', 're_known'));
      await ask(fake, known);
      const unknown = await declinedRefund(fake, null);
      fake.scripts.getPaymentStatus.script(shows('SUCCEEDED', 're_found'));
      expect(await ask(fake, unknown)).toMatchObject({ finding: 'SUCCEEDED' });
      expect(fake.sentInputs('getPaymentStatus')).toEqual([
        { providerReference: 're_known', subject: 'REFUND' },
        {
          operationId: unknown,
          ...SCOPE,
          notBefore: expect.any(Date) as unknown,
          subject: 'REFUND',
        },
      ]);
      expect((await latest(unknown))?.fact).toMatchObject({ providerReference: 're_found' });
    });

    test('an answer that is not exactly that refund counts for nothing, and replaces an earlier finding', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_mine');
      for (const [answered, showed] of [
        [shows('PENDING', 're_mine'), 'PENDING'],
        [shows('SUCCEEDED', 're_mine', null), 'UNREADABLE'],
        [shows('SUCCEEDED', 're_mine', USD(ASKED + 1n)), 'PAID_OTHERWISE'],
        [shows('SUCCEEDED', 're_mine', USD(ASKED - 1n)), 'PAID_OTHERWISE'],
        [shows('DECLINED', 're_mine', USD(ASKED - 1n)), null],
        [shows('SUCCEEDED', 're_other'), 'PAID_OTHERWISE'],
        [shows('SUCCEEDED', 're_mine', USD(ASKED), 'CAPTURE'), 'UNREADABLE'],
        [succeed({ found: false as const }), null],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), null],
        [scriptedFailure(PROVIDER_INVALID_RESPONSE, 'getPaymentStatus'), 'UNREADABLE'],
      ] as const) {
        fake.scripts.getPaymentStatus.script(shows('SUCCEEDED', 're_mine'), answered);
        expect(await ask(fake, operationId)).toMatchObject({
          finding: 'SUCCEEDED',
          showed: null,
        });
        expect(await ask(fake, operationId)).toMatchObject({
          kind: 'READ',
          finding: 'NOTHING',
          showed,
        });
        expect(await latest(operationId)).toMatchObject({ finding: 'NOTHING', fact: null });
      }
    });

    test('the read that started last is the latest, even when an older one is written after it', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_mine');
      fake.scripts.getPaymentStatus.script(shows('DECLINED', 're_mine'));
      await ask(fake, operationId);
      await db().transaction((tx) =>
        tx.query(
          `INSERT INTO platform.payment_closed_call_reads
             (operation_id, finding, provider_reference, provider_occurred_at, started_at, started_no)
           VALUES ($1, 'SUCCEEDED', 're_mine', now(), now() - interval '1 minute', 1)`,
          [operationId],
        ),
      );
      expect(await latest(operationId)).toMatchObject({ finding: 'DECLINED' });
    });

    test('G-COM-005-39: a clock that is set back does not make an older read the latest one', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_mine');
      const read = async (status: 'SUCCEEDED' | 'DECLINED') => {
        fake.scripts.getPaymentStatus.script(shows(status, 're_mine'));
        await ask(fake, operationId);
      };
      const shown = () =>
        db().transaction(async (tx) => ({
          last: await closedCallLastShown(tx, operationId),
          charged: await closedCallShowedCharge(tx, operationId),
        }));
      await read('SUCCEEDED');
      await clockWasAhead('payment_closed_call_reads', operationId);
      const old = await latest(operationId);
      await read('DECLINED');
      const now = await latest(operationId);
      expect(old !== undefined && now !== undefined && now.readAt < old.readAt).toBe(true);
      expect(now).toMatchObject({ finding: 'DECLINED' });
      expect(await shown()).toEqual({ last: 'DECLINED', charged: false });
      expect(
        await db().transaction((tx) =>
          isClosedCallReadReplaced(tx, String(old?.id), [operationId]),
        ),
      ).toBe(true);
    });

    test('G-COM-005-39: reads from before the counter are older than every numbered one, and keep their own order', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_mine');
      const unnumbered = (finding: 'SUCCEEDED' | 'DECLINED', from: string) =>
        db().transaction((tx) =>
          tx.query(
            `INSERT INTO platform.payment_closed_call_reads
               (operation_id, finding, provider_reference, provider_occurred_at, started_at, kept_no)
             VALUES ($1, $2, 're_mine', now(), clock_timestamp() + $3::interval, NULL)`,
            [operationId, finding, from],
          ),
        );
      await unnumbered('SUCCEEDED', '-1 minute');
      await unnumbered('DECLINED', '-2 minutes');
      expect(await latest(operationId)).toMatchObject({ finding: 'SUCCEEDED' });
      // also one whose time is ahead of the numbered read
      await unnumbered('SUCCEEDED', '1 hour');
      fake.scripts.getPaymentStatus.script(shows('DECLINED', 're_mine'));
      await ask(fake, operationId);
      const now = await latest(operationId);
      expect(now).toMatchObject({ finding: 'DECLINED' });
      expect(now?.readOrder).toBeGreaterThan(0);
    });

    test('G-COM-005-39: a read by the version before the counter during a deploy ends the read before it, and proves nothing itself', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_mine');
      const read = async (status: 'SUCCEEDED' | 'DECLINED', byOldVersion = false) => {
        fake.scripts.getPaymentStatus.script(shows(status, 're_mine'));
        await ask(fake, operationId);
        if (byOldVersion) await forgetStart(operationId);
        const kept = await latest(operationId);
        return db().transaction(async (tx) => ({
          finding: kept?.finding,
          isFact: kept?.fact !== null,
          last: await closedCallLastShown(tx, operationId),
          charged: await closedCallShowedCharge(tx, operationId),
          replaced: await isClosedCallReadReplaced(tx, String(kept?.id), [operationId]),
        }));
      };
      const unproven = { finding: 'NOTHING', isFact: false, replaced: true };
      const proven = { isFact: true, replaced: false };
      expect(await read('DECLINED', true)).toEqual({
        ...unproven,
        last: null,
        charged: false,
      });
      const failed = { finding: 'DECLINED', last: 'DECLINED', charged: false };
      expect(await read('DECLINED')).toEqual({ ...proven, ...failed });
      const paid = { last: 'SUCCEEDED', charged: true };
      expect(await read('SUCCEEDED', true)).toEqual({ ...unproven, ...paid });
      // "not paid" takes "paid" back only when it proves something itself
      expect(await read('DECLINED', true)).toEqual({
        ...unproven,
        ...paid,
      });
      expect(await read('DECLINED')).toEqual({ ...proven, ...failed });
    });

    test('what the provider last showed outlives a read that found nothing, not one that says otherwise', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_mine');
      const lastShown = () => db().transaction((tx) => closedCallLastShown(tx, operationId));
      const nothing = succeed({ found: false as const });
      const steps = [
        [nothing, null],
        [shows('SUCCEEDED', 're_mine'), 'SUCCEEDED'],
        [nothing, 'SUCCEEDED'],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), 'SUCCEEDED'],
        [shows('DECLINED', 're_mine'), 'DECLINED'],
        [nothing, 'DECLINED'],
      ] as const;
      expect(await lastShown()).toBeNull();
      for (const [answered, expected] of steps) {
        fake.scripts.getPaymentStatus.script(answered);
        await ask(fake, operationId);
        expect(await lastShown()).toBe(expected);
      }
    });

    test('only "not paid" about the same provider refund takes back "paid"', async () => {
      const fake = createScriptedPaymentProvider();
      // its own answer named no provider refund, so it is found by its operation id
      const operationId = await declinedRefund(fake, null);
      const steps = [
        [shows('SUCCEEDED', 're_a'), 'SUCCEEDED'],
        [shows('DECLINED', 're_b'), 'SUCCEEDED'],
        [shows('DECLINED', 're_a'), 'DECLINED'],
        [shows('SUCCEEDED', 're_b'), 'SUCCEEDED'],
        [shows('DECLINED', 're_a'), 'SUCCEEDED'],
      ] as const;
      for (const [answered, expected] of steps) {
        fake.scripts.getPaymentStatus.script(answered);
        await ask(fake, operationId);
        expect(await db().transaction((tx) => closedCallLastShown(tx, operationId))).toBe(expected);
      }
    });

    test('G-COM-002-33: what a read showed stays a doubt until a newer one clears that same refund', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, null);
      const doubts = async () =>
        [...(await db().transaction((tx) => closedCallDoubts(tx, operationId)))].sort();
      const steps = [
        [succeed({ found: false as const }), []],
        [shows('PENDING', 're_a'), ['PENDING']],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), ['PENDING']],
        [shows('DECLINED', 're_b'), ['PENDING']],
        [shows('SUCCEEDED', 're_b', USD(1n)), ['PAID_OTHERWISE', 'PENDING']],
        [shows('SUCCEEDED', 're_a', USD(1n)), ['PAID_OTHERWISE']],
        [shows('DECLINED', 're_a'), ['PAID_OTHERWISE']],
        [shows('DECLINED', 're_b'), []],
        [shows('PENDING', 're_a'), ['PENDING']],
        [shows('SUCCEEDED', 're_a'), []],
        [shows('SUCCEEDED', 're_a', null), ['UNREADABLE']],
        [shows('SUCCEEDED', 're_a'), ['UNREADABLE']],
        [shows('DECLINED', 're_c'), []],
      ] as const;
      expect(await doubts()).toEqual([]);
      for (const [answered, expected] of steps) {
        fake.scripts.getPaymentStatus.script(answered);
        await ask(fake, operationId);
        expect(await doubts()).toEqual(expected);
      }
      // a row that is older than the columns says nothing about what it showed
      await db().transaction((tx) =>
        tx.query(
          `INSERT INTO platform.payment_closed_call_reads (operation_id, finding, started_at, started_no)
           VALUES ($1, 'NOTHING', clock_timestamp(), nextval('platform.event_order_seq'))`,
          [operationId],
        ),
      );
      expect(await doubts()).toEqual(['UNKNOWN']);
    });

    test('G-COM-005-39: after the clock was set back, the refund that the newest "still pending" read named is asked for', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, null);
      fake.scripts.getPaymentStatus.script(shows('PENDING', 're_a'));
      await ask(fake, operationId);
      await clockWasAhead('payment_closed_call_reads', operationId);
      fake.scripts.getPaymentStatus.script(shows('PENDING', 're_b'));
      await ask(fake, operationId);
      fake.scripts.getPaymentStatus.script(
        succeed({ found: false as const }),
        shows('SUCCEEDED', 're_b'),
      );
      expect(await ask(fake, operationId)).toMatchObject({ finding: 'SUCCEEDED' });
      expect(fake.sentInputs('getPaymentStatus').at(-1)).toMatchObject({
        providerReference: 're_b',
      });
    });

    test('and "not paid" about the refund that the call itself named clears every doubt', async () => {
      const fake = createScriptedPaymentProvider();
      const operationId = await declinedRefund(fake, 're_own');
      const doubts = () => db().transaction((tx) => closedCallDoubts(tx, operationId));
      fake.scripts.getPaymentStatus.script(shows('SUCCEEDED', 're_other'));
      await ask(fake, operationId);
      expect(await doubts()).toEqual(['PAID_OTHERWISE']);
      fake.scripts.getPaymentStatus.script(shows('DECLINED', 're_own'));
      await ask(fake, operationId);
      expect(await doubts()).toEqual([]);
    });

    test('G-COM-005-12: a charge is read by the reference of its hold, whatever its own row holds', async () => {
      const fake = createScriptedPaymentProvider();
      const amount = USD(ASKED);
      const operationId = randomUUID();
      fake.scripts.capture.script(declinedAnswer('pi_answered'));
      await run(fake, capture(amount, operationId));
      const askHold = (holdReference?: string) =>
        readClosedCall(db(), fake.providers, operationId, CONTEXT, {
          ...SCOPE,
          ...(holdReference === undefined ? {} : { holdReference }),
        });
      await expect(askHold()).rejects.toThrow(/reference of its hold/);
      expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
      for (const [answered, finding] of [
        [shows('SUCCEEDED', 'pi_hold', amount, 'CAPTURE'), 'SUCCEEDED'],
        [shows('SUCCEEDED', 'pi_answered', amount, 'CAPTURE'), 'NOTHING'],
        [shows('SUCCEEDED', 'pi_hold', amount), 'NOTHING'],
        [shows('SUCCEEDED', 'pi_hold', USD(amount.amountMinor - 1n), 'CAPTURE'), 'NOTHING'],
        [shows('DECLINED', 'pi_hold', null, 'CAPTURE'), 'DECLINED'],
      ] as const) {
        fake.scripts.getPaymentStatus.script(answered);
        expect(await askHold('pi_hold')).toMatchObject({ finding });
      }
      expect(fake.sentInputs('getPaymentStatus')[0]).toEqual({
        providerReference: 'pi_hold',
        subject: 'CAPTURE',
      });
      expect((await latest(operationId))?.fact).toMatchObject({
        subject: 'CAPTURE',
        outcome: 'DECLINED',
        providerReference: 'pi_hold',
        amount,
        needsConfirmation: true,
      });
    });

    test('G-COM-005-12: a charge of whatever amount counts until that hold is shown gone, and a newer read replaces an older one, also of another request', async () => {
      const fake = createScriptedPaymentProvider();
      const amount = USD(ASKED);
      const other = USD(ASKED - 1n);
      const refused = async (reference: string) => {
        const operationId = randomUUID();
        fake.scripts.capture.script(declinedAnswer(reference));
        await run(fake, capture(amount, operationId));
        return operationId;
      };
      const read = async (operationId: string, answered: ReturnType<typeof shows>) => {
        fake.scripts.getPaymentStatus.script(answered);
        await readClosedCall(db(), fake.providers, operationId, CONTEXT, {
          ...SCOPE,
          holdReference: 'pi_hold',
        });
        const kept = await latest(operationId);
        if (kept === undefined) throw new Error('the read was not kept');
        return kept;
      };
      const charged = (operationId: string, since: number | null = null) =>
        db().transaction((tx) => closedCallShowedCharge(tx, operationId, since));
      const replaced = (readId: string, operationIds: readonly string[]) =>
        db().transaction((tx) => isClosedCallReadReplaced(tx, readId, operationIds));

      const first = await refused('pi_hold');
      const second = await refused('pi_hold');
      expect(await charged(first)).toBe(false);
      const steps = [
        [shows('SUCCEEDED', 'pi_other', other, 'CAPTURE'), false],
        [shows('SUCCEEDED', 'pi_hold', other, 'CAPTURE'), true],
        [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), true],
        [shows('DECLINED', 'pi_other', null, 'CAPTURE'), true],
        [shows('DECLINED', 'pi_hold', null, 'CAPTURE'), false],
        [shows('SUCCEEDED', 'pi_hold', amount, 'CAPTURE'), true],
      ] as const;
      for (const [answered, expected] of steps) {
        await read(first, answered);
        expect(await charged(first)).toBe(expected);
      }
      // each request answers for its own reads only, and `since` leaves out what two people settled
      expect(await charged(second)).toBe(false);
      const old = await latest(first);
      if (old === undefined) throw new Error('no read');
      expect(await charged(first, old.readOrder)).toBe(true);
      expect(await charged(first, old.readOrder + 1)).toBe(false);

      expect(await replaced(old.id, [first, second])).toBe(false);
      // whatever the newer read found, nothing at all as well
      const newer = await read(second, scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'));
      expect(await replaced(old.id, [first, second])).toBe(true);
      expect(await replaced(old.id, [first])).toBe(false);
      expect(await replaced(newer.id, [first, second])).toBe(false);
      expect(await replaced(old.id, [])).toBe(false);
      // two reads that began at the same moment: the one kept later is the newer one
      const { rows } = await db().transaction((tx) =>
        tx.query<{ readonly read_id: string }>(
          `INSERT INTO platform.payment_closed_call_reads (operation_id, finding, started_at, started_no, showed)
           SELECT $2, 'NOTHING', started_at, started_no, 'NONE'
             FROM platform.payment_closed_call_reads WHERE read_id = $1
           RETURNING read_id::text AS read_id`,
          [newer.id, first],
        ),
      );
      const same = String(rows[0]?.read_id);
      expect(await replaced(newer.id, [first, second])).toBe(true);
      expect(await replaced(same, [first, second])).toBe(false);
    });

    test.each([
      { operation: 'authorize', earlier: {} },
      {
        operation: 'replaceAuthorization',
        earlier: { replacedAuthorizationReference: 'pi_before' },
      },
    ] as const)(
      'G-COM-005-15: a hold is read only for being gone, by its own reference, and gives no fact: $operation',
      async ({ operation, earlier }) => {
        const fake = createScriptedPaymentProvider();
        const amount = USD(ASKED);
        const operationId = randomUUID();
        fake.scripts[operation].script(
          succeed({
            status: 'SUCCEEDED',
            providerReference: 'pi_wrong',
            amount: USD(ASKED + 1n),
            occurredAt: PROVIDER_TIME,
          }),
        );
        await run(fake, {
          operation,
          input: {
            ...earlier,
            operationId,
            customerReference: 'cus_1',
            paymentMethodReference: 'pm_1',
            amount,
          },
        } as never);
        const askHold = (holdReference?: string) =>
          readClosedCall(db(), fake.providers, operationId, CONTEXT, {
            ...(holdReference === undefined ? {} : { holdReference }),
          });
        await expect(askHold()).rejects.toThrow(/reference of its hold/);
        const none = succeed({ found: false as const });
        for (const [answered, finding] of [
          [shows('SUCCEEDED', 'pi_wrong', amount, 'CAPTURE'), 'NOTHING'],
          [shows('SUCCEEDED', 'pi_wrong', USD(ASKED + 1n), 'CAPTURE'), 'NOTHING'],
          [shows('PENDING', 'pi_wrong', null, 'CAPTURE'), 'NOTHING'],
          [shows('DECLINED', 'pi_other', null, 'CAPTURE'), 'NOTHING'],
          [none, 'NOTHING'],
          [scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'), 'NOTHING'],
          [shows('DECLINED', 'pi_wrong', null, 'CAPTURE'), 'DECLINED'],
        ] as const) {
          fake.scripts.getPaymentStatus.script(answered);
          expect(await askHold('pi_wrong')).toMatchObject({ finding });
          expect(await latest(operationId)).toMatchObject({ finding, fact: null });
        }
        expect(fake.sentInputs('getPaymentStatus')[0]).toEqual({
          providerReference: 'pi_wrong',
          subject: 'CAPTURE',
        });
      },
    );

    test('G-COM-005-37: a recorded refund is read by its own reference, and one that failed counts with whatever amount', async () => {
      const fake = createScriptedPaymentProvider();
      const amount = USD(ASKED);
      const operationId = randomUUID();
      fake.scripts.refund.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: 're_first',
          amount,
          occurredAt: PROVIDER_TIME,
        }),
      );
      await run(fake, {
        operation: 'refund',
        input: { operationId, captureReference: 'pi_held', amount },
      });
      const other = USD(ASKED - 1n);
      for (const [answered, finding] of [
        [shows('DECLINED', 're_recorded', amount, 'REFUND'), 'DECLINED'],
        [shows('DECLINED', 're_recorded', other, 'REFUND'), 'DECLINED'],
        [shows('DECLINED', 're_recorded', null, 'REFUND'), 'DECLINED'],
        // another refund, or paid with another amount, is no finding
        [shows('DECLINED', 're_first', amount, 'REFUND'), 'NOTHING'],
        [shows('SUCCEEDED', 're_recorded', other, 'REFUND'), 'NOTHING'],
      ] as const) {
        fake.scripts.getPaymentStatus.script(answered);
        expect(
          await readClosedCall(db(), fake.providers, operationId, CONTEXT, {
            refundReference: 're_recorded',
          }),
        ).toMatchObject({ finding });
        expect(fake.sentInputs('getPaymentStatus').at(-1)).toMatchObject({
          providerReference: 're_recorded',
        });
      }
      await expect(
        readClosedCall(db(), fake.providers, operationId, CONTEXT, { refundReference: '' }),
      ).rejects.toThrow(TypeError);
    });

    test('G-COM-004-1: for a refused release the hold is read for being gone, or charged with exactly the held amount; only the charge gives a fact', async () => {
      const fake = createScriptedPaymentProvider();
      const amount = USD(ASKED);
      const operationId = randomUUID();
      fake.scripts.releaseAuthorization.script(
        scriptedFailure(PROVIDER_REJECTED, 'releaseAuthorization'),
      );
      await run(fake, {
        operation: 'releaseAuthorization',
        input: { operationId, authorizationReference: 'pi_held', amount },
      });
      const other = USD(ASKED - 1n);
      for (const [answered, finding, charged] of [
        // FIX-COM-005 box 4: the provider refuses a release because the hold was charged
        [shows('SUCCEEDED', 'pi_held', amount, 'CAPTURE'), 'SUCCEEDED', null],
        // another amount is no finding, and it is kept as the provider showed it, for two people
        [shows('SUCCEEDED', 'pi_held', other, 'CAPTURE'), 'NOTHING', other],
        [shows('SUCCEEDED', 'pi_other', other, 'CAPTURE'), 'NOTHING', null],
        [shows('SUCCEEDED', 'pi_other', amount, 'CAPTURE'), 'NOTHING', null],
        [succeed({ found: false as const, holdStands: true as const }), 'NOTHING', null],
        [shows('DECLINED', 'pi_other', null, 'CAPTURE'), 'NOTHING', null],
        [shows('DECLINED', 'pi_held', null, 'CAPTURE'), 'DECLINED', null],
      ] as const) {
        fake.scripts.getPaymentStatus.script(answered);
        expect(
          await readClosedCall(db(), fake.providers, operationId, CONTEXT, {
            holdReference: 'pi_held',
          }),
        ).toMatchObject({ finding });
        expect(await latest(operationId)).toMatchObject({
          finding,
          ofHold: charged === null ? null : 'CHARGED',
          holdCharge: charged === null ? null : { providerReference: 'pi_held', amount: charged },
          fact:
            finding === 'SUCCEEDED'
              ? { subject: 'CAPTURE', outcome: 'CONFIRMED', providerReference: 'pi_held', amount }
              : null,
        });
      }
    });

    test('G-COM-005-21: the platform fee of the charge is kept with the read, and only of that very hold', async () => {
      const fake = createScriptedPaymentProvider();
      const amount = USD(ASKED);
      const operationId = randomUUID();
      fake.scripts.capture.script(declinedAnswer('pi_hold'));
      await run(fake, capture(amount, operationId));
      const charge = (providerReference: string, platformFee: Money | null) =>
        succeed({
          found: true as const,
          subject: 'CAPTURE' as const,
          status: 'SUCCEEDED' as const,
          providerReference,
          amount,
          occurredAt: PROVIDER_TIME,
          platformFee,
        });
      for (const [answered, expected] of [
        [charge('pi_hold', USD(7n)), USD(7n)],
        [charge('pi_hold', USD(0n)), USD(0n)],
        [charge('pi_hold', null), null],
        [charge('pi_other', USD(7n)), null],
        [shows('DECLINED', 'pi_hold', null, 'CAPTURE'), null],
      ] as const) {
        fake.scripts.getPaymentStatus.script(answered);
        await readClosedCall(db(), fake.providers, operationId, CONTEXT, {
          ...SCOPE,
          holdReference: 'pi_hold',
        });
        expect((await latest(operationId))?.platformFee).toEqual(expected);
      }
      for (const sql of [
        'UPDATE platform.payment_closed_call_fees SET amount_minor = 1',
        'DELETE FROM platform.payment_closed_call_fees',
        'TRUNCATE platform.payment_closed_call_fees',
      ]) {
        await expect(db().transaction((tx) => tx.query(sql))).rejects.toThrow();
      }
    });

    test('FIX-COM-005 box 4: of the hold itself it also keeps "still there", and "charged" with the amount', async () => {
      const fake = createScriptedPaymentProvider();
      const amount = USD(ASKED);
      const operationId = randomUUID();
      fake.scripts.authorize.script(
        succeed({
          status: 'SUCCEEDED',
          providerReference: 'pi_kept',
          amount,
          occurredAt: PROVIDER_TIME,
        }),
      );
      await run(fake, {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: 'cus_1',
          paymentMethodReference: 'pm_1',
          amount,
        },
      });
      const less = USD(ASKED - 1n);
      for (const [answered, finding, showed, charged] of [
        [succeed({ found: false as const, holdStands: true as const }), 'NOTHING', 'HELD', null],
        [shows('SUCCEEDED', 'pi_kept', amount, 'CAPTURE'), 'NOTHING', 'CHARGED', amount],
        [shows('SUCCEEDED', 'pi_kept', less, 'CAPTURE'), 'NOTHING', 'CHARGED', less],
        [shows('SUCCEEDED', 'pi_other', amount, 'CAPTURE'), 'NOTHING', null, null],
        [shows('SUCCEEDED', 'pi_kept', null, 'CAPTURE'), 'NOTHING', null, null],
        [shows('PENDING', 'pi_kept', null, 'CAPTURE'), 'NOTHING', null, null],
        [succeed({ found: false as const }), 'NOTHING', null, null],
        [shows('DECLINED', 'pi_kept', null, 'CAPTURE'), 'DECLINED', null, null],
      ] as const) {
        fake.scripts.getPaymentStatus.script(answered);
        const read = await readClosedCall(db(), fake.providers, operationId, CONTEXT, {
          holdReference: 'pi_kept',
        });
        expect(read).toMatchObject({ finding });
        const kept = await latest(operationId);
        expect(kept).toMatchObject({
          finding,
          fact: null,
          ofHold: showed,
          holdCharge:
            charged === null
              ? null
              : {
                  subject: 'CAPTURE',
                  outcome: 'CONFIRMED',
                  providerReference: 'pi_kept',
                  amount: charged,
                  ask: { kind: 'RECORDED', operationId, amount },
                  needsConfirmation: true,
                },
        });
      }
      const inTable = (sql: string) =>
        db()
          .transaction((tx) => tx.query(sql))
          .then(
            () => undefined,
            (error: unknown) => error,
          );
      for (const sql of [
        'UPDATE platform.payment_closed_call_charges SET amount_minor = 1',
        'DELETE FROM platform.payment_closed_call_charges',
        'TRUNCATE platform.payment_closed_call_charges',
      ]) {
        expect(await inTable(sql), sql).toBeDefined();
      }
    });

    describe('G-COM-005-44: a hold that was answered with "pending"', () => {
      const amount = USD(ASKED);
      async function pendingHold(
        fake: ScriptedPaymentProvider,
        operation: 'authorize' | 'replaceAuthorization' = 'authorize',
        status: 'PENDING' | 'SUCCEEDED' = 'PENDING',
      ) {
        const operationId = randomUUID();
        fake.scripts[operation].script(
          succeed({ status, providerReference: 'pi_wait', amount, occurredAt: PROVIDER_TIME }),
        );
        const card = { customerReference: 'cus_1', paymentMethodReference: 'pm_1', amount };
        await run(
          fake,
          operation === 'authorize'
            ? { operation, input: { operationId, ...card } }
            : {
                operation,
                input: { operationId, ...card, replacedAuthorizationReference: 'pi_before' },
              },
        );
        return operationId;
      }
      const askHold = (
        fake: ScriptedPaymentProvider,
        operationId: string,
        holdReference = 'pi_wait',
      ) =>
        readClosedCall(db(), fake.providers, operationId, CONTEXT, {
          holdReference,
          pendingHold: true,
        });
      const stands = (heldAmount: Money, raisedBy?: string) =>
        succeed({
          found: false as const,
          holdStands: true as const,
          heldAmount,
          ...(raisedBy === undefined ? {} : { raisedBy }),
        });
      const nothing = succeed({ found: false as const });
      const never = (reference = 'pi_wait') =>
        succeed({
          found: true as const,
          subject: 'AUTHORIZATION' as const,
          status: 'DECLINED' as const,
          providerReference: reference,
          amount: null,
          occurredAt: PROVIDER_TIME,
        });

      test.each([
        ['authorize', 'AUTHORIZATION'],
        ['replaceAuthorization', 'AUTHORIZATION_REPLACEMENT'],
      ] as const)(
        '%s: made, cancelled and never completed are kept apart, and none of them reads as a charge',
        async (operation, subject) => {
          const fake = createScriptedPaymentProvider();
          const operationId = await pendingHold(fake, operation);
          for (const [answers, finding, ofHold, holdShown] of [
            [[stands(amount)], 'NOTHING', 'HELD', 'MADE'],
            [[stands(USD(ASKED - 1n))], 'NOTHING', 'HELD', null],
            [[stands(amount, randomUUID())], 'NOTHING', 'HELD', null],
            [[shows('DECLINED', 'pi_wait', null, 'CAPTURE')], 'DECLINED', null, 'CANCELED'],
            [[nothing, never()], 'DECLINED', null, 'UNFINISHED'],
            [[nothing, never('pi_other')], 'NOTHING', null, null],
            [[nothing, nothing], 'NOTHING', null, null],
            [[shows('SUCCEEDED', 'pi_wait', amount, 'CAPTURE')], 'NOTHING', 'CHARGED', null],
            [[shows('PENDING', 'pi_wait', null, 'CAPTURE')], 'NOTHING', null, null],
          ] as const) {
            fake.scripts.getPaymentStatus.script(...answers);
            const calls = fake.scripts.getPaymentStatus.callCount;
            expect(await askHold(fake, operationId)).toMatchObject({ finding, holdShown });
            expect(fake.scripts.getPaymentStatus.callCount - calls).toBe(answers.length);
            const kept = await latest(operationId);
            expect(kept).toMatchObject({ finding, ofHold, holdShown, fact: null });
            expect(kept?.holdMade ?? null).toEqual(
              holdShown === 'MADE'
                ? expect.objectContaining({
                    subject,
                    outcome: 'CONFIRMED',
                    providerReference: 'pi_wait',
                    amount,
                    // it stands since the provider's own answer, not since the look
                    occurredAt: PROVIDER_TIME,
                    needsConfirmation: true,
                  })
                : null,
            );
          }
        },
      );

      test('G-COM-005-39: a look by the version before the counter during a deploy ends "made", and is none itself', async () => {
        const fake = createScriptedPaymentProvider();
        const operationId = await pendingHold(fake);
        for (const byOldVersion of [false, true]) {
          fake.scripts.getPaymentStatus.script(stands(amount));
          await askHold(fake, operationId);
          if (byOldVersion) await forgetStart(operationId);
          expect(await latest(operationId)).toMatchObject(
            byOldVersion
              ? { finding: 'NOTHING', ofHold: null, holdShown: null, holdMade: null }
              : { finding: 'NOTHING', ofHold: 'HELD', holdShown: 'MADE' },
          );
        }
      });

      test('only the hold of a pending answer is looked for in this way, by its own reference', async () => {
        const fake = createScriptedPaymentProvider();
        const waits = await pendingHold(fake);
        await expect(askHold(fake, waits, 'pi_other')).rejects.toThrow(TypeError);
        const made = await pendingHold(fake, 'authorize', 'SUCCEEDED');
        await expect(askHold(fake, made)).rejects.toThrow(TypeError);
        const charge = randomUUID();
        fake.scripts.capture.script(
          succeed({
            status: 'PENDING',
            providerReference: 'pi_hold',
            amount,
            occurredAt: PROVIDER_TIME,
          }),
        );
        await run(fake, capture(amount, charge));
        await expect(askHold(fake, charge, 'pi_hold')).rejects.toThrow(TypeError);
        expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
        // an ordinary read of the same request says nothing about a status
        fake.scripts.getPaymentStatus.script(stands(amount));
        await readClosedCall(db(), fake.providers, waits, CONTEXT, { holdReference: 'pi_wait' });
        expect(await latest(waits)).toMatchObject({ holdShown: null, holdMade: null });
      });

      test('the database allows only the known values, only as they fit, and only for the request of a hold', async () => {
        const fake = createScriptedPaymentProvider();
        const hold = await pendingHold(fake);
        const refund = await declinedRefund(fake, 're_1');
        const keep = async (
          operationId: string,
          finding: string,
          showed: string | null,
          holdShown: string,
        ) => {
          const reference = finding === 'NOTHING' ? null : 'pi_wait';
          return db()
            .transaction((tx) =>
              tx.query(INSERT_CLOSED_CALL_READ_SQL, [
                operationId,
                finding,
                reference,
                reference === null ? null : PROVIDER_TIME.toISOString(),
                new Date().toISOString(),
                showed,
                null,
                null,
                holdShown,
              ]),
            )
            .then(
              () => 'kept',
              () => 'refused',
            );
        };
        for (const [operationId, finding, showed, holdShown, expected] of [
          [hold, 'NOTHING', 'HELD', 'MADE', 'kept'],
          [hold, 'DECLINED', null, 'CANCELED', 'kept'],
          [hold, 'DECLINED', null, 'UNFINISHED', 'kept'],
          [hold, 'NOTHING', null, 'MADE', 'refused'],
          [hold, 'DECLINED', null, 'MADE', 'refused'],
          [hold, 'SUCCEEDED', null, 'MADE', 'refused'],
          [hold, 'NOTHING', 'HELD', 'CANCELED', 'refused'],
          [hold, 'SUCCEEDED', null, 'UNFINISHED', 'refused'],
          [hold, 'NOTHING', 'HELD', 'SOMETHING', 'refused'],
          [refund, 'NOTHING', 'HELD', 'MADE', 'refused'],
          [refund, 'DECLINED', null, 'CANCELED', 'refused'],
        ] as const) {
          expect(
            await keep(operationId, finding, showed, holdShown),
            `${finding} ${String(showed)} ${holdShown}`,
          ).toBe(expected);
        }
      });
    });

    test('only a recorded refund, charge or hold is read, outside any transaction, and the reads are append only', async () => {
      const fake = createScriptedPaymentProvider();
      expect(await ask(fake, randomUUID())).toEqual({ kind: 'NOT_RECORDED' });
      // the company's money has its own read
      const payout: PaymentCallRequest = {
        operation: 'createPayout',
        input: {
          operationId: randomUUID(),
          payeeReference: 'acct_1',
          amount: USD(ASKED),
        },
      };
      fake.scripts.createPayout.script(declinedAnswer(null));
      await run(fake, payout);
      expect(await ask(fake, payout.input.operationId)).toEqual({ kind: 'NOT_RECORDED' });
      expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
      const operationId = await declinedRefund(fake, 're_mine');
      await expect(db().transaction(() => ask(fake, operationId))).rejects.toThrow(/transaction/);
      fake.scripts.getPaymentStatus.script(shows('SUCCEEDED', 're_mine'));
      await ask(fake, operationId);
      for (const sql of [
        "UPDATE platform.payment_closed_call_reads SET finding = 'DECLINED' WHERE operation_id = $1",
        'DELETE FROM platform.payment_closed_call_reads WHERE operation_id = $1',
      ]) {
        await expect(db().transaction((tx) => tx.query(sql, [operationId]))).rejects.toThrow();
      }
      expect(await latest(operationId)).toMatchObject({ finding: 'SUCCEEDED' });
    });

    test('a kept reference can hold neither a sentence nor an e-mail address', async () => {
      const operationId = await declinedRefund(createScriptedPaymentProvider(), 're_mine');
      const keep = (reference: string) =>
        db().transaction((tx) =>
          tx.query(
            `INSERT INTO platform.payment_closed_call_reads
               (operation_id, finding, provider_reference, provider_occurred_at, started_at, started_no)
             VALUES ($1, 'DECLINED', $2, now(), now(), nextval('platform.event_order_seq'))`,
            [operationId, reference],
          ),
        );
      for (const refused of ['', 'two words', 'person@example.test', 'r'.repeat(256)]) {
        await expect(keep(refused)).rejects.toMatchObject({
          code: 'DATABASE_CONSTRAINT_VIOLATION',
        });
      }
      await keep('re_mine');
      expect(await latest(operationId)).toMatchObject({ finding: 'DECLINED' });
    });
  });

  /** G-COM-005-62: what the provider answered is known, so saving it waits longer for a lock than other steps. */
  describe('an answer behind a lock that is held for longer than the limit', () => {
    let limited: Database | undefined;
    const ltd = (): Database => {
      if (limited === undefined) throw new Error('database not initialised');
      return limited;
    };
    beforeAll(() => {
      limited = createDatabase({
        lockWaitMs: 200,
        config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 'test',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
      });
    });
    afterAll(() => limited?.close());

    /** Another step holds the call's row; the promise it answers ends with that step. */
    async function holdCall(
      operationId: string,
      // longer than three tries at the ordinary limit
      ms = 1_500,
    ): Promise<{ readonly over: Promise<void> }> {
      let taken: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        taken = resolve;
      });
      const over = db().transaction(async (tx) => {
        await tx.query(
          'SELECT 1 FROM platform.payment_provider_calls WHERE operation_id = $1 FOR UPDATE',
          [operationId],
        );
        taken();
        await new Promise((resolve) => setTimeout(resolve, ms));
      });
      await held;
      return { over };
    }
    const stateOf = (operationId: string) =>
      db().transaction(async (tx) => (await readPaymentCall(tx, operationId))?.status);

    test('the answer of a call that was just sent is saved, at the first try', async () => {
      const fake = createScriptedPaymentProvider();
      const call = capture();
      const { operationId } = call.input;
      let holding: { readonly over: Promise<void> } | undefined;
      const { gateway } = fake;
      const providers = registerPaymentProviders({
        gateway: {
          ...gateway,
          capture: async (...args) => {
            holding = await holdCall(operationId);
            return gateway.capture(...args);
          },
        },
        payouts: fake.payouts,
      });
      fake.scripts.capture.script(answer('ch_lock_1', 12_550n));
      const outcome = await callPaymentProvider(ltd(), providers, call, CONTEXT);
      expect(outcome).toMatchObject({ kind: 'RESULT', result: { status: 'SUCCEEDED' } });
      await holding?.over;
      expect(await stateOf(operationId)).toBe('SUCCEEDED');
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('the answer that a later check reads is saved too, although the call is held for longer than the three seconds of the API', async () => {
      const fake = createScriptedPaymentProvider();
      const call = capture(USD(12_550n));
      const { operationId } = call.input;
      fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
      await callPaymentProvider(db(), fake.providers, call, CONTEXT);
      expect(await stateOf(operationId)).toBe('UNKNOWN');
      const asApi = createDatabase({
        lockWaitMs: LOCK_WAIT_MS.API,
        config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 'test',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
      });
      try {
        let holding: { readonly over: Promise<void> } | undefined;
        const { gateway } = fake;
        const providers = registerPaymentProviders({
          gateway: {
            ...gateway,
            getPaymentStatus: async (...args) => {
              holding = await holdCall(operationId, LOCK_WAIT_MS.API + 600);
              return gateway.getPaymentStatus(...args);
            },
          },
          payouts: fake.payouts,
        });
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'CAPTURE',
            status: 'SUCCEEDED',
            providerReference: 'ch_lock_3',
            amount: USD(12_550n),
            occurredAt: new Date(),
          }),
        );
        const outcome = await resolvePaymentCall(asApi, providers, operationId, CONTEXT);
        await holding?.over;
        expect(outcome).toMatchObject({ kind: 'RESOLVED', result: { status: 'SUCCEEDED' } });
        expect(await stateOf(operationId)).toBe('SUCCEEDED');
        expect(fake.scripts.capture.callCount).toBe(1);
      } finally {
        await asApi.close();
      }
    });

    test('the claim before the send keeps the short limit: nothing is sent, and it can be sent afterwards', async () => {
      const fake = createScriptedPaymentProvider();
      const call = capture();
      const intent = call.input.operationId;
      await db().transaction((tx) =>
        tx.query('INSERT INTO platform.p37_probe_intent (operation_id) VALUES ($1)', [intent]),
      );
      const beforeSend = async (tx: Transaction) => {
        await tx.query(
          'SELECT 1 FROM platform.p37_probe_intent WHERE operation_id = $1 FOR UPDATE',
          [intent],
        );
      };
      let release: () => void = () => undefined;
      let taken: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        taken = resolve;
      });
      const holding = db().transaction(async (tx) => {
        await beforeSend(tx);
        taken();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      await held;
      await expect(
        callPaymentProvider(ltd(), fake.providers, call, CONTEXT, { beforeSend }),
      ).rejects.toMatchObject({ code: 'DATABASE_SERIALIZATION_FAILURE' });
      release();
      await holding;
      expect(fake.scripts.capture.callCount).toBe(0);
      expect(await stateOf(intent)).toBeUndefined();
      fake.scripts.capture.script(answer('ch_lock_2', 12_550n));
      await callPaymentProvider(ltd(), fake.providers, call, CONTEXT, { beforeSend });
      expect(fake.scripts.capture.callCount).toBe(1);
      expect(await stateOf(intent)).toBe('SUCCEEDED');
    });
  });
});
