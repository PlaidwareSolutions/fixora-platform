import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogRecord, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { DriverQueryError } from '../driver.js';
import { type FakeDriverOptions, createFakeDriver } from '../test-support/fake-driver.js';
import { checksumOf } from './files.js';
import {
  LEDGER_BOOTSTRAP_SQL,
  LEDGER_EXISTS_SQL,
  LEDGER_INSERT_SQL,
  LEDGER_SELECT_SQL,
} from './ledger.js';
import { LOCK_SQL, UNLOCK_SQL, advisoryLockKeys } from './lock.js';
import { type MigrationRunMode, driftFindings, runMigrations } from './runner.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const DRIVER_TEXT = `ERROR: relation "platform.nope" does not exist at postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal/fixora`;
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

/** The owner line every migration declares (FIX-ID-001 D2). */
const OWNER = '-- owner: platform\n';
const ONE = `${OWNER}CREATE TABLE platform.one (id integer);\n`;
const TWO = `${OWNER}CREATE TABLE platform.two (id integer);\n`;
const THREE = `${OWNER}CREATE TABLE platform.three (id integer);\n`;
const SET = { '0001_one.sql': ONE, '0002_two.sql': TWO, '0003_three.sql': THREE };
const sum = (content: string) => checksumOf(content);

const created: string[] = [];
async function scratch(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fixora-data002-runner-'));
  created.push(dir);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(dir, name), content, 'utf8');
  return dir;
}
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

