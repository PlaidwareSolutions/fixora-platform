import { AppError, type ErrorDefinition, defineError, isAppError } from '@fixora/platform-errors';
import {
  type LogRecord,
  type Logger,
  createLogger,
  createMemorySink,
  createRequestContext,
  runWithContext,
} from '@fixora/platform-observability';
import { describe, expect, expectTypeOf, test } from 'vitest';

import { type Database, createDatabaseWithDriver } from '../database.js';
import { DriverQueryError } from '../driver.js';
import { type FakeDriverOptions, createFakeDriver } from '../test-support/fake-driver.js';
import { jsonParam } from './params.js';
import { QUALIFICATION_SQL, type Transaction, openingSql } from './transaction.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

/** Looks like what a driver would say; must never appear in an AppError or a log record. */
const DRIVER_TEXT = `ERROR: duplicate key value violates unique constraint "x_pkey" DETAIL: Key (id)=(not-a-real-secret-value) already exists at postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal/fixora`;
const SECRET = 'not-a-real-secret-value';
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

const seam = (kind: 'connection' | 'statement', sqlstate?: string): DriverQueryError =>
  new DriverQueryError({ kind, sqlstate, constraint: 'x_pkey', cause: new Error(DRIVER_TEXT) });

const DOMAIN_ERROR: ErrorDefinition = defineError({
  code: 'SCOPE_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The scope changed before this approval was processed.',
  owner: 'FIX-DATA-003-test',
});

function harness(options: FakeDriverOptions = {}) {
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const driver = createFakeDriver(options);
  const database = createDatabaseWithDriver(
    driver,
    logger.child({ component: 'platform-database' }),
  );
  const records = (): readonly LogRecord[] => sink.records;
  const summary = (): LogRecord | undefined =>
    records().findLast((r) => r.operation === 'database.transaction');
  return { sink, driver, database, records, summary };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

async function appRejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await rejection(promise);
  if (isAppError(error)) return error;
  throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
}

function expectNoLeak(h: { records(): readonly LogRecord[] }, failure?: unknown): void {
  const text = JSON.stringify(h.records());
  for (const needle of [
    SECRET,
    'not-a-real-password',
    'db.internal',
    'x_pkey',
    'INSERT INTO',
    'SELECT',
  ]) {
    expect(text).not.toContain(needle);
  }
  if (failure !== undefined) {
    const serialised = JSON.stringify(failure);
    for (const needle of [SECRET, 'not-a-real-password', 'db.internal', 'x_pkey']) {
      expect(serialised).not.toContain(needle);
      if (failure instanceof Error) expect(failure.message).not.toContain(needle);
    }
  }
}

const INSERT = 'INSERT INTO "service"."things" (id, payload) VALUES ($1, $2)';
const SELECT = 'SELECT id, version FROM "service"."things" WHERE id = $1';

