import { ConfigError } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  DATABASE_MIGRATION_PENDING,
  type Database,
  type createDatabase,
} from '@fixora/platform-database';
import { createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { MIGRATION_GATE, startAiWorker } from './bootstrap.js';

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

describe('startAiWorker', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      // SERVICE_VERSION and REDIS_URL are missing
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
    };
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('SERVICE_VERSION');
    expect(text).toContain('REDIS_URL');
    expect(text).not.toContain('fixture-secret');
    expect(sink.records).toEqual([]); // no logger, database or Redis was created
  });

  test('refuses a malformed secret without echoing it', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['mysql://fixture-user', 'fixture-secret@localhost:3306/fixture_db'].join(':'),
      REDIS_URL: 'redis://localhost:6379/0',
    };
    const error = await startAiWorker({ source, signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('DATABASE_URL');
    expect(text).not.toContain('fixture-secret');
  });

  test('a start-up failure logs no stop line and keeps its own error', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      // nothing listens on port 1, so the schema assertion fails at once with a refused connection
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
      REDIS_URL: 'redis://127.0.0.1:1/0',
    };
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConfigError);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain(
      'fixora-ai-worker started (placeholder: no AI or media processing)',
    );
    expect(messages).not.toContain('fixora-ai-worker stopped');
    expect(JSON.stringify(sink.records)).not.toContain('fixture-secret');
  });

  test('violation (FIX-DEP-007 D4): a refusing migration gate fails the start before Redis is opened, logged with the identity', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const fake = refusingDatabase();
    let stores = 0;
    const error = await startAiWorker({
      source: {
        APP_ENV: 'staging',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-ai-worker',
        SERVICE_VERSION: 'abc1234',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        REDIS_URL: 'redis://127.0.0.1:1/0',
      },
      signal: controller.signal,
      sink,
      createDatabase: fake.create,
      createStore: () => {
        stores += 1;
        throw new Error('the gate must refuse before the store is created');
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('DATABASE_MIGRATION_PENDING');
    expect(stores).toBe(0);
    expect(fake.calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
    expect(fake.gateOptions).toEqual([{ ...MIGRATION_GATE, signal: controller.signal }]);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain(
      'fixora-ai-worker started (placeholder: no AI or media processing)',
    );
    expect(messages).not.toContain('fixora-ai-worker stopped');
    expect(
      sink.records.find((r) => r.message === 'fixora-ai-worker failed to start'),
    ).toMatchObject({
      level: 'error',
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-ai-worker',
      environment: 'staging',
      service_version: 'abc1234',
    });
  });
});
