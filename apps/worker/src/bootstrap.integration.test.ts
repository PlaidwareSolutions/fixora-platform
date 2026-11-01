import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import { type DatabaseTestAdmin, createDatabaseTestAdmin } from '@fixora/platform-database/testing';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startWorker } from './bootstrap.js';

/**
 * The worker smoke test (FIX-EVT-003, decision D7): the real bootstrap against the PostgreSQL named by
 * `DATABASE_URL` (the dedicated test database, under the shared marker guard, with the bundled
 * migration set applied through the package runner since FIX-DEP-007 D4, so the ledger is current) and
 * the Redis named by `REDIS_URL`; the dispatcher ticks over an empty outbox, the abort signal stops it,
 * and everything closes. Without the ledger the migration gate holds the start until the stop signal,
 * which ends it with DATABASE_MIGRATION_PENDING. Fails closed without either variable.
 */
function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the fixora-worker smoke test fails closed without it`);
  }
  if (name === 'DATABASE_URL') {
    const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
    if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  }
  return raw;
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

const SOURCE = (): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
  DATABASE_URL: required('DATABASE_URL'),
  REDIS_URL: required('REDIS_URL'),
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '100',
  OUTBOX_DISPATCH_BATCH_SIZE: '10',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
});

describe('fixora-worker bootstrap against real services', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    const logger = createLogger({
      identity: {
        service_name: 'fixora-worker',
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

  test('starts, ticks over the empty outbox, stops on the signal and closes everything', async () => {
    const controller = new AbortController();
    const ticks: unknown[] = [];
    const exporter = createMemoryExporter();
    const run = startWorker({
      source: SOURCE(),
      signal: controller.signal,
      sink,
      telemetryExporter: exporter,
      onTick: (result) => {
        ticks.push(result);
        if (ticks.length >= 2) controller.abort();
      },
    });
    await run;
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks[0]).toEqual({ claimed: 0, published: 0, failed: 0, parked: 0, latenciesMs: [] });
    const messages = sink.records.map((r) => r.message);
    // FIX-OBS-003: the sampler read the real outbox and the real queues and drained before close
    expect(messages).not.toContain('workflow health sample failed');
    const gauges = new Set(
      exporter.records.flatMap((r) =>
        r.kind === 'metric' && r.instrument === 'gauge' ? [r.name] : [],
      ),
    );
    expect([...gauges].sort()).toEqual([
      'jobs.failures.open',
      'outbox.backlog.oldest_age',
      'outbox.backlog.parked',
      'outbox.backlog.pending',
      'queue.jobs',
    ]);
    expect(messages).toContain('database migrations current');
    expect(messages).toContain('fixora-worker started: outbox dispatcher running');
    expect(messages.at(-1)).toBe('fixora-worker stopped');
    expect(JSON.stringify(sink.records)).not.toContain(required('REDIS_URL'));
  });

  test('violation (FIX-DEP-007 D4): with no ledger the gate holds the start, and the stop signal ends it with DATABASE_MIGRATION_PENDING', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    const controller = new AbortController();
    const memory = createMemorySink();
    // stops the worker as soon as the gate reports that it waits
    const sink: LogSink = {
      write(record) {
        memory.write(record);
        if (record.message === 'database migrations pending; waiting for the release step') {
          controller.abort();
        }
      },
    };
    let ticks = 0;
    await withoutLedger(admin, async () => {
      const error = await startWorker({
        source: SOURCE(),
        signal: controller.signal,
        sink,
        onTick: () => {
          ticks += 1;
        },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'DATABASE_MIGRATION_PENDING' });
    });
    expect(ticks).toBe(0);
    const messages = memory.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-worker started: outbox dispatcher running');
    expect(memory.records.find((r) => r.message === 'fixora-worker failed to start')).toMatchObject(
      {
        error_code: 'DATABASE_MIGRATION_PENDING',
        service_name: 'fixora-worker',
      },
    );
  });
});
