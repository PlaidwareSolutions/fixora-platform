import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startWorker } from './bootstrap.js';

/**
 * The worker smoke test (FIX-EVT-003, decision D7): the real bootstrap against the PostgreSQL named by
 * `DATABASE_URL` (the dedicated test database, under the shared marker guard, with migrations 0003 and
 * 0005 applied) and the Redis named by `REDIS_URL`; the dispatcher ticks over an empty outbox, the
 * abort signal stops it, and everything closes. Fails closed without either variable.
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
      migrations: [
        migrationSql('0003_outbox-events.sql'),
        migrationSql('0005_outbox-dispatch.sql'),
      ],
      tables: ['platform.job_failures', 'platform.outbox_events'],
      functions: ['platform.outbox_events_event_immutable()'],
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
      source: {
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
      },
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
    expect(messages).toContain('fixora-worker started: outbox dispatcher running');
    expect(messages.at(-1)).toBe('fixora-worker stopped');
    expect(JSON.stringify(sink.records)).not.toContain(required('REDIS_URL'));
  });
});