describe('Database.transaction: the protocol (FIX-DATA-003 S-3, S-4, S-5)', () => {
  test('commits: connect, BEGIN, the qualification setting, the statements, COMMIT; returns the callback value; releases the connection', async () => {
    const h = harness({ respond: [{ statement: /^SELECT id/, rows: [{ id: 'a', version: 3 }] }] });
    const value = await h.database.transaction(async (tx) => {
      await tx.query(INSERT, ['a', jsonParam({ k: 1 })]);
      const found = await tx.query<{ id: string; version: number }>(SELECT, ['a']);
      expectTypeOf(found.rows).toEqualTypeOf<readonly { id: string; version: number }[]>();
      return { id: found.rows[0]?.id, version: found.rows[0]?.version, count: found.rowCount };
    });
    expect(value).toEqual({ id: 'a', version: 3, count: 1 });
    expect(h.driver.statements).toEqual(['BEGIN', QUALIFICATION_SQL, INSERT, SELECT, 'COMMIT']);
    expect(h.driver.applied).toEqual([INSERT, SELECT]); // committed
    expect(h.driver.releases).toEqual([false]);
    expect(h.driver.connections).toBe(1);
    const record = h.summary();
    expect(record).toMatchObject({
      level: 'debug',
      message: 'database transaction committed',
      component: 'platform-database',
      operation: 'database.transaction',
      result: 'committed',
      statement_count: 2,
    });
    expect(typeof record?.duration_ms).toBe('number');
    expect(Object.keys(record ?? {})).not.toContain('error_code');
    expectNoLeak(h);
  });

  test('parameters are bound, never interpolated: JSON becomes text, arrays, Date, bytes and bigint pass through', async () => {
    const h = harness();
    const at = new Date(0);
    const bytes = new Uint8Array([7]);
    await h.database.transaction(async (tx) => {
      await tx.query(INSERT, ['a', jsonParam({ nested: [1, { b: null }] })]);
      await tx.query('SELECT $1, $2, $3, $4', [['x', null], at, bytes, 9n]);
    });
    expect(h.driver.parameters).toEqual([
      undefined,
      undefined,
      ['a', '{"nested":[1,{"b":null}]}'],
      [['x', null], at, bytes, 9n],
      undefined,
    ]);
  });

  test('the Row generic is a compile-time assertion only: rows are whatever the driver returned', async () => {
    const h = harness({ respond: [{ statement: /^SELECT/, rows: [{ unexpected: true }] }] });
    const rows = await h.database.transaction(async (tx) => {
      const result = await tx.query<{ id: string }>(SELECT, ['a']);
      return result.rows;
    });
    expect(rows).toEqual([{ unexpected: true }]);
    expect(Object.isFrozen(rows)).toBe(true);
  });

  test('rowCount passes through and is 0 when the driver reports none', async () => {
    const h = harness({
      respond: [{ statement: /^UPDATE .* AND version = \$2/, rowCount: 0 }],
    });
    const counts = await h.database.transaction(async (tx) => [
      (
        await tx.query(
          'UPDATE "service"."things" SET version = version + 1 WHERE id = $1 AND version = $2',
          ['a', 1],
        )
      ).rowCount,
      (await tx.query('SELECT 1')).rowCount,
      (await tx.query('DELETE FROM "service"."things" WHERE id = $1', ['a'])).rowCount,
    ]);
    expect(counts).toEqual([0, 1, 0]);
  });

  test('a callback that throws a domain AppError rolls back and that same instance propagates', async () => {
    const h = harness();
    const thrown = new AppError(DOMAIN_ERROR, { details: { current_scope_version_id: 'v2' } });
    const error = await rejection(
      h.database.transaction(async (tx) => {
        await tx.query(INSERT, ['a', 'x']);
        throw thrown;
      }),
    );
    expect(error).toBe(thrown);
    expect(h.driver.statements).toEqual(['BEGIN', QUALIFICATION_SQL, INSERT, 'ROLLBACK']);
    expect(h.driver.applied).toEqual([]); // nothing committed
    expect(h.driver.releases).toEqual([false]);
    expect(h.summary()).toMatchObject({
      level: 'info',
      message: 'database transaction rolled back',
      result: 'rolled-back',
      statement_count: 1,
      error_code: 'SCOPE_VERSION_CONFLICT',
    });
  });

  test('a callback that throws a plain value rolls back and that value propagates unchanged; the log line describes it safely', async () => {
    const h = harness();
    const thrown = new TypeError('a programming error');
    expect(await rejection(h.database.transaction(() => Promise.reject(thrown)))).toBe(thrown);
    expect(h.driver.statements.at(-1)).toBe('ROLLBACK');
    expect(h.summary()).toMatchObject({ result: 'rolled-back', error_code: 'INTERNAL_UNEXPECTED' });
    const text = await rejection(h.database.transaction(() => Promise.reject(new Error('plain'))));
    expect(text).toBeInstanceOf(Error);
    expect(h.summary()).toMatchObject({ result: 'rolled-back', error_code: 'INTERNAL_UNEXPECTED' });
  });

  test('a failed statement rejects tx.query with a normalised AppError; rethrowing it rolls back and nothing is committed', async () => {
    const h = harness({ failOn: { statement: /^INSERT/, error: seam('statement', '23505') } });
    const failure = await appRejection(
      h.database.transaction(async (tx) => {
        await tx.query('SELECT 1');
        await tx.query(INSERT, [SECRET, 'x']);
      }),
    );
    expect(failure.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(failure.retryable).toBe(false);
    expect(failure.details).toBeUndefined();
    expect(failure.cause).toBeInstanceOf(DriverQueryError);
    expect(h.driver.statements).toEqual([
      'BEGIN',
      QUALIFICATION_SQL,
      'SELECT 1',
      INSERT,
      'ROLLBACK',
    ]);
    expect(h.driver.applied).toEqual([]);
    expect(h.driver.releases).toEqual([false]);
    expect(h.summary()).toMatchObject({
      result: 'rolled-back',
      error_code: 'DATABASE_CONSTRAINT_VIOLATION',
    });
    expectNoLeak(h, failure);
  });

  test('a swallowed statement failure is never committed: ROLLBACK and the remembered failure is thrown', async () => {
    const h = harness({ failOn: { statement: /^INSERT/, error: seam('statement', '23505') } });
    let caught: unknown;
    const error = await rejection(
      h.database.transaction(async (tx) => {
        try {
          await tx.query(INSERT, ['a', 'x']);
        } catch (inner) {
          caught = inner; // the callback decides to continue as if nothing happened
        }
        return 'looks fine';
      }),
    );
    expect(error).toBe(caught);
    expect(isAppError(error) && error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(h.driver.statements).toEqual(['BEGIN', QUALIFICATION_SQL, INSERT, 'ROLLBACK']);
    expect(h.driver.statements).not.toContain('COMMIT');
    expect(h.driver.applied).toEqual([]);
    expect(h.summary()).toMatchObject({
      level: 'error',
      message: 'database transaction failed: a failed statement cannot be committed',
      result: 'failed',
      error_code: 'DATABASE_CONSTRAINT_VIOLATION',
    });
  });

  test('after a failed statement, further statements fail with the aborted-transaction condition and still nothing commits', async () => {
    const h = harness({ failOn: { statement: /^INSERT/, error: seam('statement', '23505') } });
    const codes: string[] = [];
    await rejection(
      h.database.transaction(async (tx) => {
        for (const sql of [INSERT, 'SELECT 1']) {
          try {
            await tx.query(sql, sql === INSERT ? ['a', 'x'] : undefined);
          } catch (inner) {
            if (isAppError(inner)) codes.push(inner.code);
          }
        }
      }),
    );
    expect(codes).toEqual(['DATABASE_CONSTRAINT_VIOLATION', 'DATABASE_STATEMENT_FAILED']);
    expect(h.driver.statements.at(-1)).toBe('ROLLBACK');
    expect(h.driver.applied).toEqual([]);
  });

  test('a statement still in flight when the callback returns is awaited before any decision', async () => {
    const h = harness({ failOn: { statement: /^INSERT/, error: seam('statement', '23505') } });
    const error = await appRejection(
      h.database.transaction((tx) => {
        void tx.query(INSERT, ['a', 'x']).catch(() => undefined); // fire and forget
        return Promise.resolve('returned early');
      }),
    );
    expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(h.driver.statements).toEqual(['BEGIN', QUALIFICATION_SQL, INSERT, 'ROLLBACK']);
  });

  test('an escaped Transaction handle rejects with a TypeError and touches no connection', async () => {
    const h = harness();
    let escaped: Transaction | undefined;
    await h.database.transaction((tx) => {
      escaped = tx;
      return Promise.resolve();
    });
    const before = h.driver.statements.length;
    if (escaped === undefined) throw new Error('the handle was not captured');
    const error = await rejection(escaped.query('SELECT 1'));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain('the transaction has ended');
    expect(h.driver.statements.length).toBe(before);
    expect(h.driver.connections).toBe(1);
    expect(Object.isFrozen(escaped)).toBe(true);
    expect(Object.keys(escaped)).toEqual(['query']);
  });

  test('a handle that escaped a failed callback is sealed too', async () => {
    const h = harness();
    let escaped: Transaction | undefined;
    await rejection(
      h.database.transaction((tx) => {
        escaped = tx;
        return Promise.reject(new Error('boom'));
      }),
    );
    if (escaped === undefined) throw new Error('the handle was not captured');
    await expect(escaped.query('SELECT 1')).rejects.toBeInstanceOf(TypeError);
  });

  test('a blank statement or an unsupported parameter is a TypeError that touches no connection and does not abort the transaction', async () => {
    const h = harness();
    const seen: string[] = [];
    const value = await h.database.transaction(async (tx) => {
      for (const attempt of [
        () => tx.query('   '),
        () => tx.query('SELECT $1', [{ a: 1 } as never]),
        () => tx.query('SELECT $1', [undefined as never]),
      ]) {
        const error = await rejection(attempt());
        expect(error).toBeInstanceOf(TypeError);
        seen.push((error as TypeError).message);
      }
      await tx.query('SELECT 1');
      return 'ok';
    });
    expect(value).toBe('ok');
    expect(h.driver.statements).toEqual(['BEGIN', QUALIFICATION_SQL, 'SELECT 1', 'COMMIT']);
    expect(seen[0]).toContain('non-empty SQL');
    expect(seen[1]).toContain('jsonParam()');
    expect(seen[2]).toContain('use null');
  });

  test('a failed connection is DATABASE_UNAVAILABLE, retryable, and nothing runs', async () => {
    const h = harness({ connectError: new Error(DRIVER_TEXT) });
    const failure = await appRejection(h.database.transaction(() => Promise.resolve()));
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(failure.retryable).toBe(true);
    expect(h.driver.statements).toEqual([]);
    expect(h.summary()).toMatchObject({
      level: 'error',
      message: 'database transaction not started: connection failed',
      result: 'failed',
      error_code: 'DATABASE_UNAVAILABLE',
      statement_count: 0,
    });
    expectNoLeak(h, failure);
  });

  test('a failed BEGIN or qualification setting fails the transaction and discards the connection', async () => {
    const begin = harness({ failOn: { statement: /^BEGIN$/, error: seam('statement', '42601') } });
    const first = await appRejection(begin.database.transaction(() => Promise.resolve()));
    expect(first.code).toBe('DATABASE_STATEMENT_FAILED');
    expect(begin.driver.releases).toEqual([true]);
    expect(begin.summary()).toMatchObject({ result: 'failed', connection_discarded: true });

    const setting = harness({ failOn: { statement: /^SET LOCAL/, error: seam('connection') } });
    const second = await appRejection(setting.database.transaction(() => Promise.resolve()));
    expect(second.code).toBe('DATABASE_UNAVAILABLE');
    expect(setting.driver.releases).toEqual([true]);
  });

  test('a COMMIT whose reply never arrives is DATABASE_COMMIT_UNKNOWN: ambiguous, not retryable, connection discarded, reconciliation logged', async () => {
    const h = harness({ failOn: { statement: /^COMMIT$/, error: seam('connection') } });
    const failure = await appRejection(
      h.database.transaction(async (tx) => {
        await tx.query(INSERT, ['a', 'x']);
        return 'value never returned';
      }),
    );
    expect(failure.code).toBe('DATABASE_COMMIT_UNKNOWN');
    expect(failure.retryable).toBe(false);
    expect(failure.details).toBeUndefined();
    expect(h.driver.statements).toEqual(['BEGIN', QUALIFICATION_SQL, INSERT, 'COMMIT']);
    expect(h.driver.statements).not.toContain('ROLLBACK'); // the outcome is unknown; nothing pretends to know
    expect(h.driver.releases).toEqual([true]);
    expect(h.summary()).toMatchObject({
      level: 'error',
      message: 'database transaction outcome unknown: reconcile before any retry',
      result: 'commit-unknown',
      error_code: 'DATABASE_COMMIT_UNKNOWN',
      connection_discarded: true,
    });
    expectNoLeak(h, failure);
  });

  test('a COMMIT the server rejected for a serialization reason is DATABASE_SERIALIZATION_FAILURE, retryable, and the server rolled back', async () => {
    const h = harness({ failOn: { statement: /^COMMIT$/, error: seam('statement', '40001') } });
    const failure = await appRejection(h.database.transaction(() => Promise.resolve()));
    expect(failure.code).toBe('DATABASE_SERIALIZATION_FAILURE');
    expect(failure.retryable).toBe(true);
    expect(h.driver.releases).toEqual([true]);
    expect(h.summary()).toMatchObject({
      result: 'failed',
      error_code: 'DATABASE_SERIALIZATION_FAILURE',
    });
  });

  test('a deadlock inside the callback is DATABASE_SERIALIZATION_FAILURE and rolls back', async () => {
    const h = harness({ failOn: { statement: /^UPDATE/, error: seam('statement', '40P01') } });
    const failure = await appRejection(
      h.database.transaction(async (tx) => {
        await tx.query('UPDATE "service"."things" SET state = $1', ['x']);
      }),
    );
    expect(failure.code).toBe('DATABASE_SERIALIZATION_FAILURE');
    expect(failure.retryable).toBe(true);
    expect(h.driver.statements.at(-1)).toBe('ROLLBACK');
  });

  test('defence in depth: a COMMIT the server answers with ROLLBACK is a failure, never a success', async () => {
    const h = harness({ commitReportsRollback: true });
    const failure = await appRejection(
      h.database.transaction(async (tx) => {
        await tx.query(INSERT, ['a', 'x']);
        return 'would have been returned';
      }),
    );
    expect(failure.code).toBe('DATABASE_STATEMENT_FAILED');
    expect(h.driver.applied).toEqual([]);
    expect(h.summary()).toMatchObject({
      result: 'failed',
      message: 'database transaction failed: the server rolled it back at commit',
    });
  });

  test('a ROLLBACK that fails after a callback error discards the connection and still throws the callback error', async () => {
    const h = harness({ failOn: { statement: /^ROLLBACK$/, error: seam('statement', '25P02') } });
    const thrown = new Error('domain decided to stop');
    expect(await rejection(h.database.transaction(() => Promise.reject(thrown)))).toBe(thrown);
    expect(h.driver.releases).toEqual([true]);
    expect(h.summary()).toMatchObject({ result: 'rolled-back', connection_discarded: true });
  });

  test('a connection-class statement failure is DATABASE_UNAVAILABLE and the dead connection is discarded', async () => {
    const h = harness({ failOn: { statement: /^INSERT/, error: seam('connection', '08006') } });
    const failure = await appRejection(
      h.database.transaction(async (tx) => {
        await tx.query(INSERT, ['a', 'x']);
      }),
    );
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(failure.retryable).toBe(true);
    expect(h.driver.releases).toEqual([true]);
    expect(h.summary()).toMatchObject({
      result: 'rolled-back',
      error_code: 'DATABASE_UNAVAILABLE',
      connection_discarded: true,
    });
  });

  test('the summary line carries the ambient correlation context', async () => {
    const h = harness();
    const { context } = createRequestContext({ request_id: 'req-1', correlation_id: 'corr-1' });
    await runWithContext(context, () => h.database.transaction(() => Promise.resolve()));
    expect(h.summary()).toMatchObject({
      request_id: 'req-1',
      correlation_id: 'corr-1',
      result: 'committed',
    });
  });

  test('logging never changes the outcome: a throwing logger still commits and still fails closed', async () => {
    const throwing: Logger = {
      level: 'debug',
      isEnabled: () => true,
      child: () => throwing,
      debug: () => {
        throw new Error('sink exploded');
      },
      info: () => {
        throw new Error('sink exploded');
      },
      warn: () => {
        throw new Error('sink exploded');
      },
      error: () => {
        throw new Error('sink exploded');
      },
    };
    const driver = createFakeDriver();
    const database: Database = createDatabaseWithDriver(driver, throwing);
    await expect(database.transaction(() => Promise.resolve('ok'))).resolves.toBe('ok');
    expect(driver.statements.at(-1)).toBe('COMMIT');
    const failing = createDatabaseWithDriver(
      createFakeDriver({ failOn: { statement: /^COMMIT$/, error: seam('connection') } }),
      throwing,
    );
    expect((await appRejection(failing.transaction(() => Promise.resolve()))).code).toBe(
      'DATABASE_COMMIT_UNKNOWN',
    );
  });

  test('transaction after close, and a non-function callback, are TypeErrors', async () => {
    const h = harness();
    await expect(h.database.transaction('nope' as never)).rejects.toBeInstanceOf(TypeError);
    await h.database.close();
    await expect(h.database.transaction(() => Promise.resolve())).rejects.toThrow(
      'the database has been closed',
    );
  });

  test('no log record carries SQL, parameters, rows, credential-like text or driver text across every path', async () => {
    const h = harness({
      respond: [{ statement: /^SELECT secret/, rows: [{ secret: SECRET }] }],
      failOn: { statement: /^INSERT/, error: seam('statement', '23505') },
    });
    await h.database.transaction(async (tx) => {
      const result = await tx.query('SELECT secret FROM "service"."things"');
      expect(result.rows).toEqual([{ secret: SECRET }]);
    });
    await rejection(
      h.database.transaction(async (tx) => {
        await tx.query(INSERT, [SECRET, SECRET]);
      }),
    );
    expect(h.records().length).toBeGreaterThan(1);
    expectNoLeak(h);
  });
});

describe('the wait for a lock (G-COM-005-62)', () => {
  const opened = async (handle: number | 'none', own?: number): Promise<readonly string[]> => {
    const driver = createFakeDriver();
    const logger = createLogger({ identity, sink: createMemorySink() });
    const database = createDatabaseWithDriver(driver, logger, handle);
    await database.transaction(
      () => Promise.resolve(),
      own === undefined ? undefined : { lockWaitMs: own },
    );
    return driver.statements;
  };

  test('is set in the statement that opens the transaction, and only for it', async () => {
    const limited = `${QUALIFICATION_SQL}; SET LOCAL lock_timeout = 3000`;
    expect(openingSql(3000)).toBe(limited);
    expect(await opened(3000)).toEqual(['BEGIN', limited, 'COMMIT']);
    expect(await opened(3000, 30_000)).toEqual(['BEGIN', openingSql(30_000), 'COMMIT']);
    expect(await opened('none')).toEqual(['BEGIN', QUALIFICATION_SQL, 'COMMIT']);
  });

  test('a limit that is not allowed opens nothing', async () => {
    await expect(opened(3000, 0)).rejects.toThrow(TypeError);
    await expect(opened(3000, 30_001)).rejects.toThrow(TypeError);
  });

  test('nothing here limits how long a statement or a transaction works', () => {
    expect(openingSql(3000)).not.toMatch(/statement_timeout|transaction_timeout|idle/);
  });
});
