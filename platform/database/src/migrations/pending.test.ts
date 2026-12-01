import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogRecord, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDatabaseWithDriver } from '../database.js';
import {
  type FakeDriver,
  type FakeDriverOptions,
  type FakeLedgerRow,
  createFakeDriver,
} from '../test-support/fake-driver.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './files.js';
import {
  type AwaitMigrationsOptions,
  type MigrationGateSeams,
  awaitMigrations,
} from './pending.js';

/**
 * The migration gate of FIX-DEP-007 (decision D4) over the fake driver and a fake clock: the
 * deliberate violations of AC-03 (a ledger behind the build, no ledger at all, a wait that runs out,
 * a stop signal mid-wait) each end in `DATABASE_MIGRATION_PENDING` naming only the pending
 * versions, and the passing cases (current, ahead, caught up mid-wait) log `database migrations
 * current`. The gate only reads: no lock, no ledger bootstrap, no write.
 */
const identity = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'staging',
} as const;

let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'fixora-dep007-gate-'));
  for (const [file, sql] of [
    ['0001_one.sql', 'CREATE SCHEMA IF NOT EXISTS "platform";'],
    ['0002_two.sql', 'CREATE SEQUENCE "platform"."two";'],
    ['0003_three.sql', 'CREATE SEQUENCE "platform"."three";'],
    ['0004_four.sql', 'CREATE SEQUENCE "platform"."four";'],
    ['0005_five.sql', 'CREATE SEQUENCE "platform"."five";'],
  ] as const) {
    await writeFile(join(directory, file), `${sql}\n`);
  }
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

const row = (version: number): FakeLedgerRow => ({
  version,
  name: `v${String(version)}`,
  checksum: 'not-checked-by-the-gate',
});
const rows = (...versions: number[]): FakeLedgerRow[] => versions.map(row);

/** A fake clock whose pause advances time; `onSleep` runs after each advance. */
function fakeClock(onSleep: (call: number, ms: number) => void = () => undefined) {
  let time = 1_000;
  const sleeps: number[] = [];
  const seams: MigrationGateSeams & { readonly sleeps: number[]; elapsed(): number } = {
    directory: '',
    now: () => time,
    sleep: (ms) => {
      time += ms;
      sleeps.push(ms);
      onSleep(sleeps.length, ms);
      return Promise.resolve();
    },
    sleeps,
    elapsed: () => time - 1_000,
  };
  return seams;
}

function harness(options: FakeDriverOptions = {}) {
  const sink = createMemorySink();
  const log = createLogger({ identity, sink, level: 'debug' }).child({
    component: 'platform-database',
  });
  const driver = createFakeDriver(options);
  const records = (): readonly LogRecord[] => sink.records;
  const gate = (opts: AwaitMigrationsOptions, seams: MigrationGateSeams) =>
    awaitMigrations(driver, log, opts, { ...seams, directory });
  return { driver, records, gate, log };
}

const ledgerReads = (driver: FakeDriver): number =>
  driver.statements.filter((s) => s.startsWith('SELECT to_regclass')).length;

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
  }
  throw new Error('expected a rejection');
}

function expectReadOnly(driver: FakeDriver): void {
  for (const statement of driver.statements) {
    expect(statement).toMatch(/^SELECT (to_regclass|version, name, checksum FROM)/);
  }
  expect(driver.lockHeldBySession).toBe(false);
}

