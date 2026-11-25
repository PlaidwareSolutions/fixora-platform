import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { type PaymentWebhookFact, isPaymentProviderFact } from '@fixora/platform-payments';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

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
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    database = createDatabase({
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
          // the owning domain's record, in the receipt's transaction (FIX-COM-004 builds Commerce's)
          recorder: {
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
    base = `http://127.0.0.1:${String((await server.listen(0)).port)}`;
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
    adminDatabase = createDatabase({ config, logger });
    admin = createDatabaseTestAdmin(adminDatabase, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    database = createDatabase({ config, logger, pool: { max: CONNECTIONS } });
    server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database,
          recorder: { record: () => Promise.resolve() },
        }),
      ),
      logger,
      database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0)).port)}`;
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