function harness(options: FakeDriverOptions = {}) {
  const sink = createMemorySink();
  const log = createLogger({ identity, sink, level: 'debug' }).child({
    component: 'platform-database',
  });
  const driver = createFakeDriver(options);
  const records = (): readonly LogRecord[] => sink.records;
  const run = (directory: string, mode: MigrationRunMode = 'apply') =>
    runMigrations({ driver, log, mode, directory });
  return { sink, log, driver, records, run };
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

function expectNoLeak(text: string): void {
  expect(text).not.toContain('not-a-real-password');
  expect(text).not.toContain('db.internal');
  expect(text).not.toContain('does not exist');
  expect(text).not.toContain('CREATE TABLE');
}

describe('runMigrations: apply (S-8, S-10)', () => {
  test('a fresh database: lock, no ledger, bootstrap, then one transaction per migration with its ledger row', async () => {
    const h = harness();
    const dir = await scratch(SET);
    const result = await h.run(dir);
    expect(h.driver.statements).toEqual([
      LOCK_SQL,
      LEDGER_EXISTS_SQL,
      'BEGIN',
      ...LEDGER_BOOTSTRAP_SQL,
      'COMMIT',
      LEDGER_SELECT_SQL,
      'BEGIN',
      ONE,
      LEDGER_INSERT_SQL,
      'COMMIT',
      'BEGIN',
      TWO,
      LEDGER_INSERT_SQL,
      'COMMIT',
      'BEGIN',
      THREE,
      LEDGER_INSERT_SQL,
      'COMMIT',
      UNLOCK_SQL,
    ]);
    expect(h.driver.parameters[0]).toEqual([...advisoryLockKeys()]);
    expect(h.driver.ledger).toEqual([
      { version: 1, name: 'one', checksum: sum(ONE) },
      { version: 2, name: 'two', checksum: sum(TWO) },
      { version: 3, name: 'three', checksum: sum(THREE) },
    ]);
    expect(h.driver.applied).toEqual([ONE, TWO, THREE]);
    expect(h.driver.releases).toEqual([false]);
    expect(h.driver.lockHeldBySession).toBe(false);
    expect(h.driver.connections).toBe(1);
    expect(result).toMatchObject({ mode: 'apply', ledger_version: 3, pending: [] });
    expect(result.applied.map((item) => [item.version, item.name, item.checksum])).toEqual([
      [1, 'one', sum(ONE)],
      [2, 'two', sum(TWO)],
      [3, 'three', sum(THREE)],
    ]);
    for (const item of result.applied) expect(typeof item.duration_ms).toBe('number');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.applied)).toBe(true);

    const applied = h.records().filter((r) => r.message === 'database migration applied');
    expect(applied.map((r) => r.migration_version)).toEqual(['0001', '0002', '0003']);
    expect(applied[0]).toMatchObject({
      level: 'info',
      component: 'platform-database',
      operation: 'database.migrate.apply',
      result: 'ok',
      migration_name: 'one',
      checksum: sum(ONE),
    });
    expect(h.records().find((r) => r.message === 'database migrations applied')).toMatchObject({
      operation: 'database.migrate.run',
      result: 'ok',
      ledger_version: 3,
      applied_count: 3,
      pending_count: 3,
      applied_versions: ['0001', '0002', '0003'],
    });
    expect(h.records().map((r) => r.message)).toEqual(
      expect.arrayContaining([
        'database migration set validated',
        'database migration lock acquired',
        'database migration lock released',
      ]),
    );
    expectNoLeak(JSON.stringify(h.records()));
  });

  test('a rerun with everything applied is a no-op that changes nothing', async () => {
    const dir = await scratch(SET);
    const h = harness({
      ledger: [
        { version: 1, name: 'one', checksum: sum(ONE) },
        { version: 2, name: 'two', checksum: sum(TWO) },
        { version: 3, name: 'three', checksum: sum(THREE) },
      ],
    });
    const result = await h.run(dir);
    expect(h.driver.statements).toEqual([
      LOCK_SQL,
      LEDGER_EXISTS_SQL,
      LEDGER_SELECT_SQL,
      UNLOCK_SQL,
    ]);
    expect(h.driver.ledger).toHaveLength(3);
    expect(h.driver.applied).toEqual([]);
    expect(result).toMatchObject({ mode: 'apply', ledger_version: 3, applied: [], pending: [] });
    expect(h.records().find((r) => r.message === 'database migrations up to date')).toMatchObject({
      operation: 'database.migrate.run',
      result: 'no-op',
      applied_count: 0,
      pending_count: 0,
      ledger_version: 3,
    });
  });

  test('a partly applied set continues from the next version, in order', async () => {
    const dir = await scratch(SET);
    const h = harness({ ledger: [{ version: 1, name: 'one', checksum: sum(ONE) }] });
    const result = await h.run(dir);
    expect(h.driver.applied).toEqual([TWO, THREE]);
    expect(h.driver.ledger.map((row) => row.version)).toEqual([1, 2, 3]);
    expect(result.applied.map((item) => item.version)).toEqual([2, 3]);
    expect(h.driver.statements.filter((s) => s === 'BEGIN')).toHaveLength(2);
  });

  test('a failing migration is rolled back, leaves no ledger row, stops the run and keeps earlier commits', async () => {
    const dir = await scratch(SET);
    const h = harness({ failOn: { statement: /platform\.two/, error: new Error(DRIVER_TEXT) } });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_MIGRATION_FAILED');
    expect(failure.retryable).toBe(false);
    expect(failure.details).toEqual({ version: 2, name: 'two' });
    expect(failure.cause).toBeInstanceOf(Error);
    expect(h.driver.statements.slice(-6)).toEqual([
      LEDGER_INSERT_SQL,
      'COMMIT',
      'BEGIN',
      TWO,
      'ROLLBACK',
      UNLOCK_SQL,
    ]);
    expect(h.driver.ledger).toEqual([{ version: 1, name: 'one', checksum: sum(ONE) }]);
    expect(h.driver.applied).toEqual([ONE]);
    expect(h.driver.releases).toEqual([false]);
    expect(h.driver.lockHeldBySession).toBe(false);
    const record = h
      .records()
      .find((r) => r.message === 'database migration failed and was rolled back');
    expect(record).toMatchObject({
      level: 'error',
      operation: 'database.migrate.apply',
      result: 'failed',
      migration_version: '0002',
      migration_name: 'two',
      applied_count: 1,
      applied_versions: ['0001'],
      error_code: 'DATABASE_MIGRATION_FAILED',
    });
    expectNoLeak(JSON.stringify(h.records()));
    expectNoLeak(JSON.stringify(failure));
    expect(failure.message).not.toContain('does not exist');
  });

  test('a rollback that itself fails discards the connection instead of returning it', async () => {
    const dir = await scratch(SET);
    const h = harness({
      failOn: {
        statement: /platform\.two|^ROLLBACK$/,
        occurrence: 'every',
        error: new Error(DRIVER_TEXT),
      },
    });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_MIGRATION_FAILED');
    expect(h.driver.releases).toEqual([true]);
    expect(
      h
        .records()
        .find(
          (r) =>
            r.message ===
            'database migration lock release could not be confirmed; connection discarded',
        ),
    ).toMatchObject({
      level: 'warn',
      operation: 'database.migrate.lock',
      result: 'discarded',
    });
  });

  test('a COMMIT whose connection is lost is an unknown outcome: no ROLLBACK, no claim of one, the connection discarded', async () => {
    const dir = await scratch(SET);
    const h = harness({
      failOn: {
        statement: /^COMMIT$/,
        occurrence: 3, // the ledger's, 0001's, then this one
        error: new DriverQueryError({ kind: 'connection', cause: new Error(DRIVER_TEXT) }),
      },
    });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_COMMIT_UNKNOWN');
    expect(failure.details).toEqual({ version: 2, name: 'two' });
    expect(h.driver.statements).not.toContain('ROLLBACK');
    expect(h.driver.releases).toEqual([true]);
    const [record, ...more] = h.records().filter((r) => r.level === 'error');
    expect(more).toEqual([]);
    expect(record).toMatchObject({
      message:
        'database migration outcome unknown: the reply to COMMIT was lost; run pnpm db:migrate -- --plan before anything else',
      result: 'commit-unknown',
      migration_version: '0002',
      applied_versions: ['0001'],
      error_code: 'DATABASE_COMMIT_UNKNOWN',
    });
    expectNoLeak(JSON.stringify(h.records()));
    expectNoLeak(JSON.stringify(failure));
  });

  test('a COMMIT that PostgreSQL itself refuses is still a failed, rolled back migration', async () => {
    const dir = await scratch(SET);
    const h = harness({
      failOn: {
        statement: /^COMMIT$/,
        occurrence: 3,
        error: new DriverQueryError({
          kind: 'statement',
          sqlstate: '23505',
          cause: new Error(DRIVER_TEXT),
        }),
      },
    });
    expect((await rejection(h.run(dir))).code).toBe('DATABASE_MIGRATION_FAILED');
    expect(h.driver.statements).toContain('ROLLBACK');
  });

  test('a ledger bootstrap failure is rolled back and reported as a failed run', async () => {
    const dir = await scratch(SET);
    const h = harness({
      failOn: { statement: /^CREATE TABLE IF NOT EXISTS/, error: new Error(DRIVER_TEXT) },
    });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_MIGRATION_FAILED');
    expect(failure.details).toEqual({ phase: 'ledger-bootstrap' });
    expect(h.driver.ledgerExists).toBe(false);
    expect(h.driver.applied).toEqual([]);
    expect(h.driver.statements).toEqual([
      LOCK_SQL,
      LEDGER_EXISTS_SQL,
      'BEGIN',
      ...LEDGER_BOOTSTRAP_SQL,
      'ROLLBACK',
      UNLOCK_SQL,
    ]);
    expect(h.driver.releases).toEqual([false]);
    expectNoLeak(JSON.stringify(h.records()));
  });
});

