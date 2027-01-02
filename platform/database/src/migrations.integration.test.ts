import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogRecord, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import type { Driver } from './driver.js';
import { checksumOf, defaultMigrationsDirectory } from './migrations/files.js';
import { advisoryLockKeys } from './migrations/lock.js';
import { type MigrationRunMode, runMigrations } from './migrations/runner.js';
import { createPgDriver } from './pg-driver.js';
import { SCHEMA_NAMES, isApprovedSchema } from './schemas.js';
import { TEST_MARKER, type TestAdmin, createTestAdmin } from './test-support/pg-test-admin.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

/**
 * Real PostgreSQL proof of FIX-DATA-002 (AC-01, AC-03) against the dedicated test database named
 * by `DATABASE_URL`, under the FIX-DATA-001 marker guard (S-11, S-17). Fails closed: no variable,
 * an invalid URL, an unreachable server or an approved schema without the test marker all fail
 * the suite; nothing is skipped. The migration set under test is a scratch copy of the package's
 * own `0001` plus probe migrations written by this file; the probes create and alter one sequence
 * inside the marked `platform` schema and never a table.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the integration suite fails closed without it';

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const BASELINE = '0001_approved-schema-baseline.sql';
const PROBE = 'data002_probe_seq';
/** The owner line every migration declares (FIX-ID-001 D2). */
const OWNER = '-- owner: platform\n';
const TWO = {
  name: '0002_probe-sequence.sql',
  content: `-- FIX-DATA-002 integration probe\n${OWNER}CREATE SEQUENCE "platform"."${PROBE}";\n`,
};
const THREE = {
  name: '0003_probe-increment.sql',
  content: `${OWNER}ALTER SEQUENCE "platform"."${PROBE}" INCREMENT BY 2;\n`,
};
const FOUR_BROKEN = {
  name: '0004_probe-broken.sql',
  content: `${OWNER}ALTER SEQUENCE "platform"."${PROBE}" INCREMENT BY 3;\nALTER SEQUENCE "platform"."data002_does_not_exist" INCREMENT BY 1;\n`,
};
const FOUR = {
  name: '0004_probe-again.sql',
  content: `${OWNER}ALTER SEQUENCE "platform"."${PROBE}" INCREMENT BY 4;\n`,
};
const FOUR_EDITED = { name: FOUR.name, content: `-- edited after it was applied\n${FOUR.content}` };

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

