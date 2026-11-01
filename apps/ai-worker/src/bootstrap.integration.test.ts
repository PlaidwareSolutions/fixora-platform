import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import { type DatabaseTestAdmin, createDatabaseTestAdmin } from '@fixora/platform-database/testing';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startAiWorker } from './bootstrap.js';

/**
 * The AI-worker smoke test (FIX-DEP-001, decision D10): the placeholder bootstrap against the
 * PostgreSQL named by `DATABASE_URL` (the dedicated test database, under the shared marker guard, with
 * the fourteen-schema baseline provisioned; the placeholder needs no table, so no migration is
 * applied) and the Redis named by `REDIS_URL`; it logs its start line, the abort signal stops it, and
 * everything closes. Fails closed without either variable.
 */
function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the fixora-ai-worker smoke test fails closed without it`);
  }
  if (name === 'DATABASE_URL') {
    const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
    if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  }
  return raw;
}

const STARTED = 'fixora-ai-worker started (placeholder: no AI or media processing)';

describe('fixora-ai-worker bootstrap against real services', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    const logger = createLogger({
      identity: {
        service_name: 'fixora-ai-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink: createMemorySink(),
    });
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    admin = createDatabaseTestAdmin(database);
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('asserts the baseline, pings Redis, logs the start line, stops on the signal and closes everything', async () => {
    const controller = new AbortController();
    const memory = createMemorySink();
    // stops the placeholder as soon as it reports that it started
    const sink: LogSink = {
      write(record) {
        memory.write(record);
        if (record.message === STARTED) controller.abort();
      },
    };
    await startAiWorker({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-ai-worker',
        SERVICE_VERSION: 'test',
        DATABASE_URL: required('DATABASE_URL'),
        REDIS_URL: required('REDIS_URL'),
      },
      signal: controller.signal,
      sink,
    });
    const messages = memory.records.map((r) => r.message);
    expect(messages.filter((m) => m === STARTED)).toHaveLength(1);
    expect(messages).toContain('database closed');
    expect(messages.at(-1)).toBe('fixora-ai-worker stopped');
    expect(messages).not.toContain('redis connection error');
    const started = memory.records.find((r) => r.message === STARTED);
    expect(started).toMatchObject({
      service_name: 'fixora-ai-worker',
      environment: 'development',
    });
    const logged = JSON.stringify(memory.records);
    expect(logged).not.toContain(required('DATABASE_URL'));
    expect(logged).not.toContain(required('REDIS_URL'));
  });
});
