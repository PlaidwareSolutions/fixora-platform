import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogRecord, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createDeferred } from '@fixora/test-utils';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase, createDatabaseWithDriver } from './database.js';
import { type Driver, isDriverQueryError } from './driver.js';
import { createPgDriver } from './pg-driver.js';
import { SCHEMA_NAMES, isApprovedSchema } from './schemas.js';
import {
  PROBE_TABLES,
  TEST_MARKER,
  type TestAdmin,
  createTestAdmin,
} from './test-support/pg-test-admin.js';
import { jsonParam } from './transaction/params.js';
import type { Transaction } from './transaction/transaction.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

/**
 * Real PostgreSQL proof of FIX-DATA-003 (AC-01, AC-03) against the dedicated test database named
 * by `DATABASE_URL`, under the FIX-DATA-001 marker guard (S-11, S-12, S-13). Fails closed: no
 * variable, an invalid URL, an unreachable server or an approved schema without the test marker
 * all fail the suite; nothing is skipped. The rows under test live in the two probe tables of
 * `PROBE_TABLES`, created and dropped by the test administration inside marked schemas only.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the integration suite fails closed without it';

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

const STATE = `"${PROBE_TABLES.state.schema}"."${PROBE_TABLES.state.name}"`;
const OUTBOX = `"${PROBE_TABLES.outbox.schema}"."${PROBE_TABLES.outbox.name}"`;
/** Row identifiers that look like data that must never appear in a log or an error. */
const SECRET = 'not-a-real-secret-value';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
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

