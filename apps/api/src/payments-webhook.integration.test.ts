import { randomUUID } from 'node:crypto';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { money } from '@fixora/money';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import {
  type PaymentWebhookFact,
  callPaymentProvider,
  isPaymentProviderFact,
} from '@fixora/platform-payments';
import { createScriptedPaymentProvider, fail } from '@fixora/platform-payments/testing';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { paymentWebhookRoutes } from './routes/payments-webhook.js';

/**
 * FIX-COM-006 Part 1 acceptance criterion "a test webhook is verified once, a duplicate is answered
 * as duplicate, a bad signature is refused with WEBHOOK_SIGNATURE_INVALID", on the real pipeline and
 * database: the payments webhook route composed with the test verifier only (a made-up scheme, never
 * a provider's), its handler turning the verified event into a minted provider fact and handing it to
 * a recorder that stands in for Commerce's (FIX-COM-004), in the receipt's transaction.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-COM-006 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

/**
 * The suite's own probe table, named per process (second review): a stale table of an earlier run or
 * a concurrent run on the same database can never collide with it. Build the platform packages before
 * running (`pnpm build`), and point `DATABASE_URL` at a test database of its own.
 */
const PROBE = `operations.com006_payment_event_${String(process.pid)}`;
const SECRET = 'com006-integration-secret';
const AT = new Date('2026-11-25T10:00:00.000Z');
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-COM-006 payments webhook ingress against the real database', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';
  const delivered: PaymentWebhookFact[] = [];
  const acknowledged: unknown[] = [];
  const changedPayees: unknown[] = [];
  const unreadable: unknown[] = [];
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    // the bundled set: the receipt table and the provider-call record the fact is joined to (A1)
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      probeTables: [
        {
          name: PROBE,
          columns:
            'event_id text PRIMARY KEY, subject text NOT NULL, outcome text NOT NULL, ask text NOT NULL, provider_occurred_at timestamptz',
        },
      ],
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database,
          // G-COM-006-3: observed after the receipt commits, by type and id only
          acknowledged: (event) => acknowledged.push(event),
          // the owning domain's record, in the receipt's transaction (FIX-COM-004 builds Commerce's)
          payeeChanged: async (change) => {
            // the receipt is committed by then, so a step that is lost is not delivered again
            const marked = await adm().rows(
              "SELECT 1 FROM platform.idempotency_records WHERE operation = 'webhook:payments.acme' AND idempotency_key = 'evt_payee_1'",
            );
            changedPayees.push({ ...change, receiptCommitted: marked.length === 1 });
          },
          recorder: {
            recordUnreadable: async (transaction, event) => {
              unreadable.push(event);
              if (event.eventType === 'fails') throw new Error('the domain could not write');
              await transaction.query(
                `INSERT INTO ${PROBE} (event_id, subject, outcome, ask) VALUES ($1, 'NONE', 'NONE', 'NONE')`,
                [event.eventId],
              );
              return 'TOLD';
            },
            record: async (transaction, delivery) => {
              delivered.push(delivery);
              await transaction.query(
                `INSERT INTO ${PROBE} (event_id, subject, outcome, ask, provider_occurred_at) VALUES ($1, $2, $3, $4, $5)`,
                [
                  delivery.eventId,
                  delivery.fact.subject,
                  delivery.fact.outcome,
                  delivery.fact.ask.kind,
                  delivery.fact.occurredAt,
                ],
              );
              return 'RECORDED';
            },
          },
        }),
      ),
      logger,
      database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  });

  afterAll(async () => {
    try {
      await server?.close(1000);
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const body = (id: string, data: unknown) => JSON.stringify({ id, type: 'charge.captured', data });
  /** The normalised payload a payment adapter's verifier returns (`readPaymentWebhook`'s shape). */
  const capture = {
    subject: 'CAPTURE',
    outcome: 'CONFIRMED',
    provider_reference: 'ch_1',
    amount: { amount_minor: 12_550, currency: 'USD' },
    occurred_at: AT.toISOString(),
  };
  const deliver = (text: string, signature?: string) =>
    fetch(`${base}/webhooks/payments/acme`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signature ?? signTestWebhook(SECRET, text),
      },
      body: text,
    });
  const rows = (id: string) =>
    adm().rows<{
      subject: string;
      outcome: string;
      ask: string;
      provider_occurred_at: Date | null;
    }>(`SELECT subject, outcome, ask, provider_occurred_at FROM ${PROBE} WHERE event_id = $1`, [
      id,
    ]);
  const receipts = (id: string) =>
    adm().rows(
      "SELECT idempotency_key FROM platform.idempotency_records WHERE operation = 'webhook:payments.acme' AND idempotency_key = $1",
      [id],
    );

  test('a bad or missing signature is refused with WEBHOOK_SIGNATURE_INVALID; nothing is recorded', async () => {
    for (const signature of ['f'.repeat(64), '']) {
      const refused = await deliver(body('evt_forged', capture), signature);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ error: { code: 'WEBHOOK_SIGNATURE_INVALID' } });
    }
    expect(await rows('evt_forged')).toEqual([]);
    expect(await receipts('evt_forged')).toEqual([]);
  });

  test('a verified delivery is applied once, as a minted fact with the provider time; a repeat is a duplicate', async () => {
    const text = body('evt_capture_1', capture);
    const first = await deliver(text);
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({
      data: { event_id: 'evt_capture_1', duplicate: false },
    });
    const again = await deliver(text);
    expect(again.status).toBe(202);
    expect(await again.json()).toMatchObject({
      data: { event_id: 'evt_capture_1', duplicate: true },
    });
    // no call record holds ch_1 here: the fact is HELD, so Commerce will not apply it yet (M3)
    expect(await rows('evt_capture_1')).toEqual([
      { subject: 'CAPTURE', outcome: 'CONFIRMED', ask: 'HELD', provider_occurred_at: AT },
    ]);
    const facts = delivered.filter((d) => d.eventId === 'evt_capture_1');
    expect(facts).toHaveLength(1);
    expect(isPaymentProviderFact(facts[0]?.fact)).toBe(true);
    expect(facts[0]?.fact.origin).toEqual({
      kind: 'PROVIDER_EVENT',
      source: 'payments.acme',
      eventId: 'evt_capture_1',
    });
  });

  test('a verified but malformed payload is WEBHOOK_PAYLOAD_INVALID; its receipt is released for the resend', async () => {
    const refused = await deliver(body('evt_malformed', { ...capture, subject: 'CHARGE' }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: 'WEBHOOK_PAYLOAD_INVALID' } });
    expect(await receipts('evt_malformed')).toEqual([]);
    const resent = await deliver(body('evt_malformed', capture));
    expect(await resent.json()).toMatchObject({ data: { duplicate: false } });
    expect(await rows('evt_malformed')).toHaveLength(1);
  });

  test('an acknowledged-only event is marked received and answered 2xx, with nothing recorded or applied (G-COM-006-3)', async () => {
    const text = body('evt_ack_1', { acknowledged_only: 'PAYOUT_NOT_ASKED' });
    const first = await deliver(text);
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({
      data: { event_id: 'evt_ack_1', duplicate: false },
    });
    // the receipt is marked, so a redelivery is a duplicate and the provider stops retrying
    expect(await receipts('evt_ack_1')).toHaveLength(1);
    const again = await deliver(text);
    expect(again.status).toBe(202);
    expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    // no business record, no fact, one observation of the event's labels only
    expect(await rows('evt_ack_1')).toEqual([]);
    expect(delivered.filter((d) => d.eventId === 'evt_ack_1')).toEqual([]);
    expect(acknowledged).toEqual([
      {
        provider: 'acme',
        eventId: 'evt_ack_1',
        eventType: 'charge.captured',
        reason: 'PAYOUT_NOT_ASKED',
      },
    ]);
    // a payload that is not exactly the acknowledged shape is still refused
    const malformed = await deliver(
      body('evt_ack_bad', { acknowledged_only: 'PAYOUT_NOT_ASKED', subject: 'CAPTURE' }),
    );
    expect(malformed.status).toBe(400);
  });

  test('an unreadable event is recorded once in the receipt transaction, answered 2xx, and can be read later (G-COM-006-3)', async () => {
    // what the provider's verifier answers: a receipt id of its own, and the event's labels
    const labels = { unreadable_event: 'evt_new_shape', account_reference: 'acct_1' };
    const text = body('evt_new_shape#unreadable', labels);
    const first = await deliver(text);
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({
      data: { event_id: 'evt_new_shape#unreadable', duplicate: false },
    });
    expect(await (await deliver(text)).json()).toMatchObject({ data: { duplicate: true } });
    expect(unreadable).toEqual([
      {
        provider: 'acme',
        eventId: 'evt_new_shape',
        eventType: 'charge.captured',
        accountReference: 'acct_1',
      },
    ]);
    expect(await rows('evt_new_shape')).toHaveLength(1);
    expect(delivered.filter((d) => d.eventId.startsWith('evt_new_shape'))).toEqual([]);
    await vi.waitFor(() => {
      expect(acknowledged).toContainEqual({
        provider: 'acme',
        eventId: 'evt_new_shape',
        eventType: 'charge.captured',
        reason: 'UNREADABLE_TOLD',
      });
    });
    // its receipt is not the event's own, so the event is still new to a version that can read it
    expect(await receipts('evt_new_shape#unreadable')).toHaveLength(1);
    expect(await receipts('evt_new_shape')).toEqual([]);
    // a payload that is not exactly that shape is refused as before
    const more = body('evt_new_shape_bad', { ...labels, subject: 'CAPTURE' });
    expect((await deliver(more)).status).toBe(400);
  });

  test('when a person could not be told, the receipt goes too and the provider sends it again', async () => {
    const text = JSON.stringify({
      id: 'evt_untold#unreadable',
      type: 'fails',
      data: { unreadable_event: 'evt_untold', account_reference: 'acct_1' },
    });
    expect((await deliver(text)).status).toBe(500);
    expect(await receipts('evt_untold#unreadable')).toEqual([]);
  });

  test('a changed account is only asked about, once, after its receipt committed (G-COM-002-7)', async () => {
    const text = body('evt_payee_1', { payee_changed: 'acct_1' });
    expect((await deliver(text)).status).toBe(202);
    await vi.waitFor(() => {
      expect(changedPayees).toEqual([
        { provider: 'acme', payeeReference: 'acct_1', receiptCommitted: true },
      ]);
    });
    expect(await (await deliver(text)).json()).toMatchObject({ data: { duplicate: true } });
    expect(changedPayees).toHaveLength(1);
    expect(await rows('evt_payee_1')).toEqual([]);
    expect(delivered.filter((d) => d.eventId === 'evt_payee_1')).toEqual([]);
    // what the report says about the account is never taken: such a payload is refused
    const more = body('evt_payee_bad', { payee_changed: 'acct_1', status: 'ACTIVE' });
    expect((await deliver(more)).status).toBe(400);
  });

  test('a confirmed payload without the amount reaches the record as an UNKNOWN fact', async () => {
    expect((await deliver(body('evt_ambiguous', { ...capture, amount: null }))).status).toBe(202);
    expect((await rows('evt_ambiguous'))[0]?.outcome).toBe('UNKNOWN');
  });
});

