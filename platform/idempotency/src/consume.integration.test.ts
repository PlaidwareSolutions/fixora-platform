import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { consumeOnce } from './consume.js';

/**
 * Real PostgreSQL proof of FIX-EVT-004 (AC-01, AC-03) against the dedicated test database named by
 * `DATABASE_URL`, under the marker guard shared with the database, audit and outbox suites. Fails
 * closed: no variable, an invalid URL, an unreachable server or an approved schema without the test
 * marker fails the suite; nothing is skipped. Everything the suite creates is removed afterwards.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-EVT-004 integration suite fails closed without it';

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

const PROBE = 'operations.evt004_probe_effect';

/** True while the promise has not settled: the delivery is blocked on the other transaction's row. */
const stillPending = (p: Promise<unknown>) =>
  Promise.race([
    p.then(
      () => false,
      () => false,
    ),
    Promise.resolve(true),
  ]);
const CONSUMER = 'operations.evt004_projection';
const eventId = (n: number) => `0f6a9a3e-6c2b-4f0e-9b1a-0000000004${String(n).padStart(2, '0')}`;

describe('FIX-EVT-004 consumer idempotency against a real PostgreSQL', () => {
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
    level: 'debug',
  });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  /** The sample consumer effect: one projection row per delivery it applies. */
  const project = (consumer: string, id: string, effectId: string) => (tx: Transaction) =>
    tx
      .query(`INSERT INTO ${PROBE} (id, event_id, consumer) VALUES ($1, $2, $3)`, [
        effectId,
        id,
        consumer,
      ])
      .then(() => effectId);
  const effects = async (id: string, consumer = CONSUMER) =>
    (
      await adm().rows<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${PROBE} WHERE event_id = $1 AND consumer = $2`,
        [id, consumer],
      )
    )[0]?.n;
  const deliver = (id: string, effectId: string, consumer = CONSUMER) =>
    db().transaction((tx) =>
      consumeOnce(tx, { consumer, event: { event_id: id } }, project(consumer, id, effectId)),
    );

  beforeAll(async () => {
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
          columns: 'id text PRIMARY KEY, event_id uuid NOT NULL, consumer text NOT NULL',
        },
      ],
      tables: ['platform.idempotency_records'],
    });
    await admin.assertDedicated(); // unreachable server or foreign data: rejects here, explicitly
    await admin.tearDown(); // leftovers of an interrupted run, under the marker guard
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01: a first delivery applies one effect and records the event; a redelivery applies nothing', async () => {
    const first = await deliver(eventId(1), 'effect-1a');
    expect(first).toEqual({ outcome: 'applied', result: 'effect-1a' });
    const again = await deliver(eventId(1), 'effect-1b');
    expect(again).toEqual({ outcome: 'duplicate' });
    expect(await effects(eventId(1))).toBe('1');
    const markers = await adm().rows<Record<string, unknown>>(
      'SELECT * FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [`event-consumer:${CONSUMER}`, eventId(1)],
    );
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      status: 'completed',
      actor_id: null,
      request_hash: null,
      result_reference: null,
      response_snapshot_or_hash: null,
    });
    // FIX-ID-004 D13: stamped 30 days (the consumer-dedupe-marker window) after the claim
    const createdAt = markers[0]?.created_at as Date;
    const expiresAt = markers[0]?.expires_at as Date;
    expect(createdAt).toBeInstanceOf(Date);
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(30 * 86_400_000);
  });

  test('AC-01: a failed handler rolls the marker back with its effect, and the next delivery applies exactly once', async () => {
    const error = await rejection(
      db().transaction((tx) =>
        consumeOnce(
          tx,
          { consumer: CONSUMER, event: { event_id: eventId(2) } },
          async (handlerTx) => {
            await project(CONSUMER, eventId(2), 'effect-2a')(handlerTx);
            throw new Error('fixture: the projection failed after writing');
          },
        ),
      ),
    );
    expect((error as Error).message).toContain('failed after writing');
    expect(await effects(eventId(2))).toBe('0');
    expect(await deliver(eventId(2), 'effect-2b')).toEqual({
      outcome: 'applied',
      result: 'effect-2b',
    });
    expect(await effects(eventId(2))).toBe('1');
  });

  test('AC-01: two concurrent deliveries of one event produce exactly one effect; the second waits and sees the marker', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = db().transaction((tx) =>
      consumeOnce(
        tx,
        { consumer: CONSUMER, event: { event_id: eventId(3) } },
        async (handlerTx) => {
          started();
          await held; // the marker is inserted and uncommitted while the second delivery arrives
          return project(CONSUMER, eventId(3), 'effect-3a')(handlerTx);
        },
      ),
    );
    await firstStarted;
    const second = deliver(eventId(3), 'effect-3b');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await stillPending(second)).toBe(true); // the second insert is waiting on the row lock
    release();
    const outcomes = await Promise.all([first, second]);
    expect(outcomes[0]).toEqual({ outcome: 'applied', result: 'effect-3a' });
    expect(outcomes[1]).toEqual({ outcome: 'duplicate' });
    expect(await effects(eventId(3))).toBe('1');
  });

  test('AC-01: when the first concurrent delivery rolls back, the waiting one applies; still exactly one effect', async () => {
    let fail: () => void = () => undefined;
    const held = new Promise<never>((_, reject) => {
      fail = () => {
        reject(new Error('fixture: first delivery crashed'));
      };
    });
    let started: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = rejection(
      db().transaction((tx) =>
        consumeOnce(tx, { consumer: CONSUMER, event: { event_id: eventId(4) } }, async () => {
          started();
          await held;
        }),
      ),
    );
    await firstStarted;
    const second = deliver(eventId(4), 'effect-4b');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await stillPending(second)).toBe(true);
    fail();
    const [firstError, secondOutcome] = await Promise.all([first, second]);
    expect((firstError as Error).message).toContain('crashed');
    expect(secondOutcome).toEqual({ outcome: 'applied', result: 'effect-4b' });
    expect(await effects(eventId(4))).toBe('1');
  });

  test('two consumers of the same event each apply once: the operation namespace keeps them apart', async () => {
    const other = 'growth.evt004_metrics';
    expect(await deliver(eventId(5), 'effect-5a')).toEqual({
      outcome: 'applied',
      result: 'effect-5a',
    });
    expect(await deliver(eventId(5), 'effect-5b', other)).toEqual({
      outcome: 'applied',
      result: 'effect-5b',
    });
    expect(await deliver(eventId(5), 'effect-5c', other)).toEqual({ outcome: 'duplicate' });
    expect(await effects(eventId(5))).toBe('1');
    expect(await effects(eventId(5), other)).toBe('1');
  });

  test('a caller that swallows a failed handler and commits stores no false marker; the next delivery applies', async () => {
    await db().transaction(async (tx) => {
      try {
        await consumeOnce(tx, { consumer: CONSUMER, event: { event_id: eventId(6) } }, () =>
          Promise.reject(new Error('fixture: failed before any effect')),
        );
      } catch {
        // a consumer loop that logs and carries on: the marker must not survive the commit
      }
    });
    const markers = await adm().rows(
      'SELECT 1 FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [`event-consumer:${CONSUMER}`, eventId(6)],
    );
    expect(markers).toHaveLength(0);
    expect(await deliver(eventId(6), 'effect-6b')).toEqual({
      outcome: 'applied',
      result: 'effect-6b',
    });
    expect(await effects(eventId(6))).toBe('1');
  });

  test('a database failure inside the handler leaves the transaction aborted: the failure propagates and nothing is stored', async () => {
    const error = await rejection(
      db().transaction((tx) =>
        consumeOnce(tx, { consumer: CONSUMER, event: { event_id: eventId(7) } }, (handlerTx) =>
          handlerTx.query('INSERT INTO operations.evt004_missing_table (id) VALUES (1)'),
        ),
      ),
    );
    expect(isAppError(error) && error.code).toBe('DATABASE_STATEMENT_FAILED');
    const markers = await adm().rows(
      'SELECT 1 FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [`event-consumer:${CONSUMER}`, eventId(7)],
    );
    expect(markers).toHaveLength(0);
    expect(await deliver(eventId(7), 'effect-7b')).toEqual({
      outcome: 'applied',
      result: 'effect-7b',
    });
  });

  test('AC-03: the table refuses an unknown status and a second marker for the same key', async () => {
    expect(await deliver(eventId(8), 'effect-8a')).toEqual({
      outcome: 'applied',
      result: 'effect-8a',
    });
    const insert = (status: string) =>
      rejection(
        db().transaction((tx) =>
          tx.query(
            'INSERT INTO platform.idempotency_records (operation, idempotency_key, status) VALUES ($1, $2, $3)',
            [`event-consumer:${CONSUMER}`, eventId(8), status],
          ),
        ),
      );
    for (const status of ['done', 'completed']) {
      const error = await insert(status);
      expect(isAppError(error) && error.code, status).toBe('DATABASE_CONSTRAINT_VIOLATION');
    }
  });
});
