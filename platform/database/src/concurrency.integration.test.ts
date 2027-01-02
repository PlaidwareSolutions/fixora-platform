import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { versionedUpdate } from './concurrency.js';
import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import { type DatabaseTestAdmin, createDatabaseTestAdmin } from './testing.js';

/**
 * Real PostgreSQL proof of FIX-API-004 (AC-01, AC-03) against the dedicated test database named by
 * `DATABASE_URL`, under the shared marker guard; fails closed without it. The probe table carries the
 * D2 version column.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '')
    throw new Error('DATABASE_URL must be set; the FIX-API-004 suite fails closed without it');
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const PROBE = 'operations.api004_probe_thing';
const update = (id: string, expected: number, name: string) => ({
  sql: `UPDATE ${PROBE} SET name = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`,
  params: [id, expected, name],
});
const current = (id: string) => ({
  sql: `SELECT version FROM ${PROBE} WHERE id = $1`,
  params: [id],
});

describe('FIX-API-004 versioned updates against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const row = async (id: string) =>
    (
      await admin?.rows<{ name: string; version: number }>(
        `SELECT name, version FROM ${PROBE} WHERE id = $1`,
        [id],
      )
    )?.[0];
  const apply = (id: string, expected: number, name: string) =>
    db().transaction((tx) =>
      versionedUpdate(tx, { update: update(id, expected, name), current: current(id) }),
    );

  beforeAll(async () => {
    database = createDatabase({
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
    admin = createDatabaseTestAdmin(database, {
      probeTables: [
        {
          name: PROBE,
          columns:
            "id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'open', version integer NOT NULL DEFAULT 1 CHECK (version >= 1)",
        },
      ],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    await admin.rows(
      `INSERT INTO ${PROBE} (id, name, status) VALUES ('a', 'first', 'open'), ('b', 'first', 'open'), ('c', 'first', 'closed')`,
    );
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01: the expected version applies and increments; a stale one is refused with the current version and nothing is written', async () => {
    expect(await apply('a', 1, 'second')).toEqual({ outcome: 'updated', version: 2 });
    const stale = await apply('a', 1, 'overwrite').catch((e: unknown) => e);
    expect(isAppError(stale) && [stale.code, stale.status, stale.details]).toEqual([
      'VERSION_CONFLICT',
      409,
      { current_version: 2 },
    ]);
    expect(await row('a')).toEqual({ name: 'second', version: 2 });
    expect(await apply('missing', 1, 'x')).toEqual({ outcome: 'not-found' });
  });

  test('AC-03: two concurrent updates with the same expected version: exactly one wins, the other conflicts', async () => {
    const results = await Promise.allSettled([apply('b', 1, 'left'), apply('b', 1, 'right')]);
    const updated = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(updated).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const reason: unknown = refused[0]?.reason;
    expect(isAppError(reason) && reason.code).toBe('VERSION_CONFLICT');
    const final = await row('b');
    expect(final?.version).toBe(2);
    expect(['left', 'right']).toContain(final?.name);
  });

  test('another condition of the update refusing it at the expected version is not-applied, never a conflict', async () => {
    const outcome = await db().transaction((tx) =>
      versionedUpdate(tx, {
        update: {
          sql: `UPDATE ${PROBE} SET name = $3, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'open' RETURNING version`,
          params: ['c', 1, 'renamed'],
        },
        current: current('c'),
      }),
    );
    expect(outcome).toEqual({ outcome: 'not-applied', version: 1 });
    expect(await row('c')).toEqual({ name: 'first', version: 1 });
  });
});
