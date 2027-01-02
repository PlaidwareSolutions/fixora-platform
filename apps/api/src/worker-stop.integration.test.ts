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

import { testDatabaseUrl } from './test-support/identity-api.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * G-PROD-004-6: the real `fixora-worker` process ends by itself on SIGTERM, with exit code 0,
 * whatever Redis does. `stop()` kills a worker that is still there after 20 seconds, and a killed
 * process has no exit code, so 0 proves both. The time a stop takes is not asserted.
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

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('G-PROD-004-6 the worker process stops without Redis', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let proxy: TestRedisProxy | undefined;
  let worker: WorkerProcess | undefined;

  const must = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('not initialised');
    return value;
  };

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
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