describe('runMigrations: plan (S-10)', () => {
  test('on a fresh database it bootstraps nothing, applies nothing and lists every migration as pending', async () => {
    const dir = await scratch(SET);
    const h = harness();
    const result = await h.run(dir, 'plan');
    expect(h.driver.statements).toEqual([LOCK_SQL, LEDGER_EXISTS_SQL, UNLOCK_SQL]);
    expect(h.driver.ledgerExists).toBe(false);
    expect(h.driver.applied).toEqual([]);
    expect(result).toMatchObject({ mode: 'plan', ledger_version: 0, applied: [] });
    expect(result.pending.map((item) => [item.version, item.name, item.checksum])).toEqual([
      [1, 'one', sum(ONE)],
      [2, 'two', sum(TWO)],
      [3, 'three', sum(THREE)],
    ]);
    expect(h.records().find((r) => r.message === 'database migration plan')).toMatchObject({
      level: 'info',
      operation: 'database.migrate.plan',
      result: 'pending',
      ledger_present: false,
      ledger_version: 0,
      pending_count: 3,
      pending_versions: ['0001', '0002', '0003'],
    });
    expect(h.driver.releases).toEqual([false]);
  });

  test('after everything is applied it reports up to date', async () => {
    const dir = await scratch(SET);
    const h = harness({
      ledger: [
        { version: 1, name: 'one', checksum: sum(ONE) },
        { version: 2, name: 'two', checksum: sum(TWO) },
        { version: 3, name: 'three', checksum: sum(THREE) },
      ],
    });
    const result = await h.run(dir, 'plan');
    expect(result).toMatchObject({ mode: 'plan', ledger_version: 3, applied: [], pending: [] });
    expect(h.records().find((r) => r.message === 'database migration plan')).toMatchObject({
      result: 'up-to-date',
      ledger_present: true,
    });
  });
});

