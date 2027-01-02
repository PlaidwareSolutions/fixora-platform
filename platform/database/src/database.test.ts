import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import {
  type LogRecord,
  type Logger,
  createLogger,
  createMemorySink,
} from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { type Database, createDatabase, createDatabaseWithDriver } from './database.js';
import { SCHEMA_NAMES } from './schemas.js';
import { type FakeDriverOptions, createFakeDriver } from './test-support/fake-driver.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

/** Looks like what a driver would say; must never appear in an AppError or a log record. */
const DRIVER_TEXT = `FATAL: password authentication failed for "postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal:5432/fixora"`;
const driverError = (): Error => new Error(DRIVER_TEXT);

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

function harness(options: FakeDriverOptions = {}) {
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const driver = createFakeDriver(options);
  const database = createDatabaseWithDriver(
    driver,
    logger.child({ component: 'platform-database' }),
  );
  const records = (): readonly LogRecord[] => sink.records;
  return { sink, logger, driver, database, records };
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

function expectNoLeak(h: { records(): readonly LogRecord[] }, failure?: AppError): void {
  const text = JSON.stringify(h.records());
  expect(text).not.toContain('not-a-real-password');
  expect(text).not.toContain('db.internal');
  expect(text).not.toContain('password authentication');
  if (failure) {
    expect(failure.message).not.toContain('db.internal');
    expect(JSON.stringify(failure)).not.toContain('db.internal');
    expect(JSON.stringify(failure.details ?? null)).not.toContain('db.internal');
  }
}

describe('provisionSchemas', () => {
  test('creates exactly the approved schemas inside one transaction', async () => {
    const h = harness();
    await h.database.provisionSchemas();
    expect(h.driver.statements).toEqual([
      'BEGIN',
      ...SCHEMA_NAMES.map((name) => `CREATE SCHEMA IF NOT EXISTS "${name}"`),
      'COMMIT',
    ]);
    expect([...h.driver.schemas].sort()).toEqual([...SCHEMA_NAMES].sort());
    expect(h.driver.releases).toEqual([false]);
    const record = h.records().find((r) => r.message === 'database schema baseline applied');
    expect(record).toMatchObject({
      level: 'info',
      component: 'platform-database',
      operation: 'database.provision',
      result: 'ok',
      schema_count: 14,
      schemas: [...SCHEMA_NAMES],
    });
    expect(typeof record?.duration_ms).toBe('number');
  });

  test('is idempotent: a second run issues the same statements and changes nothing', async () => {
    const h = harness({ schemas: ['identity', 'platform', 'public'] });
    await h.database.provisionSchemas();
    await h.database.provisionSchemas();
    expect(h.driver.statements.filter((s) => s.startsWith('CREATE SCHEMA'))).toHaveLength(28);
    expect(h.driver.statements.filter((s) => s === 'COMMIT')).toHaveLength(2);
    expect(h.driver.schemas.size).toBe(15); // the fourteen plus the pre-existing "public"
    expect(h.driver.schemas.has('public')).toBe(true);
  });

  test('a failure mid-baseline rolls back, leaves the database unchanged and is DATABASE_PROVISIONING_FAILED', async () => {
    const h = harness({
      failOn: { statement: /^CREATE SCHEMA/, occurrence: 7, error: driverError() },
    });
    const failure = await rejection(h.database.provisionSchemas());
    expect(failure.code).toBe('DATABASE_PROVISIONING_FAILED');
    expect(failure.retryable).toBe(false);
    expect(failure.cause).toBeInstanceOf(Error);
    expect(h.driver.statements.at(-1)).toBe('ROLLBACK');
    expect(h.driver.statements.filter((s) => s === 'COMMIT')).toHaveLength(0);
    expect(h.driver.schemas.size).toBe(0);
    expect(h.driver.releases).toEqual([false]);
    const record = h.records().find((r) => r.level === 'error');
    expect(record).toMatchObject({
      message: 'database schema baseline failed and was rolled back',
      operation: 'database.provision',
      result: 'failed',
      error_code: 'DATABASE_PROVISIONING_FAILED',
    });
    expectNoLeak(h, failure);
  });

  test('a failing COMMIT still rolls back; a failing ROLLBACK discards the connection', async () => {
    const commit = harness({ failOn: { statement: /^COMMIT$/, error: driverError() } });
    const first = await rejection(commit.database.provisionSchemas());
    expect(first.code).toBe('DATABASE_PROVISIONING_FAILED');
    expect(commit.driver.statements.at(-1)).toBe('ROLLBACK');
    expect(commit.driver.schemas.size).toBe(0);

    const rollback = harness({
      failOn: { statement: /^CREATE SCHEMA|^ROLLBACK$/, occurrence: 'every', error: driverError() },
    });
    const second = await rejection(rollback.database.provisionSchemas());
    expect(second.code).toBe('DATABASE_PROVISIONING_FAILED');
    expect(rollback.driver.releases).toEqual([true]);
    expectNoLeak(rollback, second);
  });

  test('a failed connection is DATABASE_UNAVAILABLE and touches nothing', async () => {
    const h = harness({ connectError: driverError() });
    const failure = await rejection(h.database.provisionSchemas());
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(failure.retryable).toBe(true);
    expect(h.driver.statements).toEqual([]);
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({
      operation: 'database.provision',
      result: 'failed',
      error_code: 'DATABASE_UNAVAILABLE',
    });
    expectNoLeak(h, failure);
  });
});

describe('verifySchemas and assertSchemas', () => {
  test('reports fourteen missing on a fresh database and is complete after provisioning', async () => {
    const h = harness({ schemas: ['public'] });
    const before = await h.database.verifySchemas();
    expect(before).toEqual({ complete: false, present: [], missing: [...SCHEMA_NAMES] });
    expect(Object.isFrozen(before)).toBe(true);
    expect(h.driver.parameters.at(-1)).toEqual([[...SCHEMA_NAMES]]);
    await h.database.provisionSchemas();
    const after = await h.database.verifySchemas();
    expect(after).toEqual({ complete: true, present: [...SCHEMA_NAMES], missing: [] });
    expect(
      h.records().filter((r) => r.message === 'database schema verification finished'),
    ).toMatchObject([
      { result: 'incomplete', schemas_present: [], schemas_missing: [...SCHEMA_NAMES] },
      { result: 'complete', schemas_present: [...SCHEMA_NAMES], schemas_missing: [] },
    ]);
  });

  test('detects one missing schema and assertSchemas names it in DATABASE_SCHEMA_MISSING', async () => {
    const h = harness({ schemas: SCHEMA_NAMES.filter((name) => name !== 'ecosystem') });
    const verification = await h.database.verifySchemas();
    expect(verification.complete).toBe(false);
    expect(verification.missing).toEqual(['ecosystem']);
    expect(verification.present).toHaveLength(13);
    const failure = await rejection(h.database.assertSchemas());
    expect(failure.code).toBe('DATABASE_SCHEMA_MISSING');
    expect(failure.status).toBe(503);
    expect(failure.retryable).toBe(false);
    expect(failure.details).toEqual({ missing: ['ecosystem'] });
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({
      message: 'database schema baseline is incomplete',
      error_code: 'DATABASE_SCHEMA_MISSING',
    });
  });

  test('assertSchemas resolves when complete; an unreachable database is DATABASE_UNAVAILABLE', async () => {
    const complete = harness({ schemas: SCHEMA_NAMES });
    await expect(complete.database.assertSchemas()).resolves.toBeUndefined();

    const down = harness({ connectError: driverError() });
    const failure = await rejection(down.database.verifySchemas());
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expectNoLeak(down, failure);

    const broken = harness({ failOn: { statement: /^SELECT schema_name/, error: driverError() } });
    const second = await rejection(broken.database.assertSchemas());
    expect(second.code).toBe('DATABASE_UNAVAILABLE');
    expect(broken.driver.releases).toEqual([true]);
    expectNoLeak(broken, second);
  });
});

describe('ping', () => {
  test('issues SELECT 1 and logs at debug on success', async () => {
    const h = harness();
    await h.database.ping();
    expect(h.driver.statements).toEqual(['SELECT 1']);
    expect(h.driver.releases).toEqual([false]);
    expect(h.records().find((r) => r.message === 'database ping succeeded')).toMatchObject({
      level: 'debug',
      operation: 'database.ping',
      result: 'ok',
    });
  });

  test('a failed probe is DATABASE_UNAVAILABLE and the connection is discarded', async () => {
    const h = harness({ failOn: { statement: /^SELECT 1$/, error: driverError() } });
    const failure = await rejection(h.database.ping());
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(h.driver.releases).toEqual([true]);
    expect(h.records().find((r) => r.level === 'error')).toMatchObject({
      message: 'database ping failed',
      operation: 'database.ping',
      error_code: 'DATABASE_UNAVAILABLE',
    });
    expectNoLeak(h, failure);
  });
});

describe('the lifecycle', () => {
  test('close ends the driver once, logs once, and is safe to repeat', async () => {
    const h = harness();
    await h.database.close();
    await h.database.close();
    expect(h.driver.ended).toBe(1);
    expect(h.records().filter((r) => r.message === 'database closed')).toHaveLength(1);
  });

  test('every operation after close is a programming error', async () => {
    const h = harness();
    await h.database.close();
    for (const operation of [
      'ping',
      'provisionSchemas',
      'verifySchemas',
      'assertSchemas',
    ] as const) {
      await expect(h.database[operation]()).rejects.toThrow(TypeError);
    }
    expect(h.driver.statements).toEqual([]);
  });

  test('a failing close is DATABASE_UNAVAILABLE and does not leak driver text', async () => {
    const h = harness({ endError: driverError() });
    const failure = await rejection(h.database.close());
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expectNoLeak(h, failure);
  });

  test('the handle is frozen and carries no driver, pool, standalone query or fake surface', () => {
    const h = harness();
    expect(Object.isFrozen(h.database)).toBe(true);
    expect(Object.keys(h.database).sort()).toEqual(
      [
        'assertSchemas',
        'awaitMigrations',
        'close',
        'ping',
        'provisionSchemas',
        'transaction',
        'verifySchemas',
      ].sort(),
    );
    expect(JSON.stringify(h.database)).toBe('{}');
  });
});

describe('createDatabase over the pg driver', () => {
  const url = `postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal:5432/fixora`;
  const logging = (): { logger: Logger; records: () => readonly LogRecord[] } => {
    const sink = createMemorySink();
    return {
      logger: createLogger({ identity, sink, level: 'debug' }),
      records: () => sink.records,
    };
  };

  test('constructs lazily: no connection, no log line, and close is clean', async () => {
    const l = logging();
    const database: Database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger: l.logger,
    });
    expect(l.records()).toEqual([]);
    await database.close();
    expect(l.records().map((r) => r.message)).toEqual(['database closed']);
    expect(JSON.stringify(l.records())).not.toContain('not-a-real-password');
    expect(JSON.stringify(database)).toBe('{}');
  });

  test('rejects a configuration that is not the loaded section or a logger that is not one', () => {
    const l = logging();
    expect(() =>
      createDatabase({
        lockWaitMs: 'none',
        config: { DATABASE_URL: url as unknown as SecretValue },
        logger: l.logger,
      }),
    ).toThrow(TypeError);
    expect(() =>
      createDatabase({
        lockWaitMs: 'none',
        config: { DATABASE_URL: new SecretValue(url) },
        logger: { info: () => undefined } as unknown as Logger,
      }),
    ).toThrow(TypeError);
  });
});
