import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from './test-support/access.js';
import { createRouter, defineRoute } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';

/**
 * FIX-API-003 end to end (AC-01): an idempotent test route on the real pipeline and the real
 * database named by `DATABASE_URL`; its effect is a probe row written through `request.transaction`.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-API-003 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const PROBE = 'operations.api003_http_probe';
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-API-003 idempotent route against the real database', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let server: ApiServer | undefined;
  let base = '';

  beforeAll(async () => {
    const logger = createLogger({ identity, sink: createMemorySink() });
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [migrationSql('0004_idempotency-records.sql')],
      probeTables: [{ name: PROBE, columns: 'id text PRIMARY KEY, name text NOT NULL' }],
      tables: ['platform.idempotency_records'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    server = createApiServer({
      router: createRouter([
        defineRoute({
          method: 'POST',
          path: '/api/v1/things',
          operationId: 'createThing',
          auth: 'authenticated',
          access: TEST_ROUTE_ACCESS,
          body: 'json',
          idempotency: 'required',
          handle: async (request) => {
            const name = (request.body as { name: string }).name;
            const result = await request.transaction?.query<{ id: string }>(
              `INSERT INTO ${PROBE} (id, name) VALUES (gen_random_uuid()::text, $1) RETURNING id`,
              [name],
            );
            return { status: 201, data: { id: result?.rows[0]?.id ?? null, name } };
          },
        }),
      ]),
      logger,
      database,
      provider: createFakeAuthenticationProvider({
        credentials: { 'token-1': { subject: 'user-1' } },
      }),
      authorizer: TEST_ROUTE_AUTHORIZER,
      actorResolver: createStubActorResolver(),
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

  const post = (key: string, name: string) =>
    fetch(`${base}/api/v1/things`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token-1',
        'idempotency-key': key,
      },
      body: JSON.stringify({ name }),
    });
  const rows = async (name: string) =>
    (
      await admin?.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${PROBE} WHERE name = $1`, [
        name,
      ])
    )?.[0]?.n;

  test('a retried request replays the committed result, a reused key with another body is refused, and one row exists', async () => {
    const first = await post('key-00000201', 'a');
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { data: { id: string } };
    const retry = await post('key-00000201', 'a');
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotency-replayed')).toBe('true');
    expect(((await retry.json()) as { data: { id: string } }).data.id).toBe(firstBody.data.id);
    const reused = await post('key-00000201', 'b');
    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(await rows('a')).toBe('1');
    expect(await rows('b')).toBe('0');
  });

  test('parallel retries of one request produce one row: one applied, the others replayed or in progress', async () => {
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => post('key-00000202', 'c')));
    const statuses = answers.map((answer) => answer.status).sort();
    expect(statuses.filter((status) => status === 201).length).toBeGreaterThanOrEqual(1);
    expect(statuses.every((status) => status === 201 || status === 409)).toBe(true);
    const codes = await Promise.all(
      answers
        .filter((a) => a.status === 409)
        .map(async (a) => ((await a.json()) as { error: { code: string } }).error.code),
    );
    expect(codes.every((code) => code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS')).toBe(true);
    expect(await rows('c')).toBe('1');
  });
});
