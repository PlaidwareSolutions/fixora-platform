import type {
  Database,
  QueryParam,
  QueryResult,
  QueryRow,
  Transaction,
} from '@fixora/platform-database';
import { AppError, defineError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { CLAIM_DUE_EVENTS_SQL } from './dispatch-sql.js';
import { backoffDelayMs, createOutboxDispatcher, failureCode } from './dispatcher.js';
import { createMemoryEventPublisher } from './testing.js';

const ids = (n: number) => `0f6a9a3e-6c2b-4f0e-9b1a-0000000003${String(n).padStart(2, '0')}`;
const CORRELATION = '7c1d3e5f-2a4b-4c6d-8e0f-00000000e300';

function storedRow(n: number, attempts = 0) {
  return {
    id: ids(n),
    event_type: 'fixora.customer_identity.consent_granted',
    event_version: 1,
    aggregate_type: 'User',
    aggregate_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e010',
    payload_json: {
      user_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e010',
      consent_type: 'marketing_email',
    },
    metadata_json: {
      producer: 'customer-identity',
      schema: 'fixora.customer_identity.consent_granted.v1',
    },
    occurred_at: new Date('2026-10-31T09:15:00.000Z'),
    recorded_at: new Date(`2026-10-31T09:15:0${String(n)}.000Z`),
    correlation_id: CORRELATION,
    causation_id: null,
    market_id: null,
    actor_type: 'user',
    actor_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000e020',
    attempt_count: attempts,
    last_error: null,
    next_attempt_at: null,
  };
}

/** A fake Database: the claim answers with the given rows, every other statement is recorded with rowCount 1. */
function fakeDatabase(claimRows: QueryRow[]) {
  const statements: { sql: string; params: readonly QueryParam[] | undefined }[] = [];
  let transactions = 0;
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      statements.push({ sql, params });
      const rows = sql === CLAIM_DUE_EVENTS_SQL ? claimRows : [];
      return Promise.resolve({
        rows,
        rowCount: sql === CLAIM_DUE_EVENTS_SQL ? rows.length : 1,
      } as unknown as QueryResult<Row>);
    },
  };
  const database = {
    transaction: <T>(fn: (t: Transaction) => Promise<T>) => {
      transactions += 1;
      return fn(tx);
    },
  } as unknown as Database;
  return { database, statements, transactions: () => transactions };
}

const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});
const settings = {
  batchSize: 10,
  maxAttempts: 3,
  backoffBaseMs: 1_000,
  backoffMaxMs: 8_000,
  publishTimeoutMs: 1_000,
};
const PUBLISH_FAILED = defineError({
  code: 'QUEUE_PUBLISH_FAILED',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'fixture',
  owner: 'FIX-EVT-003',
});
let clock = new Date('2026-10-31T12:00:00.000Z').getTime();
const now = () => new Date(clock);

describe('backoffDelayMs and failureCode', () => {
  test('double per attempt up to the maximum; a code is an AppError code or UNKNOWN', () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffDelayMs(n, 1_000, 8_000))).toEqual([
      1_000, 2_000, 4_000, 8_000, 8_000,
    ]);
    expect(() => backoffDelayMs(0, 1_000, 8_000)).toThrow(TypeError);
    expect(failureCode(new AppError(PUBLISH_FAILED))).toBe('QUEUE_PUBLISH_FAILED');
    expect(failureCode(new Error('connection lost: host 10.0.0.1'))).toBe('UNKNOWN');
    expect(failureCode(undefined)).toBe('UNKNOWN');
  });
});

