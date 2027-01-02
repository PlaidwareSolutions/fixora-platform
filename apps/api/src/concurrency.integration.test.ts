import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  createDatabase,
  databaseSection,
  versionedUpdate,
} from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { AppError, defineError } from '@fixora/platform-errors';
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
 * FIX-API-004 end to end (AC-01, decision D7): a versioned, idempotent test route on the real pipeline
 * and database; its handler applies `versionedUpdate` through `request.transaction`.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-API-004 API suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const PROBE = 'operations.api004_http_thing';
const THING_NOT_FOUND = defineError({
  code: 'TEST_THING_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No such thing.',
  owner: 'FIX-API-004',
});
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

describe('FIX-API-004 versioned command against the real database', () => {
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
      probeTables: [
        {
          name: PROBE,
          columns:
            'id text PRIMARY KEY, name text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version >= 1)',
        },
      ],
      tables: ['platform.idempotency_records'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    await admin.rows(`INSERT INTO ${PROBE} (id, name) VALUES ('t1', 'first')`);
    server = createApiServer({
      router: createRouter([
        defineRoute({
          method: 'PATCH',
          path: '/api/v1/things/:id',
          operationId: 'renameThing',
          auth: 'authenticated',
          access: TEST_ROUTE_ACCESS,
          body: 'json',
          idempotency: 'required',
          concurrency: 'expected-version',
          handle: async (request) => {
            const tx = request.transaction;
            if (tx === undefined || request.expectedVersion === undefined)
              throw new Error('unreachable');
            const id = request.params.id ?? '';
            const name = (request.body as { name: string }).name;
            const outcome = await versionedUpdate(tx, {
              update: {
                sql: `UPDATE ${PROBE} SET name = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`,
                params: [id, request.expectedVersion, name],
              },
              current: { sql: `SELECT version FROM ${PROBE} WHERE id = $1`, params: [id] },
            });
            if (outcome.outcome === 'not-found') throw new AppError(THING_NOT_FOUND);
            return { data: { id, name, version: outcome.version } };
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

  const rename = (id: string, key: string, name: string, expected: number) =>
    fetch(`${base}/api/v1/things/${id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token-1',
        'idempotency-key': key,
      },
      body: JSON.stringify({ name, expected_version: expected }),
    });
  const stored = async () =>
    (
      await admin?.rows<{ name: string; version: number }>(
        `SELECT name, version FROM ${PROBE} WHERE id = 't1'`,
      )
    )?.[0];

  test('AC-01: a stale version is the standard conflict and nothing is overwritten; a retry of the applied command replays (D7)', async () => {
    const applied = await rename('t1', 'key-00000301', 'second', 1);
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ data: { name: 'second', version: 2 } });

    const stale = await rename('t1', 'key-00000302', 'overwrite', 1);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: { code: 'VERSION_CONFLICT', retryable: false, details: { current_version: 2 } },
    });
    expect(await stored()).toEqual({ name: 'second', version: 2 });

    const retry = await rename('t1', 'key-00000301', 'second', 1);
    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotency-replayed')).toBe('true');
    expect(await retry.json()).toMatchObject({ data: { version: 2 } });

    const missing = await rename('nope', 'key-00000303', 'x', 1);
    expect(missing.status).toBe(404);
    expect(await stored()).toEqual({ name: 'second', version: 2 });
  });
});