describe('runMigrations: the lock (S-7)', () => {
  test('a lock held by another session fails at once with DATABASE_MIGRATION_LOCKED and touches nothing', async () => {
    const dir = await scratch(SET);
    const h = harness({ lockHeld: true });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_MIGRATION_LOCKED');
    expect(failure.retryable).toBe(true);
    expect(h.driver.statements).toEqual([LOCK_SQL]);
    expect(h.driver.ledgerExists).toBe(false);
    expect(h.driver.releases).toEqual([false]);
    expect(
      h.records().find((r) => r.message === 'database migration lock held by another session'),
    ).toMatchObject({
      level: 'error',
      operation: 'database.migrate.lock',
      result: 'locked',
      error_code: 'DATABASE_MIGRATION_LOCKED',
    });
    const planFailure = await rejection(harness({ lockHeld: true }).run(dir, 'plan'));
    expect(planFailure.code).toBe('DATABASE_MIGRATION_LOCKED');
  });

  test('an unlock that reports false or throws discards the connection so the session never returns locked', async () => {
    const dir = await scratch(SET);
    const reportsFalse = harness({ unlockReportsFalse: true });
    await reportsFalse.run(dir);
    expect(reportsFalse.driver.releases).toEqual([true]);
    const throws = harness({
      failOn: { statement: /pg_advisory_unlock/, error: new Error(DRIVER_TEXT) },
    });
    await throws.run(dir);
    expect(throws.driver.releases).toEqual([true]);
    expect(throws.driver.ledger).toHaveLength(3);
    expectNoLeak(JSON.stringify(throws.records()));
  });

  test('a lock query that fails is DATABASE_UNAVAILABLE and the connection is discarded', async () => {
    const dir = await scratch(SET);
    const h = harness({
      failOn: { statement: /pg_try_advisory_lock/, error: new Error(DRIVER_TEXT) },
    });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(h.driver.releases).toEqual([true]);
    expect(h.driver.statements).toEqual([LOCK_SQL]);
    expectNoLeak(JSON.stringify(h.records()));
  });
});

describe('runMigrations: connection and ledger failures', () => {
  test('an unreachable database is DATABASE_UNAVAILABLE before anything else', async () => {
    const dir = await scratch(SET);
    const h = harness({ connectError: new Error(DRIVER_TEXT) });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(failure.retryable).toBe(true);
    expect(h.driver.statements).toEqual([]);
    expect(h.driver.releases).toEqual([]);
    expect(
      h.records().find((r) => r.message === 'database migrations not run: connection failed'),
    ).toMatchObject({
      level: 'error',
      operation: 'database.migrate.run',
      error_code: 'DATABASE_UNAVAILABLE',
    });
    expectNoLeak(JSON.stringify(h.records()));
    expectNoLeak(JSON.stringify(failure));
  });

  test('a ledger check or read that fails is DATABASE_UNAVAILABLE, unlocks and discards the connection', async () => {
    const dir = await scratch(SET);
    const probe = harness({ failOn: { statement: /to_regclass/, error: new Error(DRIVER_TEXT) } });
    expect((await rejection(probe.run(dir))).code).toBe('DATABASE_UNAVAILABLE');
    expect(probe.driver.statements).toEqual([LOCK_SQL, LEDGER_EXISTS_SQL, UNLOCK_SQL]);
    expect(probe.driver.releases).toEqual([true]);
    const read = harness({
      ledgerExists: true,
      failOn: { statement: /^SELECT version, name, checksum/, error: new Error(DRIVER_TEXT) },
    });
    expect((await rejection(read.run(dir))).code).toBe('DATABASE_UNAVAILABLE');
    expect(read.driver.releases).toEqual([true]);
    expect(read.driver.applied).toEqual([]);
  });
});

