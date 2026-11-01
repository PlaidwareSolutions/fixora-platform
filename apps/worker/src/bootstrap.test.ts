import { ConfigError } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  DATABASE_MIGRATION_PENDING,
  type Database,
  type createDatabase,
} from '@fixora/platform-database';
import { createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { MIGRATION_GATE, startWorker } from './bootstrap.js';

/**
 * A fake database handle whose migration gate refuses, as the real one does against a ledger
 * behind the build (FIX-DEP-007 D4): the calls are recorded, nothing connects.
 */
function refusingDatabase() {
  const calls: string[] = [];
  const gateOptions: unknown[] = [];
  const database = {
    assertSchemas: () => {
      calls.push('assertSchemas');
      return Promise.resolve();
    },
    awaitMigrations: (options: unknown) => {
      calls.push('awaitMigrations');
      gateOptions.push(options);
      return Promise.reject(
        new AppError(DATABASE_MIGRATION_PENDING, { details: { pending_versions: ['0005'] } }),
      );
    },
    ping: () => {
      calls.push('ping');
      return Promise.resolve();
    },
    transaction: () => {
      calls.push('transaction');
      return Promise.reject(new Error('the fake database runs no transaction'));
    },
    close: () => {
      calls.push('close');
      return Promise.resolve();
    },
  } as unknown as Database;
  return { database, calls, gateOptions, create: (() => database) as typeof createDatabase };
}

describe('startWorker', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
      REDIS_URL: 'redis://localhost:6379/0',
      OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
      // the other four dispatch settings are missing
    };
    const error = await startWorker({ source, signal: controller.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('OUTBOX_DISPATCH_BATCH_SIZE');
    expect(text).not.toContain('fixture-secret');
  });

  test('violation (FIX-DEP-007 D4): a refusing migration gate fails the start before any queue connection or listener, logged with the identity', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const fake = refusingDatabase();
    let ticks = 0;
    let listening = false;
    const error = await startWorker({
      source: {
        APP_ENV: 'staging',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-worker',
        SERVICE_VERSION: 'abc1234',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        REDIS_URL: 'redis://127.0.0.1:1/0',
        OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
        OUTBOX_DISPATCH_BATCH_SIZE: '10',
        OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
        OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
        OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
        OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
        WORKER_HEALTH_PORT: '8090', // never opened: the gate refuses first
        WORKER_HEALTH_CHECK_TIMEOUT_MS: '2000',
      },
      signal: controller.signal,
      sink,
      createDatabase: fake.create,
      onTick: () => {
        ticks += 1;
      },
      onHealthListening: () => {
        listening = true;
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('DATABASE_MIGRATION_PENDING');
    expect(fake.calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
    expect(fake.gateOptions).toEqual([{ ...MIGRATION_GATE, signal: controller.signal }]);
    expect(MIGRATION_GATE).toEqual({ waitMs: 240_000, intervalMs: 5_000 });
    expect(ticks).toBe(0);
    expect(listening).toBe(false);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-worker started: outbox dispatcher running');
    expect(messages).not.toContain('fixora-worker health listener started');
    expect(sink.records.find((r) => r.message === 'fixora-worker failed to start')).toMatchObject({
      level: 'error',
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-worker',
      environment: 'staging',
      service_version: 'abc1234',
    });
    expect(JSON.stringify(sink.records)).not.toContain('fixture-secret');
  });
});