/**
 * Second review B1: each delivery holds one pool connection for its receipt; the join to the
 * provider-call record is a read on that same connection, so N concurrent deliveries complete with a
 * request pool far smaller than N (with no acquire timeout, a second connection taken inside the
 * receipt would wait forever once the pool is full).
 */
describe('FIX-COM-006 second review B1: concurrent deliveries on a saturated pool', () => {
  const CONNECTIONS = 2;
  const DELIVERIES = 8;
  let database: Database | undefined;
  let adminDatabase: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    const config = { DATABASE_URL: new SecretValue(testDatabaseUrl()) };
    adminDatabase = createDatabase({ lockWaitMs: 'none', config, logger });
    admin = createDatabaseTestAdmin(adminDatabase, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    database = createDatabase({ lockWaitMs: 'none', config, logger, pool: { max: CONNECTIONS } });
    server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database,
          payeeChanged: () => Promise.resolve(),
          recorder: {
            record: () => Promise.resolve('RECORDED'),
            recordUnreadable: () => Promise.resolve('TOLD'),
          },
        }),
      ),
      logger,
      database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  });

  afterAll(async () => {
    try {
      await server?.close(1000);
      await admin?.tearDown();
    } finally {
      await database?.close();
      await adminDatabase?.close();
    }
  });

  test(`${String(DELIVERIES)} concurrent deliveries complete with ${String(CONNECTIONS)} connections`, async () => {
    const send = (index: number) => {
      const text = JSON.stringify({
        id: `evt_saturate_${String(index)}`,
        type: 'refund.updated',
        data: {
          subject: 'REFUND',
          outcome: 'CONFIRMED',
          provider_reference: `re_saturate_${String(index)}`,
          amount: { amount_minor: 100, currency: 'USD' },
          occurred_at: AT.toISOString(),
        },
      });
      return fetch(`${base}/webhooks/payments/acme`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, text),
        },
        body: text,
      });
    };
    const started = Date.now();
    const answers = await Promise.all(Array.from({ length: DELIVERIES }, (_, i) => send(i)));
    expect(answers.map((r) => r.status)).toEqual(Array.from({ length: DELIVERIES }, () => 202));
    // well inside the request deadline: nobody waited for a connection that never came
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

