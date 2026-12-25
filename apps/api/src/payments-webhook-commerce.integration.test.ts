import { composeCommerceApplication } from '@fixora/domain-commerce/application';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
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
 * FIX-COM-004 Part 2 (plan P2-D4, P2-D8; FIX-COM-006 second review B1) on the real pipeline and
 * database: the payments webhook route with the test verifier only (a made-up scheme, never a
 * provider's) and Commerce's own recorder, composed here for the test (no deployable composes it:
 * OD-W6-17). The receipt, the provider event and the fact Commerce keeps commit together; a resend
 * and a re-signed changed body under the same event id are answered as duplicates and record
 * nothing more. The application of joined facts is proven in Commerce's own suite.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-COM-004 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const SECRET = 'com004-integration-secret';
const AT = new Date('2026-11-28T10:00:00.000Z');
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-COM-004 Part 2: the payments webhook route with Commerce recorder', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';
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
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const commerce = composeCommerceApplication({
      database,
      logger,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
      }),
    });
    server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes({
          provider: 'acme',
          verifier: createTestWebhookVerifier({ secret: SECRET }),
          database,
          recorder: commerce.providerWebhooks.recorder,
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

  const body = (id: string, data: unknown) => JSON.stringify({ id, type: 'payment.fact', data });
  const deliver = (text: string) =>
    fetch(`${base}/webhooks/payments/acme`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, text),
      },
      body: text,
    });
  const capture = (minor: number) => ({
    subject: 'CAPTURE',
    outcome: 'CONFIRMED',
    provider_reference: 'ch_route_1',
    amount: { amount_minor: minor, currency: 'USD' },
    occurred_at: AT.toISOString(),
    operation_id: null,
  });
  const recorded = (eventId: string) =>
    adm().rows<{ event_kind: string; occurred_at: Date; disposition: string; amount: string }>(
      `SELECT e.event_kind, e.occurred_at, f.disposition, a.amount_minor::text AS amount
         FROM commerce.provider_events e
         JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
         LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = e.id
        WHERE e.provider = 'acme' AND e.provider_event_id = $1`,
      [eventId],
    );

  test('a verified delivery is recorded with its fact in the receipt; a resend and a re-signed changed body record nothing more', async () => {
    const first = await deliver(body('evt_route_1', capture(12_550)));
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({
      data: { event_id: 'evt_route_1', duplicate: false },
    });
    // no call record holds the reference: the fact is HELD, never applied (ADR-0019 PC-7)
    expect(await recorded('evt_route_1')).toEqual([
      { event_kind: 'CAPTURE_CONFIRMED', occurred_at: AT, disposition: 'HELD', amount: '12550' },
    ]);
    for (const text of [body('evt_route_1', capture(12_550)), body('evt_route_1', capture(99))]) {
      const again = await deliver(text);
      expect(again.status).toBe(202);
      expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    }
    expect(await recorded('evt_route_1')).toHaveLength(1);
  });

  test('a dispute is recorded and kept for a person; nothing is published', async () => {
    const dispute = {
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      provider_reference: 'dp_route_1',
      amount: { amount_minor: 100, currency: 'USD' },
      occurred_at: AT.toISOString(),
    };
    expect((await deliver(body('evt_route_2', dispute))).status).toBe(202);
    expect((await recorded('evt_route_2'))[0]?.disposition).toBe('KEPT');
    expect(
      await adm().rows(
        "SELECT 1 FROM platform.outbox_events WHERE event_type LIKE 'fixora.commerce.%'",
      ),
    ).toEqual([]);
  });
});
