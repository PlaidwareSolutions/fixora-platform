import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogRecord, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import { SCHEMA_NAMES, isApprovedSchema } from './schemas.js';
import { TEST_MARKER, type TestAdmin, createTestAdmin } from './test-support/pg-test-admin.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

/**
 * Real PostgreSQL proof of FIX-DATA-001 (AC-01, AC-03) against the dedicated test database named
 * by `DATABASE_URL`. Fails closed: no variable, an invalid URL, an unreachable server or an
 * approved schema without the test marker all fail the suite; nothing is skipped.
 */
const UNSET =
  'DATABASE_URL must name the dedicated FIX-DATA-001 integration-test database (postgres://...); the integration suite fails closed without it';

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
  }
  throw new Error('expected a rejection');
}

describe('FIX-DATA-001 against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const records = (): readonly LogRecord[] => sink.records;
  let url = '';
  let admin: TestAdmin | undefined;
  let database: Database | undefined;
  let outsideBefore: readonly string[] = [];

  beforeAll(async () => {
    url = testDatabaseUrl();
    admin = createTestAdmin(url);
    const name = await admin.currentDatabase(); // unreachable server: rejects here, explicitly

    // 1. The test-only safety condition: every approved schema that already exists must carry the
    //    marker this suite writes. Anything else means DATABASE_URL is not a dedicated test database.
    const state = await admin.approvedSchemaState();
    const unmarked = [...state].filter(([, comment]) => comment !== TEST_MARKER).map(([n]) => n);
    if (unmarked.length > 0) {
      throw new Error(
        `refusing to run against database "${name}": approved schema(s) ${unmarked.join(', ')} exist without the FIX-DATA-001 test marker`,
      );
    }
    // 2. Clean only the marked, test-owned objects so the run starts from a fresh baseline: the
    //    migration ledger a FIX-DATA-002 run may have left inside a marked platform schema, then
    //    the marked approved schemas themselves.
    await admin.dropProbeTables(); // FIX-DATA-003 probe tables an interrupted run may have left
    await admin.dropOwnedLedger();
    await admin.dropOwned([...state.keys()]);
    outsideBefore = (await admin.allSchemaNames()).filter((n) => !isApprovedSchema(n));

    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger,
    });
  });

  const ta = (): TestAdmin => {
    if (admin === undefined) throw new Error('the test admin was not created');
    return admin;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('the database handle was not created');
    return database;
  };

  afterAll(async () => {
    await database?.close();
    await admin?.end();
  });

  test('a fresh database has none of the fourteen approved schemas', async () => {
    const verification = await db().verifySchemas();
    expect(verification).toEqual({ complete: false, present: [], missing: [...SCHEMA_NAMES] });
    await expect(rejection(db().assertSchemas())).resolves.toMatchObject({
      code: 'DATABASE_SCHEMA_MISSING',
      details: { missing: [...SCHEMA_NAMES] },
    });
  });

  test('ping reaches the database', async () => {
    await expect(db().ping()).resolves.toBeUndefined();
  });

  test('3 and 4: provisioning creates all fourteen approved schemas and verification succeeds', async () => {
    await db().provisionSchemas();
    const verification = await db().verifySchemas();
    expect(verification).toEqual({ complete: true, present: [...SCHEMA_NAMES], missing: [] });
    await expect(db().assertSchemas()).resolves.toBeUndefined();
    const all = await ta().allSchemaNames();
    for (const schema of SCHEMA_NAMES) expect(all).toContain(schema);
    await ta().markOwned([...SCHEMA_NAMES]);
  });

  test('5: rerunning provisioning is idempotent and alters nothing', async () => {
    await expect(db().provisionSchemas()).resolves.toBeUndefined();
    await expect(db().verifySchemas()).resolves.toMatchObject({ complete: true });
    const state = await ta().approvedSchemaState();
    expect(state.size).toBe(14);
    for (const comment of state.values()) expect(comment).toBe(TEST_MARKER); // not recreated
  });

  test('6 and 7: deliberately removing one owned schema is detected by verification', async () => {
    await ta().dropOwned(['ecosystem']);
    const verification = await db().verifySchemas();
    expect(verification.complete).toBe(false);
    expect(verification.missing).toEqual(['ecosystem']);
    expect(verification.present).toHaveLength(13);
    const failure = await rejection(db().assertSchemas());
    expect(failure.code).toBe('DATABASE_SCHEMA_MISSING');
    expect(failure.details).toEqual({ missing: ['ecosystem'] });
  });

  test('8: provisioning restores the removed schema', async () => {
    await db().provisionSchemas();
    await expect(db().verifySchemas()).resolves.toMatchObject({ complete: true, missing: [] });
    await ta().markOwned(['ecosystem']);
  });

  test('no log record carries the connection URL, its user-info or driver text', () => {
    const text = JSON.stringify(records());
    expect(records().length).toBeGreaterThan(0);
    expect(text).not.toContain(url);
    expect(text).not.toContain(`${new URL(url).username}@`);
    expect(text).not.toMatch(/FATAL|ECONNREFUSED|syntax error/);
    expect(records().map((r) => r.operation)).toEqual(
      expect.arrayContaining(['database.verify', 'database.ping', 'database.provision']),
    );
  });

  test('an unreachable PostgreSQL fails explicitly with DATABASE_UNAVAILABLE and leaks nothing', async () => {
    const downSink = createMemorySink();
    const down = createDatabase({
      lockWaitMs: 'none',
      config: {
        DATABASE_URL: new SecretValue(`postgres://nobody:${NOT_A_REAL_PASSWORD}@127.0.0.1:1/none`),
      },
      logger: createLogger({ identity, sink: downSink }),
    });
    for (const operation of [
      'ping',
      'provisionSchemas',
      'verifySchemas',
      'assertSchemas',
    ] as const) {
      const failure = await rejection(down[operation]());
      expect(failure.code).toBe('DATABASE_UNAVAILABLE');
      expect(failure.retryable).toBe(true);
      expect(JSON.stringify(failure)).not.toContain('127.0.0.1');
    }
    await down.close();
    const text = JSON.stringify(downSink.records);
    expect(text).not.toContain('not-a-real-password');
    expect(text).not.toContain('127.0.0.1:1');
    expect(text).not.toContain('ECONNREFUSED');
    expect(downSink.records.filter((r) => r.error_code === 'DATABASE_UNAVAILABLE')).toHaveLength(4);
  });

  test('cleanup removes only the test-owned approved schemas and leaves everything else untouched', async () => {
    const state = await ta().approvedSchemaState();
    expect([...state.values()].every((comment) => comment === TEST_MARKER)).toBe(true);
    await ta().dropOwned([...SCHEMA_NAMES]);
    const after = await ta().allSchemaNames();
    expect(after.filter(isApprovedSchema)).toEqual([]);
    expect(after.filter((n) => !isApprovedSchema(n))).toEqual([...outsideBefore]);
    await expect(db().verifySchemas()).resolves.toMatchObject({ complete: false, present: [] });
  });
});