/**
 * Third review minor 1: the after-commit settlement under load and on its failure paths, on the real
 * pipeline. Eight calls whose answers were lost, eight matching deliveries at once on a pool of two:
 * all accepted and all eight call records settled by the webhook. A recorder that throws rolls the
 * receipt back and runs no hook; a redelivered event runs no hook; a hook that throws is logged and the
 * delivery is still accepted.
 */
describe('FIX-COM-006 third review: the after-commit settlement', () => {
  const CONNECTIONS = 2;
  const CALLS = 8;
  const sink = createMemorySink();
  let full: Database | undefined;
  let small: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let broken: ApiServer | undefined;
  let base = '';
  let brokenBase = '';
  let settlements = 0;
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const fake = createScriptedPaymentProvider({ provider: 'acme' });
  const CONTEXT = { correlationId: 'com006-api', cancellation: { aborted: false } };

  beforeAll(async () => {
    const logger = createLogger({ identity, sink });
    const config = { DATABASE_URL: new SecretValue(testDatabaseUrl()) };
    full = createDatabase({ lockWaitMs: 'none', config, logger });
    admin = createDatabaseTestAdmin(full, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    small = createDatabase({ lockWaitMs: 'none', config, logger, pool: { max: CONNECTIONS } });
    const pool = small;
    // the settlement's database, counted: each after-commit step opens one transaction
    const counted = {
      transaction: <T>(
        fn: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<T>,
      ) => {
        settlements += 1;
        return pool.transaction(fn);
      },
    } as unknown as Database;
    server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database: counted,
          payeeChanged: () => Promise.resolve(),
          recorder: {
            recordUnreadable: () => Promise.resolve('TOLD'),
            record: (_tx, delivery) =>
              delivery.eventId === 'evt_throw'
                ? Promise.reject(new Error('the owning domain refused to record'))
                : Promise.resolve('RECORDED'),
          },
        }),
      ),
      logger,
      database: small,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
    broken = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database: { transaction: () => Promise.reject(new Error('settlement down')) } as never,
          payeeChanged: () => Promise.resolve(),
          recorder: {
            record: () => Promise.resolve('RECORDED'),
            recordUnreadable: () => Promise.resolve('TOLD'),
          },
        }),
      ),
      logger,
      database: small,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    brokenBase = `http://127.0.0.1:${String((await broken.listen(0, '127.0.0.1')).port)}`;
  });

  afterAll(async () => {
    try {
      await server?.close(1000);
      await broken?.close(1000);
      await admin?.tearDown();
    } finally {
      await small?.close();
      await full?.close();
    }
  });

  /** A capture whose answer was lost: an UNKNOWN call record. */
  async function lostCapture(amount: bigint): Promise<string> {
    const operationId = randomUUID();
    if (full === undefined) throw new Error('database not initialised');
    // a throw after the call may have gone out: the answer is unknown (ADR-0019 PC-4)
    fake.scripts.capture.script(fail(new Error('connection lost after sending')));
    await callPaymentProvider(
      full,
      fake.providers,
      {
        operation: 'capture',
        input: {
          operationId,
          authorizationReference: 'pi_1',
          amount: money(amount, 'USD'),
          platformFee: money(0n, 'USD'),
        },
      },
      CONTEXT,
    );
    return operationId;
  }
  // the wire integer of ADR-0018 M-7: cents as JSON
  const send = (target: string, eventId: string, operationId: string, cents: number) => {
    const text = JSON.stringify({
      id: eventId,
      type: 'charge.captured',
      data: {
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        provider_reference: `ch_${eventId}`,
        amount: { amount_minor: cents, currency: 'USD' },
        occurred_at: AT.toISOString(),
        operation_id: operationId,
      },
    });
    return fetch(`${target}/webhooks/payments/acme`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, text),
      },
      body: text,
    });
  };
  const state = async (operationId: string) =>
    (
      await adm().rows<{ state: string; settled_by: string | null }>(
        'SELECT state, settled_by FROM platform.payment_provider_calls WHERE operation_id = $1',
        [operationId],
      )
    )[0];
  async function settledByEvent(ids: readonly string[]): Promise<boolean> {
    for (let i = 0; i < 50; i += 1) {
      const rows = await Promise.all(ids.map((id) => state(id)));
      if (rows.every((r) => r?.settled_by === 'EVENT')) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  test(`${String(CALLS)} lost answers settled by ${String(CALLS)} deliveries at once on ${String(CONNECTIONS)} connections`, async () => {
    const ids: string[] = [];
    for (let i = 0; i < CALLS; i += 1) ids.push(await lostCapture(BigInt(1_000 + i)));
    const answers = await Promise.all(
      ids.map((id, i) => send(base, `evt_load_${String(i)}`, id, 1_000 + i)),
    );
    expect(answers.map((r) => r.status)).toEqual(ids.map(() => 202));
    expect(await settledByEvent(ids)).toBe(true);
  });

  test('a throwing recorder rolls the receipt back and runs no hook: the call stays unknown', async () => {
    const id = await lostCapture(2_000n);
    const before = settlements;
    expect((await send(base, 'evt_throw', id, 2_000)).status).toBe(500);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settlements).toBe(before);
    expect(await state(id)).toMatchObject({ state: 'UNKNOWN', settled_by: null });
  });

  test('a redelivered event runs no hook', async () => {
    const id = await lostCapture(3_000n);
    expect((await send(base, 'evt_redeliver', id, 3_000)).status).toBe(202);
    expect(await settledByEvent([id])).toBe(true);
    const before = settlements;
    const again = await send(base, 'evt_redeliver', id, 3_000);
    expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settlements).toBe(before);
  });

  test('a throwing hook is logged; the delivery is still accepted and the call stays unknown', async () => {
    const id = await lostCapture(4_000n);
    expect((await send(brokenBase, 'evt_hook_fails', id, 4_000)).status).toBe(202);
    for (let i = 0; i < 30; i += 1) {
      if (sink.records.some((r) => r.message === 'api after-commit hook failed')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(sink.records.some((r) => r.message === 'api after-commit hook failed')).toBe(true);
    expect((await state(id))?.state).toBe('UNKNOWN');
  });
});
