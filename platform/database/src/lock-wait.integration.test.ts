import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createDeferred } from '@fixora/test-utils';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import type { LockWait } from './pools.js';
import { SCHEMA_NAMES } from './schemas.js';
import {
  PROBE_TABLES,
  TEST_MARKER,
  type TestAdmin,
  createTestAdmin,
} from './test-support/pg-test-admin.js';
import { isWaitLimitFailure } from './transaction/normalize.js';
import type { Transaction } from './transaction/transaction.js';

/**
 * G-COM-005-62 on a real PostgreSQL: a step waits for a lock only so long. Each test holds the lock on a
 * second connection, with limits of a few hundred milliseconds in place of the real seconds.
 */
const STATE = `"${PROBE_TABLES.state.schema}"."${PROBE_TABLES.state.name}"`;
const NEEDLE = 'not-a-real-secret-value';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL must name the dedicated integration-test database');
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

describe('the wait for a lock, against a real PostgreSQL (G-COM-005-62)', () => {
  const sink = createMemorySink();
  const open: Database[] = [];
  let admin: TestAdmin;
  let holder: Database;
  let limited: Database;
  /** One connection only, so that the next transaction has the same one. */
  const connect = (lockWaitMs: LockWait): Database => {
    const database = createDatabase({
      lockWaitMs,
      pool: { max: lockWaitMs === 'none' ? 5 : 1 },
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink,
        level: 'debug',
      }),
    });
    open.push(database);
    return database;
  };

  beforeAll(async () => {
    admin = createTestAdmin(testDatabaseUrl());
    const state = await admin.approvedSchemaState();
    if ([...state.values()].some((comment) => comment !== TEST_MARKER)) {
      throw new Error('refusing to run: an approved schema has no test marker');
    }
    await admin.dropProbeTables();
    await admin.dropOwnedLedger();
    await admin.dropOwned([...state.keys()]);
    holder = connect('none');
    limited = connect(300);
    await holder.provisionSchemas();
    await admin.markOwned([...SCHEMA_NAMES]);
    await admin.createProbeTables();
    await holder.transaction((tx) =>
      tx.query(`INSERT INTO ${STATE} (id, state) VALUES ('a', 'NEW'), ('b', 'NEW')`),
    );
  });
  beforeEach(() => holder.transaction((tx) => tx.query(`UPDATE ${STATE} SET state = 'NEW'`)));
  afterAll(async () => {
    for (const database of open) await database.close();
    await admin.end();
  });

  const touch = (tx: Transaction, id: string, state = 'DONE') =>
    tx.query(`UPDATE ${STATE} SET state = $2 WHERE id = $1`, [id, state]);
  const states = async () =>
    (await admin.probeRows('state')).map((row) => String(row.state)).sort();
  /** Holds the row until the returned function is called. */
  async function hold(id: string): Promise<() => Promise<void>> {
    const held = createDeferred<null>();
    const release = createDeferred<null>();
    const holding = holder.transaction(async (tx) => {
      await tx.query(`SELECT 1 FROM ${STATE} WHERE id = $1 FOR UPDATE`, [id]);
      held.resolve(null);
      await release.promise;
    });
    await held.promise;
    return async () => {
      release.resolve(null);
      await holding;
    };
  }
  async function failureOf(work: Promise<unknown>): Promise<AppError> {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error;
      throw error;
    }
    throw new Error('expected a rejection');
  }

  test('a step that waits longer than the limit ends, may be repeated, and wrote nothing; afterwards it works', async () => {
    const release = await hold('a');
    const failure = await failureOf(
      limited.transaction(async (tx) => {
        await touch(tx, 'b');
        await touch(tx, 'a');
      }),
    );
    expect([failure.code, failure.retryable]).toEqual(['DATABASE_SERIALIZATION_FAILURE', true]);
    expect(isWaitLimitFailure(failure)).toBe(true);
    expect(await states()).toEqual(['NEW', 'NEW']);
    await release();
    await limited.transaction((tx) => touch(tx, 'a'));
    expect(await states()).toEqual(['DONE', 'NEW']);
  });

  test('a failure that the step itself swallows still writes nothing', async () => {
    const release = await hold('a');
    const failure = await failureOf(
      limited.transaction(async (tx) => {
        await touch(tx, 'b');
        await touch(tx, 'a').catch(() => undefined);
      }),
    );
    expect(isWaitLimitFailure(failure)).toBe(true);
    await release();
    expect(await states()).toEqual(['NEW', 'NEW']);
  });

  test('the limit counts for each lock alone: two that are each freed in time are both taken', async () => {
    const one = await hold('a');
    const two = await hold('b');
    const working = limited.transaction(async (tx) => {
      await touch(tx, 'a');
      await touch(tx, 'b');
    });
    await sleep(200);
    await one();
    await sleep(200);
    await two();
    await working;
    expect(await states()).toEqual(['DONE', 'DONE']);
  });

  test('when the second one is not freed, the step ends and nothing of it is written', async () => {
    const release = await hold('b');
    const failure = await failureOf(
      limited.transaction(async (tx) => {
        await touch(tx, 'a');
        await touch(tx, 'b');
      }),
    );
    expect(isWaitLimitFailure(failure)).toBe(true);
    await release();
    expect(await states()).toEqual(['NEW', 'NEW']);
  });

  test('work that waits for nobody is not cut, however long it takes', async () => {
    await limited.transaction(async (tx) => {
      await tx.query('SELECT pg_sleep(0.7)');
      await touch(tx, 'a');
      await sleep(400);
    });
    expect(await states()).toEqual(['DONE', 'NEW']);
  });

  test('one transaction may wait longer, and the connection keeps neither limit', async () => {
    const release = await hold('a');
    const patient = limited.transaction((tx) => touch(tx, 'a'), { lockWaitMs: 5_000 });
    await sleep(600);
    await release();
    await patient;
    const shown = (database: Database) =>
      database.transaction(
        async (tx) =>
          (await tx.query<{ lock_timeout: string }>('SHOW lock_timeout')).rows[0]?.lock_timeout,
      );
    // the same single connection
    expect(await shown(limited)).toBe('300ms');
    expect(await admin.probeRows('state')).toHaveLength(2);
    const again = await hold('a');
    expect(isWaitLimitFailure(await failureOf(limited.transaction((tx) => touch(tx, 'a'))))).toBe(
      true,
    );
    await again();
    expect(await shown(holder)).toBe('0');
  });

  test('a limit that a step sets itself, as the consumers do, wins over this one', async () => {
    const release = await hold('a');
    const consumer = limited.transaction(async (tx) => {
      await tx.query("SELECT set_config('lock_timeout', $1, true)", ['5000']);
      await touch(tx, 'a');
    });
    await sleep(600);
    await release();
    await consumer;
    expect(await states()).toEqual(['DONE', 'NEW']);
  });

  test('the log names what it was and how long the limit is, and no statement or value', async () => {
    const release = await hold('a');
    const before = sink.records.length;
    await failureOf(limited.transaction((tx) => touch(tx, 'a', NEEDLE)));
    await release();
    const records = sink.records.slice(before);
    expect(
      records.find((record) => record.message === 'database lock wait reached its limit'),
    ).toMatchObject({ level: 'warn', sqlstate: '55P03', lock_wait_ms: 300 });
    expect(
      records.find((record) => record.message === 'database transaction rolled back'),
    ).toMatchObject({ error_code: 'DATABASE_SERIALIZATION_FAILURE', sqlstate: '55P03' });
    expect(JSON.stringify(records)).not.toMatch(new RegExp(`${NEEDLE}|UPDATE|data003`));
  });
});