describe('FIX-DATA-003 transactions against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink, level: 'debug' });
  const records = (): readonly LogRecord[] => sink.records;
  let url = '';
  let admin: TestAdmin | undefined;
  let database: Database | undefined;
  let driver: Driver | undefined;
  let driverBacked: Database | undefined;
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
    await admin.dropProbeTables();
    await admin.dropOwnedLedger();
    await admin.dropOwned([...state.keys()]);
    outsideBefore = (await admin.allSchemaNames()).filter((n) => !isApprovedSchema(n));

    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger,
    });
    driver = createPgDriver(url, () => undefined);
    driverBacked = createDatabaseWithDriver(
      driver,
      logger.child({ component: 'platform-database' }),
    );
    await database.provisionSchemas();
    await admin.markOwned([...SCHEMA_NAMES]);
    await admin.createProbeTables();
  });

  afterAll(async () => {
    await database?.close();
    await driverBacked?.close();
    await admin?.end();
  });

  const ta = (): TestAdmin => {
    if (admin === undefined) throw new Error('the test admin was not created');
    return admin;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('the database handle was not created');
    return database;
  };

  const insertState = (tx: Transaction, id: string, state: string, payload?: unknown) =>
    tx.query(`INSERT INTO ${STATE} (id, state, payload) VALUES ($1, $2, $3)`, [
      id,
      state,
      payload === undefined ? null : jsonParam(payload as never),
    ]);
  const insertOutbox = (tx: Transaction, id: string, stateId: string) =>
    tx.query(`INSERT INTO ${OUTBOX} (id, state_id, payload) VALUES ($1, $2, $3)`, [
      id,
      stateId,
      jsonParam({ event_type: 'PROBE_RECORDED', state_id: stateId }),
    ]);

  test('AC-01: one unit of work commits a domain row and a platform row together and returns the callback value', async () => {
    const value = await db().transaction(async (tx) => {
      await insertState(tx, 'a', 'CREATED', { note: 'first' });
      const outbox = await insertOutbox(tx, 'evt-a', 'a');
      return { outboxRowCount: outbox.rowCount, answer: 42 };
    });
    expect(value).toEqual({ outboxRowCount: 1, answer: 42 });
    expect(await ta().probeRows('state')).toEqual([
      { id: 'a', state: 'CREATED', version: 1, payload: { note: 'first' } },
    ]);
    expect(await ta().probeRows('outbox')).toEqual([
      { id: 'evt-a', state_id: 'a', payload: { event_type: 'PROBE_RECORDED', state_id: 'a' } },
    ]);
  });

  test('AC-01: a callback that throws rolls both rows back and the thrown value propagates unchanged', async () => {
    const domainError = new Error('the domain decided to stop');
    expect(
      await rejection(
        db().transaction(async (tx) => {
          await insertState(tx, 'b', 'CREATED');
          await insertOutbox(tx, 'evt-b', 'b');
          throw domainError;
        }),
      ),
    ).toBe(domainError);
    expect((await ta().probeRows('state')).map((row) => row.id)).toEqual(['a']);
    expect((await ta().probeRows('outbox')).map((row) => row.id)).toEqual(['evt-a']);
  });

  test('a unique violation is DATABASE_CONSTRAINT_VIOLATION with the metadata kept internal and no key value anywhere', async () => {
    const failure = await appRejection(
      db().transaction(async (tx) => {
        await insertState(tx, SECRET, 'CREATED');
        await insertState(tx, SECRET, 'AGAIN'); // duplicate primary key
      }),
    );
    expect(failure.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(failure.retryable).toBe(false);
    expect(failure.details).toBeUndefined();
    expect(JSON.stringify(failure)).toBe(
      '{"code":"DATABASE_CONSTRAINT_VIOLATION","message":"A database constraint was violated.","retryable":false}',
    );
    // Retained internally on the cause only, for a server-side diagnostic path.
    expect(isDriverQueryError(failure.cause) && failure.cause.sqlstate).toBe('23505');
    expect(isDriverQueryError(failure.cause) && failure.cause.constraint).toBe(
      `${PROBE_TABLES.state.name}_pkey`,
    );
    expect(isDriverQueryError(failure.cause) && failure.cause.message).toBe(
      'the database rejected a statement',
    );
    expect((await ta().probeRows('state')).map((row) => row.id)).toEqual(['a']); // rolled back
  });

  test('a swallowed statement failure is never committed', async () => {
    let caught: unknown;
    const error = await rejection(
      db().transaction(async (tx) => {
        await insertState(tx, 'c', 'CREATED');
        try {
          await insertState(tx, 'c', 'AGAIN');
        } catch (inner) {
          caught = inner;
        }
        return 'looks committed';
      }),
    );
    expect(error).toBe(caught);
    expect(isAppError(error) && error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect((await ta().probeRows('state')).map((row) => row.id)).toEqual(['a']);
  });

  test('after a failed statement the transaction is aborted: a further statement fails and nothing commits', async () => {
    const codes: string[] = [];
    await rejection(
      db().transaction(async (tx) => {
        for (const id of ['a', 'd']) {
          try {
            await insertState(tx, id, 'X');
          } catch (inner) {
            if (isAppError(inner)) codes.push(inner.code);
          }
        }
      }),
    );
    expect(codes).toEqual(['DATABASE_CONSTRAINT_VIOLATION', 'DATABASE_STATEMENT_FAILED']);
    expect((await ta().probeRows('state')).map((row) => row.id)).toEqual(['a']);
  });

  test('an escaped Transaction handle is unusable afterwards and the pool stays healthy', async () => {
    let escaped: Transaction | undefined;
    await db().transaction((tx) => {
      escaped = tx;
      return Promise.resolve();
    });
    if (escaped === undefined) throw new Error('the handle was not captured');
    await expect(escaped.query('SELECT 1')).rejects.toBeInstanceOf(TypeError);
    await expect(
      db().transaction(async (tx) => (await tx.query<{ one: number }>('SELECT 1 AS one')).rows),
    ).resolves.toEqual([{ one: 1 }]);
  });

  test('explicit qualification: an unqualified name fails, a qualified one succeeds, and the setting is transaction-local', async () => {
    const inside = await db().transaction(
      async (tx) =>
        (await tx.query<{ search_path: string }>('SHOW search_path')).rows[0]?.search_path,
    );
    expect(inside).toBe('""');
    const failure = await appRejection(
      db().transaction(async (tx) => {
        await tx.query(`INSERT INTO ${PROBE_TABLES.state.name} (id, state) VALUES ($1, $2)`, [
          'e',
          'X',
        ]);
      }),
    );
    expect(failure.code).toBe('DATABASE_STATEMENT_FAILED');
    expect(isDriverQueryError(failure.cause) && failure.cause.sqlstate).toBe('42P01'); // undefined_table
    await db().transaction(async (tx) => {
      await insertState(tx, 'e', 'QUALIFIED');
    });
    expect((await ta().probeRows('state')).map((row) => row.id)).toEqual(['a', 'e']);
  });

  test('the qualification setting does not leak through the pooled connection after the transaction', async () => {
    if (driverBacked === undefined || driver === undefined) throw new Error('no driver handle');
    const pid = await driverBacked.transaction(
      async (tx) =>
        (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid,
    );
    const connection = await driver.connect();
    try {
      const again = await connection.query('SELECT pg_backend_pid() AS pid');
      expect(again.rows[0]?.pid).toBe(pid); // the same pooled session the transaction used
      const path = await connection.query('SHOW search_path');
      expect(path.rows[0]?.search_path).toBe(await ta().searchPath()); // the server default, as another session sees it
      expect(path.rows[0]?.search_path).not.toBe('""');
    } finally {
      connection.release();
    }
  });

  test('rowCount supports expected-version checks: a stale version updates nothing', async () => {
    const UPDATE = `UPDATE ${STATE} SET state = $2, version = version + 1 WHERE id = $1 AND version = $3`;
    const counts = await db().transaction(async (tx) => [
      (await tx.query(UPDATE, ['a', 'STALE', 7])).rowCount,
      (await tx.query(UPDATE, ['a', 'FRESH', 1])).rowCount,
    ]);
    expect(counts).toEqual([0, 1]);
    expect(await ta().probeRows('state')).toMatchObject([
      { id: 'a', state: 'FRESH', version: 2 },
      { id: 'e' },
    ]);
  });

  test('two transactions contending on one row with FOR UPDATE both commit, in lock order', async () => {
    const secondStarted = createDeferred<null>();
    const first = db().transaction(async (tx) => {
      await tx.query(`SELECT id FROM ${STATE} WHERE id = $1 FOR UPDATE`, ['a']);
      await secondStarted.promise; // the second transaction is now waiting on the lock
      await tx.query(`UPDATE ${STATE} SET state = $2, version = version + 1 WHERE id = $1`, [
        'a',
        'first',
      ]);
    });
    const second = db().transaction(async (tx) => {
      secondStarted.resolve(null);
      await tx.query(`SELECT id FROM ${STATE} WHERE id = $1 FOR UPDATE`, ['a']); // blocks until the first commits
      await tx.query(`UPDATE ${STATE} SET state = $2, version = version + 1 WHERE id = $1`, [
        'a',
        'second',
      ]);
    });
    await Promise.all([first, second]);
    expect(await ta().probeRows('state')).toMatchObject([
      { id: 'a', state: 'second', version: 4 },
      { id: 'e' },
    ]);
  });

  test('a deadlock yields exactly one DATABASE_SERIALIZATION_FAILURE and the other transaction commits', async () => {
    await db().transaction(async (tx) => {
      await insertState(tx, 'x', 'IDLE');
      await insertState(tx, 'y', 'IDLE');
    });
    const xLocked = createDeferred<null>();
    const yLocked = createDeferred<null>();
    const touch = (tx: Transaction, id: string, by: string) =>
      tx.query(`UPDATE ${STATE} SET state = $2 WHERE id = $1`, [id, by]);
    const one = db().transaction(async (tx) => {
      await touch(tx, 'x', 'one');
      xLocked.resolve(null);
      await yLocked.promise;
      await touch(tx, 'y', 'one');
      return 'one';
    });
    const two = db().transaction(async (tx) => {
      await touch(tx, 'y', 'two');
      yLocked.resolve(null);
      await xLocked.promise;
      await touch(tx, 'x', 'two');
      return 'two';
    });
    const settled = await Promise.allSettled([one, two]);
    const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
    const fulfilled = settled.filter(
      (s): s is PromiseFulfilledResult<string> => s.status === 'fulfilled',
    );
    expect(rejected).toHaveLength(1);
    expect(fulfilled).toHaveLength(1);
    const victim: unknown = rejected[0]?.reason;
    expect(isAppError(victim) && victim.code).toBe('DATABASE_SERIALIZATION_FAILURE');
    expect(isAppError(victim) && victim.retryable).toBe(true);
    expect(
      isDriverQueryError(isAppError(victim) ? victim.cause : undefined) &&
        (victim as AppError).cause,
    ).toMatchObject({ sqlstate: '40P01' });
    const winner = fulfilled[0]?.value;
    const rows = await ta().probeRows('state');
    expect(rows.find((row) => row.id === 'x')?.state).toBe(winner);
    expect(rows.find((row) => row.id === 'y')?.state).toBe(winner);
  });

  test('jsonParam round-trips jsonb: nested object, array, string and the JSON null', async () => {
    const nested = { a: [1, 2, { b: null, c: 'x' }], d: true, e: { f: 2.5, g: 'ü' } };
    const seen = await db().transaction(async (tx) => {
      await insertState(tx, 'j1', 'JSON', nested);
      await insertState(tx, 'j2', 'JSON', [1, 'two', null]);
      await insertState(tx, 'j3', 'JSON', null);
      await insertState(tx, 'j4', 'JSON', 'plain string');
      const back = await tx.query<{ id: string; payload: unknown }>(
        `SELECT id, payload FROM ${STATE} WHERE id = ANY($1::text[]) ORDER BY id`,
        [['j1', 'j2', 'j3', 'j4']],
      );
      const cast = await tx.query<{ v: unknown; t: string }>(
        'SELECT $1::jsonb AS v, jsonb_typeof($1::jsonb) AS t',
        [jsonParam({ k: [true] })],
      );
      return { back: back.rows, cast: cast.rows[0] };
    });
    expect(seen.back).toEqual([
      { id: 'j1', payload: nested },
      { id: 'j2', payload: [1, 'two', null] },
      { id: 'j3', payload: null },
      { id: 'j4', payload: 'plain string' },
    ]);
    expect(seen.cast).toEqual({ v: { k: [true] }, t: 'object' });
  });

  test('arbitrary objects and a SecretValue are rejected before any statement is sent', async () => {
    const before = records().length;
    await db().transaction(async (tx) => {
      await expect(tx.query('SELECT $1', [{ a: 1 } as never])).rejects.toBeInstanceOf(TypeError);
      await expect(
        tx.query('SELECT $1', [new SecretValue(SECRET) as never]),
      ).rejects.toBeInstanceOf(TypeError);
      expect(() => jsonParam({ s: new SecretValue(SECRET) } as never)).toThrow(TypeError);
      await tx.query('SELECT 1'); // the transaction is still usable: nothing reached the server
    });
    expect(
      records()
        .slice(before)
        .map((r) => r.result),
    ).toEqual(['committed']);
  });

  test('an unreachable PostgreSQL is DATABASE_UNAVAILABLE and leaks nothing', async () => {
    const downSink = createMemorySink();
    const down = createDatabase({
      lockWaitMs: 'none',
      config: {
        DATABASE_URL: new SecretValue(`postgres://nobody:${NOT_A_REAL_PASSWORD}@127.0.0.1:1/none`),
      },
      logger: createLogger({ identity, sink: downSink }),
    });
    const failure = await appRejection(down.transaction(() => Promise.resolve()));
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(failure.retryable).toBe(true);
    await down.close();
    const text = JSON.stringify(downSink.records);
    expect(text).not.toContain('not-a-real-password');
    expect(text).not.toContain('127.0.0.1:1');
    expect(text).not.toContain('ECONNREFUSED');
  });

  test('no log record carries SQL, parameters, rows, the URL, its user-info or driver text', () => {
    const text = JSON.stringify(records());
    expect(records().filter((r) => r.operation === 'database.transaction').length).toBeGreaterThan(
      8,
    );
    for (const needle of [
      url,
      `${new URL(url).username}@`,
      SECRET,
      'INSERT INTO',
      'SELECT ',
      'FOR UPDATE',
      'duplicate key',
      'deadlock detected',
      'does not exist',
      'FATAL',
      'ECONNREFUSED',
      'PROBE_RECORDED',
      'plain string',
    ]) {
      expect(text).not.toContain(needle);
    }
    const results = records()
      .filter((r) => r.operation === 'database.transaction')
      .map((r) => r.result);
    expect(results).toEqual(expect.arrayContaining(['committed', 'rolled-back', 'failed']));
    expect(results).not.toContain('commit-unknown'); // exercised deterministically by the unit suite only
  });

  test('the marker guard stays fail closed for probe tables: an unmarked schema refuses creation and cleanup', async () => {
    await ta().unmark('platform');
    await expect(ta().dropProbeTables()).rejects.toThrow(
      'does not carry the FIX-DATA-001 test marker',
    );
    await expect(ta().createProbeTables()).rejects.toThrow(
      'does not carry the FIX-DATA-001 test marker',
    );
    expect(await ta().probeTableExists('outbox')).toBe(true); // nothing was dropped
    await ta().markOwned(['platform']);
  });

  test('cleanup removes only the probe tables and the test-owned schemas and leaves everything else untouched', async () => {
    await ta().dropProbeTables();
    expect(await ta().probeTableExists('state')).toBe(false);
    expect(await ta().probeTableExists('outbox')).toBe(false);
    await ta().dropOwnedLedger();
    const state = await ta().approvedSchemaState();
    expect([...state.values()].every((comment) => comment === TEST_MARKER)).toBe(true);
    await ta().dropOwned([...SCHEMA_NAMES]);
    const after = await ta().allSchemaNames();
    expect(after.filter(isApprovedSchema)).toEqual([]);
    expect(after.filter((n) => !isApprovedSchema(n))).toEqual([...outsideBefore]);
  });
});