describe('createOutboxDispatcher', () => {
  test('refuses a misconfiguration before anything runs', () => {
    const { database } = fakeDatabase([]);
    const publisher = createMemoryEventPublisher();
    expect(() =>
      createOutboxDispatcher({ database: {} as never, publisher, logger, settings }),
    ).toThrow(TypeError);
    expect(() =>
      createOutboxDispatcher({ database, publisher: {} as never, logger, settings }),
    ).toThrow(TypeError);
    expect(() =>
      createOutboxDispatcher({ database, publisher, logger: {} as never, settings }),
    ).toThrow(TypeError);
    for (const bad of [
      { ...settings, batchSize: 0 },
      { ...settings, batchSize: 1001 },
      { ...settings, maxAttempts: 0 },
      { ...settings, backoffBaseMs: 0 },
      { ...settings, backoffMaxMs: 500 },
      { ...settings, publishTimeoutMs: 0 },
    ]) {
      expect(
        () => createOutboxDispatcher({ database, publisher, logger, settings: bad }),
        JSON.stringify(bad),
      ).toThrow(TypeError);
    }
  });

  test('a tick claims, publishes each envelope in its correlation, marks it published and reports counts', async () => {
    const { database, statements, transactions } = fakeDatabase([storedRow(1), storedRow(2)]);
    const publisher = createMemoryEventPublisher();
    const ticks: unknown[] = [];
    const dispatcher = createOutboxDispatcher({
      database,
      publisher,
      logger,
      settings,
      now,
      onTick: (r) => ticks.push(r),
    });
    const result = await dispatcher.tick();
    // recorded at 09:15:01 and 09:15:02, published at 12:00:00: the dispatch latency (FIX-OBS-003 D3)
    expect(result).toEqual({
      claimed: 2,
      published: 2,
      failed: 0,
      parked: 0,
      latenciesMs: [9_899_000, 9_898_000],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(transactions()).toBe(1);
    expect(publisher.published.map((e) => e.event_id)).toEqual([ids(1), ids(2)]);
    expect(statements.map((s) => s.sql.split(' ').slice(0, 2).join(' '))).toEqual([
      'SELECT id,',
      'UPDATE platform.outbox_events',
      'UPDATE platform.outbox_events',
    ]);
    expect(statements[1]?.params).toEqual([ids(1), now().toISOString()]);
    expect(ticks).toEqual([result]);
    const tickLog = sink.records.find((r) => r.message === 'outbox dispatch tick');
    expect(tickLog).toMatchObject({ claimed: 2, published: 2 });
  });

  test('a publish failure records one more attempt, the stable code and the back-off due time; the row stays unpublished', async () => {
    const { database, statements } = fakeDatabase([storedRow(3, 1)]);
    const publisher = createMemoryEventPublisher();
    publisher.failNext(new AppError(PUBLISH_FAILED));
    const dispatcher = createOutboxDispatcher({ database, publisher, logger, settings, now });
    const result = await dispatcher.tick();
    expect(result).toEqual({ claimed: 1, published: 0, failed: 1, parked: 0, latenciesMs: [] });
    const failure = statements[1];
    expect(failure?.sql).toContain('attempt_count = attempt_count + 1');
    expect(failure?.params).toEqual([
      ids(3),
      'QUEUE_PUBLISH_FAILED',
      new Date(clock + 2_000).toISOString(),
    ]); // attempt 2: base * 2
    expect(publisher.published).toEqual([]);
    const warning = sink.records.find(
      (r) => r.message === 'outbox dispatch failed; retrying later',
    );
    expect(warning).toMatchObject({
      event_id: ids(3),
      attempt_count: 2,
      correlation_id: CORRELATION,
    });
    expect(JSON.stringify(warning)).not.toContain('marketing_email');
  });

  test('at the maximum attempts the row is parked and a job failure is recorded with the correlation; a non-AppError is UNKNOWN', async () => {
    const { database, statements } = fakeDatabase([storedRow(4, 2)]);
    const publisher = createMemoryEventPublisher();
    publisher.failNext(new Error('socket hang up at 10.0.0.1'));
    const dispatcher = createOutboxDispatcher({ database, publisher, logger, settings, now });
    expect(await dispatcher.tick()).toEqual({
      claimed: 1,
      published: 0,
      failed: 0,
      parked: 1,
      latenciesMs: [],
    });
    expect(statements[1]?.sql).toContain('parked_at = $3');
    expect(statements[1]?.params).toEqual([ids(4), 'UNKNOWN', now().toISOString()]);
    expect(statements[2]?.sql).toContain('INSERT INTO platform.job_failures');
    expect(statements[2]?.params).toEqual([
      'outbox-dispatch',
      ids(4),
      'User',
      '4d2c1b1a-0c9e-4a7f-8e2b-00000000e010',
      'UNKNOWN',
      3,
      now().toISOString(),
      CORRELATION,
      null, // no protected code
    ]);
    expect(JSON.stringify(statements)).not.toContain('10.0.0.1');
    expect(
      sink.records.some((r) => r.message === 'outbox dispatch parked after the maximum attempts'),
    ).toBe(true);
  });

  test('a publish that never answers is a recorded OUTBOX_PUBLISH_TIMEOUT failure, so the tick and the row locks end', async () => {
    const { database, statements } = fakeDatabase([storedRow(9)]);
    const hanging = { publish: () => new Promise<void>(() => undefined) };
    const dispatcher = createOutboxDispatcher({
      database,
      publisher: hanging,
      logger,
      settings: { ...settings, publishTimeoutMs: 20 },
      now,
    });
    expect(await dispatcher.tick()).toEqual({
      claimed: 1,
      published: 0,
      failed: 1,
      parked: 0,
      latenciesMs: [],
    });
    expect(statements[1]?.params?.[1]).toBe('OUTBOX_PUBLISH_TIMEOUT');
  });

  test('a tick claims nothing while the publisher reports its connection unavailable, so an outage burns no attempt', async () => {
    const { database, statements, transactions } = fakeDatabase([storedRow(10)]);
    const publisher = Object.assign(createMemoryEventPublisher(), { isAvailable: () => false });
    const dispatcher = createOutboxDispatcher({ database, publisher, logger, settings, now });
    expect(await dispatcher.tick()).toEqual({
      claimed: 0,
      published: 0,
      failed: 0,
      parked: 0,
      latenciesMs: [],
    });
    expect(transactions()).toBe(0);
    expect(statements).toEqual([]);
    expect(sink.records.at(-1)?.message).toBe(
      'outbox dispatch tick skipped: the queue connection is not available',
    );
  });

  test('run ticks until the signal aborts, continues after a failed tick, and refuses a bad interval', async () => {
    let attempt = 0;
    const database = {
      transaction: () => {
        attempt += 1;
        return attempt === 1
          ? Promise.reject(new Error('fixture: database down'))
          : Promise.resolve(undefined);
      },
    } as unknown as Database;
    const dispatcher = createOutboxDispatcher({
      database,
      publisher: createMemoryEventPublisher(),
      logger,
      settings,
      now,
    });
    const controller = new AbortController();
    const running = dispatcher.run(controller.signal, 5);
    // Wait for the second tick rather than a fixed time: a slow runner can fit only one tick in 40 ms
    const deadline = Date.now() + 5_000;
    while (attempt < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    controller.abort();
    await running;
    expect(attempt).toBeGreaterThanOrEqual(2);
    expect(
      sink.records.some((r) => r.message === 'outbox dispatch tick failed; the loop continues'),
    ).toBe(true);
    await expect(dispatcher.run(controller.signal, 0)).rejects.toThrow(TypeError);
    clock += 1; // the clock is only read; keep lint content with the mutable binding
  });
});