describe('awaitMigrations (FIX-DEP-007 D4)', () => {
  test('a ledger equal to the bundled set resolves at once with one current line', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4, 5) });
    const clock = fakeClock();
    await h.gate({ waitMs: 240_000, intervalMs: 5_000 }, clock);
    expect(clock.sleeps).toEqual([]);
    expect(ledgerReads(h.driver)).toBe(1);
    expectReadOnly(h.driver);
    const current = h.records().filter((r) => r.message === 'database migrations current');
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({
      level: 'info',
      component: 'platform-database',
      operation: 'database.migrate.gate',
      result: 'current',
      ledger_version: '0005',
      bundled_version: '0005',
      waited_ms: 0,
      service_name: 'fixora-worker',
      environment: 'staging',
      service_version: 'test',
    });
    expect(h.records().filter((r) => r.level === 'warn' || r.level === 'error')).toEqual([]);
    expect(h.driver.releases).toEqual([false]);
  });

  test('violation: a ledger at 0004 with 0005 bundled and no wait is DATABASE_MIGRATION_PENDING naming 0005 only', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4) });
    const clock = fakeClock();
    const failure = await rejection(h.gate({ waitMs: 0 }, clock));
    expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
    expect(failure.status).toBe(503);
    expect(failure.retryable).toBe(true);
    expect(failure.details).toEqual({ pending_versions: ['0005'] });
    expect(clock.sleeps).toEqual([]);
    expect(ledgerReads(h.driver)).toBe(1);
    expectReadOnly(h.driver);
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({
      message: 'database migrations pending; not starting',
      result: 'pending',
      ledger_version: '0004',
      bundled_version: '0005',
      pending_versions: ['0005'],
      error_code: 'DATABASE_MIGRATION_PENDING',
    });
    expect(h.records().map((r) => r.message)).not.toContain('database migrations current');
  });

  test('violation: no ledger table at all counts every bundled version as pending', async () => {
    const h = harness();
    const failure = await rejection(h.gate({ waitMs: 0 }, fakeClock()));
    expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
    expect(failure.details).toEqual({
      pending_versions: ['0001', '0002', '0003', '0004', '0005'],
    });
    // the ledger is never created by the gate
    expect(h.driver.ledgerExists).toBe(false);
    expectReadOnly(h.driver);
  });

  test('a wait during which the ledger reaches 0005 resolves at the next read', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4) });
    const clock = fakeClock((call) => {
      if (call === 3) h.driver.ledger.push(row(5)); // the release step applied 0005
    });
    await h.gate({ waitMs: 240_000, intervalMs: 5_000 }, clock);
    expect(clock.sleeps).toEqual([5_000, 5_000, 5_000]);
    expect(ledgerReads(h.driver)).toBe(4);
    const messages = h.records().map((r) => r.message);
    expect(
      messages.filter((m) => m === 'database migrations pending; waiting for the release step'),
    ).toHaveLength(1);
    expect(h.records().find((r) => r.message === 'database migrations current')).toMatchObject({
      ledger_version: '0005',
      waited_ms: 15_000,
    });
    expect(h.records().find((r) => r.result === 'waiting')).toMatchObject({
      pending_versions: ['0005'],
      wait_ms: 240_000,
      interval_ms: 5_000,
    });
    expectReadOnly(h.driver);
  });

  test('violation: a ledger that never catches up rejects once the wait has passed, and no later', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4) });
    const clock = fakeClock();
    const failure = await rejection(h.gate({ waitMs: 240_000, intervalMs: 5_000 }, clock));
    expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
    expect(failure.details).toEqual({ pending_versions: ['0005'] });
    expect(clock.elapsed()).toBe(240_000);
    expect(clock.sleeps.every((ms) => ms === 5_000)).toBe(true);
    expect(ledgerReads(h.driver)).toBe(49); // at 0 s, every 5 s, and the last at exactly 240 s
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({
      result: 'timed-out',
      wait_ms: 240_000,
      waited_ms: 240_000,
    });
  });

  test('the last pause is shortened so the final read lands on the deadline', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4) });
    const clock = fakeClock();
    await rejection(h.gate({ waitMs: 12_000, intervalMs: 5_000 }, clock));
    expect(clock.sleeps).toEqual([5_000, 5_000, 2_000]);
    expect(clock.elapsed()).toBe(12_000);
  });

  test('violation: the stop signal mid-wait rejects at once with no further read', async () => {
    const controller = new AbortController();
    const clock = fakeClock((call) => {
      if (call === 2) controller.abort();
    });
    const h = harness({ ledger: rows(1, 2, 3, 4) });
    const failure = await rejection(
      h.gate({ waitMs: 240_000, intervalMs: 5_000, signal: controller.signal }, clock),
    );
    expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
    expect(failure.details).toEqual({ pending_versions: ['0005'] });
    expect(clock.sleeps).toHaveLength(2);
    expect(ledgerReads(h.driver)).toBe(2);
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({ result: 'aborted' });
  });

  test('the real pause ends at once when the signal aborts', async () => {
    const controller = new AbortController();
    const h = harness({ ledger: rows(1, 2, 3, 4) });
    const started = Date.now();
    setTimeout(() => {
      controller.abort();
    }, 20);
    const failure = await rejection(
      awaitMigrations(
        h.driver,
        h.log,
        { waitMs: 60_000, intervalMs: 30_000, signal: controller.signal },
        { directory },
      ),
    );
    expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('a ledger ahead of the build passes with one warning naming the extra versions', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4, 5, 6, 7) });
    await h.gate({ waitMs: 0 }, fakeClock());
    const warnings = h.records().filter((r) => r.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      message: 'database ledger is ahead of this build; continuing',
      result: 'ahead',
      ahead_versions: ['0006', '0007'],
      ledger_version: '0007',
      bundled_version: '0005',
    });
    expect(h.records().find((r) => r.message === 'database migrations current')).toMatchObject({
      ledger_version: '0007',
      bundled_version: '0005',
    });
  });

  test('FIX-DEP-008 D-3: with refuseAhead a ledger ahead of the build rejects with DATABASE_MIGRATION_AHEAD', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4, 5, 6, 7) });
    const failure = await rejection(h.gate({ waitMs: 60_000, refuseAhead: true }, fakeClock()));
    expect(failure.code).toBe('DATABASE_MIGRATION_AHEAD');
    expect(failure.details).toEqual({ ahead_versions: ['0006', '0007'] });
    expect(ledgerReads(h.driver)).toBe(1);
    expect(h.records().find((r) => r.message === 'database migrations current')).toBeUndefined();
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({
      message: 'database ledger is ahead of this build; not starting',
      result: 'ahead-refused',
      ahead_versions: ['0006', '0007'],
      ledger_version: '0007',
      bundled_version: '0005',
    });
  });

  test('FIX-DEP-008 D-3: refuseAhead changes nothing for a current ledger, and must be a boolean', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4, 5) });
    await h.gate({ waitMs: 0, refuseAhead: true }, fakeClock());
    expect(h.records().find((r) => r.message === 'database migrations current')).toBeDefined();
    const bad = harness({ ledger: rows(1, 2, 3, 4, 5) });
    await expect(
      bad.gate({ waitMs: 0, refuseAhead: 'yes' as unknown as boolean }, fakeClock()),
    ).rejects.toThrow(/refuseAhead must be a boolean/);
  });

  test('an unreadable ledger is DATABASE_UNAVAILABLE and the connection is discarded', async () => {
    const h = harness({
      ledger: rows(1),
      failOn: { statement: /^SELECT version/, error: new Error('fake driver text') },
    });
    const failure = await rejection(h.gate({ waitMs: 0 }, fakeClock()));
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(h.driver.releases).toEqual([true]);
    expect(JSON.stringify(h.records())).not.toContain('fake driver text');

    const down = harness({ connectError: new Error('fake connect text') });
    expect((await rejection(down.gate({ waitMs: 0 }, fakeClock()))).code).toBe(
      'DATABASE_UNAVAILABLE',
    );
  });

  test('an unreadable bundled set is DATABASE_MIGRATION_INVALID before any read', async () => {
    const h = harness({ ledger: rows(1, 2, 3, 4, 5) });
    const failure = await rejection(
      awaitMigrations(h.driver, h.log, { waitMs: 0 }, { directory: join(directory, 'missing') }),
    );
    expect(failure.code).toBe('DATABASE_MIGRATION_INVALID');
    expect(h.driver.statements).toEqual([]);
  });

  test('refuses malformed options before reading anything', async () => {
    const h = harness();
    for (const options of [
      { waitMs: -1 },
      { waitMs: 1.5 },
      { waitMs: Number.NaN },
      { waitMs: 0, intervalMs: 0 },
      { waitMs: 0, signal: {} },
      null,
    ]) {
      await expect(h.gate(options as never, fakeClock())).rejects.toBeInstanceOf(TypeError);
    }
    expect(h.driver.statements).toEqual([]);
  });

  test('the handle reads the bundled set of the package itself and refuses after close', async () => {
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const versions = bundled.files.map((file) => file.version);
    expect(versions.length).toBeGreaterThan(0);
    const sink = createMemorySink();
    const log = createLogger({ identity, sink }).child({ component: 'platform-database' });
    const behind = createDatabaseWithDriver(
      createFakeDriver({ ledger: rows(...versions.slice(0, -1)) }),
      log,
    );
    const failure = await rejection(behind.awaitMigrations({ waitMs: 0 }));
    expect(failure.details).toEqual({
      pending_versions: [String(versions.at(-1)).padStart(4, '0')],
    });
    const current = createDatabaseWithDriver(createFakeDriver({ ledger: rows(...versions) }), log);
    await current.awaitMigrations({ waitMs: 0 });
    await current.close();
    await expect(current.awaitMigrations({ waitMs: 0 })).rejects.toBeInstanceOf(TypeError);
  });
});
