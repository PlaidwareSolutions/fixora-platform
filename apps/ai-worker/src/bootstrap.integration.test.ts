import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import { type DatabaseTestAdmin, createDatabaseTestAdmin } from '@fixora/platform-database/testing';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createRedisStore } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startAiWorker } from './bootstrap.js';

/**
 * The AI-worker smoke test (FIX-DEP-001, decision D10): the placeholder bootstrap against the
 * PostgreSQL named by `DATABASE_URL` (the dedicated test database, under the shared marker guard, with
 * the bundled migration set applied through the package runner since FIX-DEP-007 D4, so the
 * migration gate passes; the placeholder itself needs no table) and the Redis named by `REDIS_URL`; it logs its start line, the abort signal stops it, and
 * everything closes (the Redis store is wrapped so its close is observed). A start-up failure keeps
 * its own error when a close fails too, and logs no stop line. Fails closed without either variable.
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

function source(): Record<string, string> {
  return {
    APP_ENV: 'development',
    NODE_ENV: 'test',
    SERVICE_NAME: 'fixora-ai-worker',
    SERVICE_VERSION: 'test',
    DATABASE_URL: required('DATABASE_URL'),
    REDIS_URL: required('REDIS_URL'),
  };
}

/** The tables and functions the bundled migration set creates (FIX-DEP-007 D4), for `tearDown`. */
const BUNDLED_TABLES = [
  'platform.job_failures',
  'platform.idempotency_records',
  'platform.outbox_events',
  'platform.audit_events',
];
const BUNDLED_FUNCTIONS = [
  'platform.outbox_events_event_immutable()',
  'platform.audit_events_append_only()',
];

/** Hides the migration ledger for `body`, so the gate sees no ledger at all, and restores it. */
async function withoutLedger(admin: DatabaseTestAdmin, body: () => Promise<void>): Promise<void> {
  await admin.rows('ALTER TABLE platform.schema_versions RENAME TO schema_versions_gate_probe');
  try {
    await body();
  } finally {
    await admin.rows('ALTER TABLE platform.schema_versions_gate_probe RENAME TO schema_versions');
  }
}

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
    admin = createDatabaseTestAdmin(database, {
      // FIX-DEP-007 D4: the bundled set through the package runner, so the migration gate passes
      applyBundledMigrations: true,
      tables: BUNDLED_TABLES,
      functions: BUNDLED_FUNCTIONS,
    });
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
    const order: string[] = [];
    // stops the placeholder as soon as it reports that it started
    const sink: LogSink = {
      write(record) {
        memory.write(record);
        order.push(record.message);
        if (record.message === STARTED) controller.abort();
      },
    };
    let onStarted = 0;
    await startAiWorker({
      source: source(),
      signal: controller.signal,
      sink,
      onStarted: () => {
        onStarted += 1;
      },
      // the real store, its close observed
      createStore: (options) => {
        const store = createRedisStore(options);
        return {
          ...store,
          async close() {
            await store.close();
            order.push('redis store closed');
          },
        };
      },
    });
    expect(onStarted).toBe(1);
    expect(order.filter((m) => m === 'redis store closed')).toHaveLength(1);
    expect(order.indexOf('redis store closed')).toBeLessThan(order.indexOf('database closed'));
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

  test('a start-up failure keeps its own error when the close fails too, and logs no stop line', async () => {
    const controller = new AbortController();
    const memory = createMemorySink();
    const pingFailure = new Error('ping failed (test)');
    const error = await startAiWorker({
      source: source(),
      signal: controller.signal,
      sink: memory,
      createStore: (options) => {
        const store = createRedisStore(options);
        return {
          ...store,
          ping: () => Promise.reject(pingFailure),
          async close() {
            await store.close();
            throw new Error('close failed (test)');
          },
        };
      },
    }).catch((e: unknown) => e);
    expect(error).toBe(pingFailure);
    const messages = memory.records.map((r) => r.message);
    expect(messages).toContain('fixora-ai-worker redis close failed');
    expect(messages).toContain('database closed');
    expect(messages).not.toContain(STARTED);
    expect(messages).not.toContain('fixora-ai-worker stopped');
  });

  test('violation (FIX-DEP-007 D4): with no ledger the gate holds the start, and the stop signal ends it with DATABASE_MIGRATION_PENDING', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    const controller = new AbortController();
    const memory = createMemorySink();
    const sink: LogSink = {
      write(record) {
        memory.write(record);
        if (record.message === 'database migrations pending; waiting for the release step') {
          controller.abort();
        }
      },
    };
    let stores = 0;
    await withoutLedger(admin, async () => {
      const error = await startAiWorker({
        source: source(),
        signal: controller.signal,
        sink,
        createStore: (options) => {
          stores += 1;
          return createRedisStore(options);
        },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'DATABASE_MIGRATION_PENDING' });
    });
    expect(stores).toBe(0);
    const messages = memory.records.map((r) => r.message);
    expect(messages).not.toContain(STARTED);
    expect(messages).not.toContain('fixora-ai-worker stopped');
    expect(messages).toContain('fixora-ai-worker failed to start');
  });
});