describe('FIX-DATA-002 migrations against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const log = createLogger({ identity, sink, level: 'debug' }).child({
    component: 'platform-database',
  });
  const records = (): readonly LogRecord[] => sink.records;
  const keys = advisoryLockKeys();
  let url = '';
  let admin: TestAdmin | undefined;
  let driver: Driver | undefined;
  let database: Database | undefined;
  let scratch = '';
  let baselineContent = '';
  let outsideBefore: readonly string[] = [];

  beforeAll(async () => {
    url = testDatabaseUrl();
    admin = createTestAdmin(url);
    const name = await admin.currentDatabase(); // unreachable server: rejects here, explicitly
    const state = await admin.approvedSchemaState();
    const unmarked = [...state].filter(([, comment]) => comment !== TEST_MARKER).map(([n]) => n);
    if (unmarked.length > 0) {
      throw new Error(
        `refusing to run against database "${name}": approved schema(s) ${unmarked.join(', ')} exist without the FIX-DATA-001 test marker`,
      );
    }
    await admin.dropProbeTables(); // FIX-DATA-003 probe tables an interrupted run may have left
    await admin.dropOwnedLedger();
    await admin.dropOwned([...state.keys()]);
    outsideBefore = (await admin.allSchemaNames()).filter((n) => !isApprovedSchema(n));
    scratch = await mkdtemp(join(tmpdir(), 'fixora-data002-integration-'));
    await copyFile(join(defaultMigrationsDirectory(), BASELINE), join(scratch, BASELINE));
    baselineContent = await readFile(join(scratch, BASELINE), 'utf8');
    driver = createPgDriver(url, () => undefined);
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger: createLogger({ identity, sink }),
    });
  });

  afterAll(async () => {
    await database?.close();
    await driver?.end();
    await admin?.end();
    if (scratch !== '') await rm(scratch, { recursive: true, force: true });
  });

  const ta = (): TestAdmin => {
    if (admin === undefined) throw new Error('the test admin was not created');
    return admin;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('the database handle was not created');
    return database;
  };
  const run = (mode: MigrationRunMode = 'apply', over: Driver | undefined = driver) => {
    if (over === undefined) throw new Error('the driver was not created');
    return runMigrations({ driver: over, log, mode, directory: scratch });
  };
  const write = (file: { name: string; content: string }) =>
    writeFile(join(scratch, file.name), file.content, 'utf8');
  const holders = () => ta().advisoryLockHolders(keys);

  test('a fresh database has no ledger and none of the fourteen approved schemas', async () => {
    expect(await ta().ledgerRows()).toBeNull();
    expect(await db().verifySchemas()).toEqual({
      complete: false,
      present: [],
      missing: [...SCHEMA_NAMES],
    });
  });

  test('db:migrate --plan on a fresh database is non-mutating: no ledger is created', async () => {
    const result = await run('plan');
    expect(result).toMatchObject({ mode: 'plan', ledger_version: 0, applied: [] });
    expect(result.pending.map((item) => item.version)).toEqual([1]);
    expect(await ta().ledgerRows()).toBeNull();
    expect(await db().verifySchemas()).toMatchObject({ complete: false });
    expect(await holders()).toBe(0);
  });

  test('a fresh db:migrate applies 0001: the fourteen schemas exist and the ledger holds its row', async () => {
    const result = await run();
    expect(result).toMatchObject({ mode: 'apply', ledger_version: 1, pending: [] });
    expect(result.applied.map((item) => [item.version, item.name])).toEqual([
      [1, 'approved-schema-baseline'],
    ]);
    expect(await db().verifySchemas()).toEqual({
      complete: true,
      present: [...SCHEMA_NAMES],
      missing: [],
    });
    await ta().markOwned([...SCHEMA_NAMES]);
    const rows = await ta().ledgerRows();
    expect(rows?.map((row) => [row.version, row.name])).toEqual([[1, 'approved-schema-baseline']]);
    expect(rows?.[0]?.checksum).toBe(result.applied[0]?.checksum);
    expect(rows?.[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(await holders()).toBe(0);
  });

  test('a second db:migrate is a no-op: the ledger row, its timestamp included, is unchanged', async () => {
    const before = await ta().ledgerRows();
    const result = await run();
    expect(result).toMatchObject({ mode: 'apply', ledger_version: 1, applied: [], pending: [] });
    expect(await ta().ledgerRows()).toEqual(before);
    expect((await run('plan')).pending).toEqual([]);
    expect(await holders()).toBe(0);
  });

  test('provisionSchemas() of FIX-DATA-001 after the migration changes nothing', async () => {
    const before = await ta().ledgerRows();
    await db().provisionSchemas();
    expect(await ta().ledgerRows()).toEqual(before);
    const state = await ta().approvedSchemaState();
    expect(state.size).toBe(14);
    for (const comment of state.values()) expect(comment).toBe(TEST_MARKER); // not recreated
  });

  test('later migrations apply in order, each committed in its own transaction', async () => {
    await write(TWO);
    await write(THREE);
    const result = await run();
    expect(result.applied.map((item) => item.version)).toEqual([2, 3]);
    expect(result.ledger_version).toBe(3);
    expect(await ta().sequenceIncrement('platform', PROBE)).toBe(2);
    expect((await ta().ledgerRows())?.map((row) => row.version)).toEqual([1, 2, 3]);
    expect(await holders()).toBe(0);
  });

  test('a failing migration rolls back its own transaction and leaves no ledger row', async () => {
    await write(FOUR_BROKEN);
    const failure = await rejection(run());
    expect(failure.code).toBe('DATABASE_MIGRATION_FAILED');
    expect(failure.details).toEqual({ version: 4, name: 'probe-broken' });
    expect(await ta().sequenceIncrement('platform', PROBE)).toBe(2); // the first statement was rolled back too
    expect((await ta().ledgerRows())?.map((row) => row.version)).toEqual([1, 2, 3]);
    expect(await holders()).toBe(0); // released after failure
    await rm(join(scratch, FOUR_BROKEN.name));
    expect((await run('plan')).pending).toEqual([]);
  });

  test('a held advisory lock produces DATABASE_MIGRATION_LOCKED and changes nothing', async () => {
    await write(FOUR);
    await ta().holdAdvisoryLock(keys);
    try {
      expect(await holders()).toBe(1);
      const failure = await rejection(run());
      expect(failure.code).toBe('DATABASE_MIGRATION_LOCKED');
      expect(failure.retryable).toBe(true);
      expect((await rejection(run('plan'))).code).toBe('DATABASE_MIGRATION_LOCKED');
      expect((await ta().ledgerRows())?.map((row) => row.version)).toEqual([1, 2, 3]);
      expect(await ta().sequenceIncrement('platform', PROBE)).toBe(2);
    } finally {
      await ta().releaseAdvisoryLock();
    }
    expect(await holders()).toBe(0);
  });

  test('two concurrent runners: exactly one applies the pending migration; the lock is released', async () => {
    const second = createPgDriver(url, () => undefined);
    try {
      const outcomes = await Promise.allSettled([run('apply'), run('apply', second)]);
      const applied = outcomes.filter(
        (o) => o.status === 'fulfilled' && o.value.applied.length > 0,
      );
      expect(applied).toHaveLength(1);
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') {
          expect(isAppError(outcome.reason) && outcome.reason.code).toBe(
            'DATABASE_MIGRATION_LOCKED',
          );
        } else {
          expect(outcome.value.ledger_version).toBe(4);
        }
      }
    } finally {
      await second.end();
    }
    expect((await ta().ledgerRows())?.map((row) => row.version)).toEqual([1, 2, 3, 4]);
    expect(await ta().sequenceIncrement('platform', PROBE)).toBe(4);
    expect(await holders()).toBe(0);
  });

  test('editing an applied file is DATABASE_MIGRATION_DRIFT before anything is applied', async () => {
    await write(FOUR_EDITED);
    const failure = await rejection(run());
    expect(failure.code).toBe('DATABASE_MIGRATION_DRIFT');
    expect(failure.details).toMatchObject({
      findings: [{ code: 'MIGRATION_CHECKSUM_MISMATCH', file: FOUR.name }],
    });
    expect((await rejection(run('plan'))).code).toBe('DATABASE_MIGRATION_DRIFT');
    await write(FOUR);
    expect((await run('plan')).pending).toEqual([]);
    expect(await holders()).toBe(0);
  });

  test('a ledger ahead of the repository, a corrupted checksum and a ledger gap are drift', async () => {
    await ta().insertLedgerRow(99, 'ghost', 'f'.repeat(64));
    expect((await rejection(run())).details).toMatchObject({
      findings: [{ code: 'MIGRATION_DATABASE_AHEAD', file: null }],
    });
    await ta().deleteLedgerRow(99);

    await ta().setLedgerChecksum(1, 'a'.repeat(64));
    expect((await rejection(run())).details).toMatchObject({
      findings: [{ code: 'MIGRATION_CHECKSUM_MISMATCH', file: BASELINE }],
    });
    await ta().setLedgerChecksum(1, checksumOf(baselineContent));
    expect((await run('plan')).pending).toEqual([]);

    await ta().deleteLedgerRow(2);
    expect((await rejection(run())).details).toMatchObject({
      findings: [{ code: 'MIGRATION_LEDGER_GAP', file: TWO.name }],
    });
    await ta().insertLedgerRow(2, 'probe-sequence', checksumOf(TWO.content));
    expect((await run('plan')).pending).toEqual([]);
    expect(await holders()).toBe(0);
  });

  test('an unreachable PostgreSQL fails explicitly with DATABASE_UNAVAILABLE and leaks nothing', async () => {
    const downSink = createMemorySink();
    const downLog = createLogger({ identity, sink: downSink }).child({
      component: 'platform-database',
    });
    const down = createPgDriver(
      `postgres://nobody:${NOT_A_REAL_PASSWORD}@127.0.0.1:1/none`,
      () => undefined,
    );
    try {
      const failure = await rejection(
        runMigrations({ driver: down, log: downLog, mode: 'apply', directory: scratch }),
      );
      expect(failure.code).toBe('DATABASE_UNAVAILABLE');
      expect(failure.retryable).toBe(true);
      expect(JSON.stringify(failure)).not.toContain('127.0.0.1');
    } finally {
      await down.end();
    }
    const text = JSON.stringify(downSink.records);
    expect(text).not.toContain('not-a-real-password');
    expect(text).not.toContain('127.0.0.1:1');
    expect(text).not.toContain('ECONNREFUSED');
  });

  test('no log record carries the connection URL, its user-info, a SQL body or driver text', () => {
    const text = JSON.stringify(records());
    expect(records().length).toBeGreaterThan(0);
    expect(text).not.toContain(url);
    expect(text).not.toContain(`${new URL(url).username}@`);
    expect(text).not.toContain('CREATE SEQUENCE');
    expect(text).not.toContain('CREATE SCHEMA IF NOT EXISTS');
    expect(text).not.toContain('data002_does_not_exist');
    expect(text).not.toMatch(/FATAL|ECONNREFUSED|syntax error|does not exist/);
    expect(records().map((r) => r.operation)).toEqual(
      expect.arrayContaining([
        'database.migrate.validate',
        'database.migrate.lock',
        'database.migrate.apply',
        'database.migrate.run',
        'database.migrate.plan',
      ]),
    );
    expect(
      records()
        .filter((r) => r.message === 'database migration applied')
        .map((r) => r.migration_version),
    ).toEqual(['0001', '0002', '0003', '0004']);
  });

  test('cleanup refuses an unmarked approved schema and an unmarked ledger', async () => {
    await ta().unmark('ecosystem');
    await expect(ta().dropOwned(['ecosystem'])).rejects.toThrow(
      'refusing to drop schema "ecosystem"',
    );
    await ta().markOwned(['ecosystem']);
    await ta().unmark('platform');
    await expect(ta().dropOwnedLedger()).rejects.toThrow('refusing to drop the migration ledger');
    await expect(ta().dropOwnedSequence('platform', PROBE)).rejects.toThrow(
      'refusing to drop the probe sequence',
    );
    await ta().markOwned(['platform']);
    expect((await ta().ledgerRows())?.map((row) => row.version)).toEqual([1, 2, 3, 4]);
    expect(await ta().sequenceIncrement('platform', PROBE)).toBe(4);
  });

  test('cleanup removes only the test-owned objects and leaves everything else untouched', async () => {
    await ta().dropOwnedSequence('platform', PROBE);
    await ta().dropOwnedLedger();
    expect(await ta().ledgerRows()).toBeNull();
    await ta().dropOwned([...SCHEMA_NAMES]);
    const after = await ta().allSchemaNames();
    expect(after.filter(isApprovedSchema)).toEqual([]);
    expect(after.filter((n) => !isApprovedSchema(n))).toEqual([...outsideBefore]);
    expect(await db().verifySchemas()).toMatchObject({ complete: false, present: [] });
    expect(await holders()).toBe(0);
  });
});