describe('runMigrations: drift (S-9)', () => {
  const ledger = [
    { version: 1, name: 'one', checksum: sum(ONE) },
    { version: 2, name: 'two', checksum: sum(TWO) },
    { version: 3, name: 'three', checksum: sum(THREE) },
  ];

  test('an applied file that was edited is DATABASE_MIGRATION_DRIFT with a checksum mismatch; nothing is applied', async () => {
    const dir = await scratch({
      ...SET,
      '0002_two.sql': `${OWNER}CREATE TABLE platform.two (id integer, edited boolean);\n`,
    });
    const h = harness({ ledger });
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_MIGRATION_DRIFT');
    expect(failure.retryable).toBe(false);
    expect(failure.details).toMatchObject({
      findings: [{ code: 'MIGRATION_CHECKSUM_MISMATCH', file: '0002_two.sql' }],
    });
    expect(JSON.stringify(failure.details)).toContain('0002 was modified after it was applied');
    expect(h.driver.applied).toEqual([]);
    expect(h.driver.statements).toEqual([
      LOCK_SQL,
      LEDGER_EXISTS_SQL,
      LEDGER_SELECT_SQL,
      UNLOCK_SQL,
    ]);
    expect(
      h.records().find((r) => r.message === 'database migration drift detected; nothing applied'),
    ).toMatchObject({
      level: 'error',
      operation: 'database.migrate.run',
      result: 'failed',
      ledger_version: 3,
      finding_count: 1,
      error_code: 'DATABASE_MIGRATION_DRIFT',
    });
    expect((await rejection(harness({ ledger }).run(dir, 'plan'))).code).toBe(
      'DATABASE_MIGRATION_DRIFT',
    );
  });

  test('a database ahead of the repository, an unknown applied version and a ledger gap are drift', async () => {
    const dir = await scratch(SET);
    const ahead = await rejection(
      harness({ ledger: [...ledger, { version: 4, name: 'four', checksum: 'd'.repeat(64) }] }).run(
        dir,
      ),
    );
    expect(ahead.details).toMatchObject({
      findings: [{ code: 'MIGRATION_DATABASE_AHEAD', file: null }],
    });
    expect(JSON.stringify(ahead.details)).toContain('version 0004 (four) above');
    const unknown = await rejection(
      harness({ ledger: [{ version: 0, name: 'zero', checksum: 'z'.repeat(64) }, ...ledger] }).run(
        dir,
      ),
    );
    expect(unknown.details).toMatchObject({
      findings: [{ code: 'MIGRATION_APPLIED_UNKNOWN', file: null }],
    });
    expect(JSON.stringify(unknown.details)).toContain('version 0000 (zero)');
    const gap = await rejection(
      harness({ ledger: ledger.filter((row) => row.version !== 2) }).run(dir),
    );
    expect(gap.details).toMatchObject({
      findings: [{ code: 'MIGRATION_LEDGER_GAP', file: '0002_two.sql' }],
    });
    expect(JSON.stringify(gap.details)).toContain("below the ledger's highest version 0003");
  });

  test('driftFindings reports every disagreement and nothing for a matching ledger', () => {
    const files = [
      {
        version: 1,
        name: 'one',
        fileName: '0001_one.sql',
        path: '',
        content: ONE,
        checksum: sum(ONE),
      },
      {
        version: 2,
        name: 'two',
        fileName: '0002_two.sql',
        path: '',
        content: TWO,
        checksum: sum(TWO),
      },
    ];
    expect(driftFindings(files, ledger.slice(0, 2))).toEqual([]);
    expect(driftFindings(files, [])).toEqual([]);
    expect(
      driftFindings(files, [
        { version: 1, name: 'one', checksum: 'x'.repeat(64) },
        { version: 7, name: 'seven', checksum: 'y'.repeat(64) },
      ]).map((item) => item.code),
    ).toEqual(['MIGRATION_CHECKSUM_MISMATCH', 'MIGRATION_DATABASE_AHEAD', 'MIGRATION_LEDGER_GAP']);
  });
});

describe('runMigrations: an invalid set never connects (S-10)', () => {
  test('static findings become DATABASE_MIGRATION_INVALID with the findings as details', async () => {
    const dir = await scratch({
      '0001_one.sql': ONE,
      '0003_three.sql': `${OWNER}DROP TABLE platform.one;\n`,
    });
    const h = harness();
    const failure = await rejection(h.run(dir));
    expect(failure.code).toBe('DATABASE_MIGRATION_INVALID');
    expect(failure.details).toMatchObject({
      findings: [
        { code: 'MIGRATION_VERSION_GAP', file: '0003_three.sql' },
        { code: 'MIGRATION_STATEMENT_DESTRUCTIVE', file: '0003_three.sql', statement: 1 },
      ],
    });
    expect(JSON.stringify(failure.details)).toContain('expected version 0002 next');
    expect(JSON.stringify(failure.details)).toContain('finding M7');
    expect(h.driver.connections).toBe(0);
    expect(h.driver.statements).toEqual([]);
    expect(h.records().find((r) => r.message === 'database migration set invalid')).toMatchObject({
      level: 'error',
      operation: 'database.migrate.validate',
      result: 'failed',
      migration_count: 2,
      finding_count: 2,
      error_code: 'DATABASE_MIGRATION_INVALID',
    });
    // The finding quotes at most the statement's leading words, never the file's SQL body.
    expect(JSON.stringify(h.records())).not.toContain('DROP TABLE platform.one');
    expect(JSON.stringify(h.records())).not.toContain(ONE);
  });
});
