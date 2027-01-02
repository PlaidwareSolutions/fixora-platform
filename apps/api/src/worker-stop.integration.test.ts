import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { type TestRedisProxy, createTestRedisProxy } from '@fixora/platform-queues/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  register,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * G-PROD-004-6: the real `fixora-worker` process ends by itself on SIGTERM, with exit code 0,
 * whatever Redis does. `stop()` kills a worker that is still there after 20 seconds, and a killed
 * process has no exit code, so 0 proves both. The time a stop takes is not asserted; the measured
 * times are in the G-PROD-004-6 entry of `docs/execution/wave-11/founder-decisions-needed.md`.
 *
 * The second part stops the worker while a job is in progress: the job is finished first, and one
 * whose statement cannot finish is given up at its time limit and delivered again after the next start.
 *
 * Needs `pnpm build` first (the worker), `DATABASE_URL` and `REDIS_URL`; fails closed without them.
 */
function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must be set; the worker stop suite fails closed without it');
  }
  return raw;
}

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('not initialised');
  return value;
};

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('G-PROD-004-6 the worker process stops without Redis', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let proxy: TestRedisProxy | undefined;
  let worker: WorkerProcess | undefined;

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  }, 120_000);

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  beforeEach(async () => {
    proxy = await createTestRedisProxy(redisUrl());
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: proxy.url });
  });

  afterEach(async () => {
    try {
      await worker?.stop();
    } finally {
      await proxy?.close();
    }
  });

  test.each(['down', 'silent'] as const)(
    'Redis was %s from the start',
    async (state) => {
      await must(proxy).become(state);
      await must(worker).start();
      await pause(1_000);
      expect(await must(worker).stop()).toBe(0);
    },
    60_000,
  );

  test.each(['down', 'silent'] as const)(
    'Redis went %s while the worker ran',
    async (state) => {
      await must(worker).start();
      await pause(1_000);
      await must(proxy).become(state);
      await pause(1_000);
      expect(await must(worker).stop()).toBe(0);
    },
    60_000,
  );

  test('Redis comes back during the stop', async () => {
    await must(proxy).become('down');
    await must(worker).start();
    await pause(1_000);
    const stopped = must(worker).stop();
    await pause(700);
    await must(proxy).become('up');
    expect(await stopped).toBe(0);
  }, 60_000);

  test('Redis is there', async () => {
    await must(worker).start();
    await pause(1_000);
    expect(await must(worker).stop()).toBe(0);
  }, 60_000);
});

describe('G-PROD-004-6 the worker process stops with a job in progress', () => {
  const OPERATION = 'event-consumer:engagement.user-registered';
  const WAITING_SQL = `SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND query LIKE 'INSERT INTO platform.idempotency_records%'`;
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  let held: { eventId: string; release: () => Promise<void> } | undefined;

  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const count = async (sql: string, values: readonly string[] = []): Promise<number> => {
    const [row] = await a().admin.rows<{ n: number }>(sql, [...values]);
    return row?.n ?? 0;
  };
  const applied = (eventId: string): Promise<number> =>
    count(
      'SELECT count(*)::int AS n FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [OPERATION, eventId],
    );
  const until = async (what: string, check: () => Promise<boolean>): Promise<void> => {
    const deadline = Date.now() + 15_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await pause(50);
    }
  };

  beforeAll(async () => {
    api = await startIdentityApi();
  }, 120_000);
  afterEach(async () => {
    try {
      await held?.release();
    } finally {
      held = undefined;
      await worker?.stop();
    }
  });
  afterAll(async () => {
    await api?.close();
  });

  /** A new account's event whose consumer waits in the database until `release`. */
  async function jobInProgress(limitMs: number): Promise<{ worker: WorkerProcess }> {
    const { userId } = await register(a());
    const [event] = await a().admin.rows<{ id: string }>(
      "SELECT id FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type LIKE '%.user_registered'",
      [userId],
    );
    if (event === undefined) throw new Error('no user_registered event');
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const undone = new Error('undone');
    let taken = (): void => undefined;
    const isTaken = new Promise<void>((resolve) => {
      taken = resolve;
    });
    const holder = a()
      .database.transaction(async (tx) => {
        await tx.query(
          "INSERT INTO platform.idempotency_records (operation, idempotency_key, status) VALUES ($1, $2, 'completed')",
          [OPERATION, event.id],
        );
        taken();
        await gate;
        throw undone;
      })
      .catch((error: unknown) => {
        if (error !== undone) throw error;
      });
    await Promise.race([isTaken, holder]);
    held = {
      eventId: event.id,
      release: () => {
        open();
        return holder;
      },
    };
    const started = createWorkerProcess({
      databaseUrl: testDatabaseUrl(),
      redisUrl: redisUrl(),
      env: { EVENT_CONSUMER_JOB_TIMEOUT_MS: String(limitMs) },
    });
    worker = started;
    await started.start();
    await until('the consumer to wait', async () => (await count(WAITING_SQL)) > 0);
    return { worker: started };
  }

  test('the job is finished before the worker ends', async () => {
    const running = (await jobInProgress(15_000)).worker;
    const { eventId, release } = must(held);
    const stopped = running.stop();
    await pause(2_000);
    expect(running.running).toBe(true);
    await release();
    expect(await stopped).toBe(0);
    expect(await applied(eventId)).toBe(1);
  }, 60_000);

  test('a job whose statement cannot finish is given up and applied after the next start', async () => {
    const running = (await jobInProgress(3_000)).worker;
    const { eventId, release } = must(held);
    expect(await running.stop()).toBe(0);
    await release();
    expect(await applied(eventId)).toBe(0);
    await running.start();
    await until('the event to be applied', async () => (await applied(eventId)) === 1);
    expect(await running.stop()).toBe(0);
  }, 60_000);
});
