import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter, defineRoute } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';

/**
 * FIX-API-005 end to end (AC-01, decisions D6 and D7) on the real pipeline and database: a webhook
 * test route whose handler stands in for an owning domain, recording its own row and appending a
 * registered event through the transactional outbox in the receipt's transaction. The event is the
 * one registered today, used as a probe; a real handler appends its own domain's events.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-API-005 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PROBE = 'operations.api005_provider_event';
const SECRET = 'api005-integration-secret';
const USER = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
/**
 * A fixture `user` actor (ADR-0012 R3). A real provider webhook writes as its adapter's registered
 * `webhook` system actor (R4), whose registry entry arrives with the first provider adapter.
 */
const ACTOR = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5c';
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-API-005 webhook delivery against the real database', () => {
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
      migrations: [
        migrationSql('0003_outbox-events.sql'),
        migrationSql('0004_idempotency-records.sql'),
        migrationSql('0005_outbox-dispatch.sql'),
      ],
      probeTables: [
        { name: PROBE, columns: 'id bigserial PRIMARY KEY, provider_event_id text NOT NULL' },
      ],
      tables: ['platform.job_failures', 'platform.outbox_events', 'platform.idempotency_records'],
      functions: ['platform.outbox_events_event_immutable()'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });
    server = createApiServer({
      router: createRouter([
        defineRoute({
          method: 'POST',
          path: '/webhooks/payments/acme',
          operationId: 'receiveAcmePaymentsWebhook',
          auth: 'signature',
          body: 'raw',
          webhook: {
            namespace: 'payments',
            provider: 'acme',
            verifier: createTestWebhookVerifier({ secret: SECRET }),
          },
          handle: async ({ webhook, transaction }) => {
            if (webhook === undefined || transaction === undefined) throw new Error('unreachable');
            // the owning domain's record and its event, in the receipt's transaction (D7)
            await transaction.query(`INSERT INTO ${PROBE} (provider_event_id) VALUES ($1)`, [
              webhook.eventId,
            ]);
            await outbox.append(transaction, {
              event_type: 'fixora.customer_identity.consent_granted',
              event_version: 1,
              producer: 'customer-identity',
              aggregate_type: 'User',
              aggregate_id: USER,
              occurred_at: new Date('2026-10-31T09:15:00Z'),
              actor_type: 'user',
              actor_id: ACTOR,
              market_id: null,
              causation_id: null,
              payload: {
                user_id: USER,
                household_id: null,
                consent_type: 'marketing',
                scope: 'homeowner_account',
                status: 'granted',
                effective_at: '2026-10-31T09:15:00Z',
              },
            });
            return { status: 202, data: { event_id: webhook.eventId, duplicate: false } };
          },
        }),
      ]),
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

  const deliver = (id: string, signature?: string) => {
    const body = JSON.stringify({ id, type: 'payment.captured', data: { amount_minor: 100 } });
    return fetch(`${base}/webhooks/payments/acme`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TEST_SIGNATURE_HEADER]: signature ?? signTestWebhook(SECRET, body),
      },
      body,
    });
  };
  const count = async (sql: string, params: string[] = []) =>
    (await adm().rows<{ n: string }>(sql, params))[0]?.n;
  const records = (id: string) =>
    count(`SELECT count(*)::text AS n FROM ${PROBE} WHERE provider_event_id = $1`, [id]);
  const events = () => count('SELECT count(*)::text AS n FROM platform.outbox_events');

  test('AC-01: an invalid signature records and applies nothing', async () => {
    const refused = await deliver('evt_forged', 'f'.repeat(64));
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ error: { code: 'WEBHOOK_SIGNATURE_INVALID' } });
    expect(await records('evt_forged')).toBe('0');
    expect(await events()).toBe('0');
    expect(await count('SELECT count(*)::text AS n FROM platform.idempotency_records')).toBe('0');
  });

  test('AC-01: a delivery, its repeats and five parallel copies produce one record and one outbox event', async () => {
    expect((await deliver('evt_once')).status).toBe(202);
    for (let i = 0; i < 2; i += 1) {
      const again = await deliver('evt_once');
      expect(await again.json()).toMatchObject({ data: { duplicate: true } });
    }
    const parallel = await Promise.all(Array.from({ length: 5 }, () => deliver('evt_parallel')));
    const bodies = (await Promise.all(parallel.map((r) => r.json()))) as {
      data?: { duplicate: boolean };
      error?: { code: string; retryable: boolean };
    }[];
    // each copy is accepted once, answered as a duplicate, or told at once to retry (never left waiting)
    expect(bodies.filter((b) => b.data?.duplicate === false)).toHaveLength(1);
    for (const [index, body] of bodies.entries()) {
      if (body.error === undefined) expect(parallel[index]?.status).toBe(202);
      else
        expect([parallel[index]?.status, body.error.code, body.error.retryable]).toEqual([
          409,
          'WEBHOOK_DELIVERY_IN_PROGRESS',
          true,
        ]);
    }
    expect(await records('evt_once')).toBe('1');
    expect(await records('evt_parallel')).toBe('1');
    expect(await events()).toBe('2'); // handed off once each, for the dispatcher to deliver asynchronously
    expect(
      await adm().rows(
        "SELECT operation, idempotency_key, status FROM platform.idempotency_records WHERE operation LIKE 'webhook:%' ORDER BY idempotency_key",
      ),
    ).toEqual([
      { operation: 'webhook:payments.acme', idempotency_key: 'evt_once', status: 'completed' },
      { operation: 'webhook:payments.acme', idempotency_key: 'evt_parallel', status: 'completed' },
    ]);
  });
});
