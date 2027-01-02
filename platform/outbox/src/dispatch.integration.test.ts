import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { AppError, defineError } from '@fixora/platform-errors';
import { loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { claimDueEvents, parkEvent, readDispatchFailures, retryParked } from './dispatch.js';
import { createOutboxDispatcher } from './dispatcher.js';
import { readOpenJobFailures, recordJobFailure } from './failures.js';
import { readOutboxHealth } from './backlog.js';
import { type Outbox, type OutboxEventInput, createOutbox } from './outbox.js';
import { restartParkedEvent } from './restart.js';
import { createMemoryEventPublisher } from './testing.js';

/**
 * Real PostgreSQL proof of the dispatcher (FIX-EVT-003, AC-01) against the dedicated test database
 * named by `DATABASE_URL`, under the marker guard shared with the other database suites, with
 * migrations 0003 and 0005 applied, and 0004 and 0011 since FIX-DATA-007 (D13: resolving a failure
 * writes `resolved_at`, and 0011 also indexes `platform.idempotency_records`). The publisher is the in-memory one: the real BullMQ publisher is
 * proven in `@fixora/platform-queues` and end to end by the worker smoke test. Fails closed without
 * `DATABASE_URL`; removes everything it creates.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-EVT-003 dispatch suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const correlation = (n: number) => `7c1d3e5f-2a4b-4c6d-8e0f-00000000030${String(n)}`;
const PUBLISH_FAILED = defineError({
  code: 'QUEUE_PUBLISH_FAILED',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'fixture',
  owner: 'FIX-EVT-003',
});
const settings = {
  batchSize: 10,
  maxAttempts: 2,
  backoffBaseMs: 60_000,
  backoffMaxMs: 120_000,
  publishTimeoutMs: 5_000,
};

describe('FIX-EVT-003 outbox dispatch against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink,
    level: 'debug',
  });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let outbox: Outbox | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const box = (): Outbox => {
    if (outbox === undefined) throw new Error('outbox not initialised');
    return outbox;
  };
  let clock = new Date('2026-10-31T12:00:00.000Z').getTime();
  const now = () => new Date(clock);
  const consent = (n: number): OutboxEventInput => ({
    event_type: 'fixora.customer_identity.consent_granted',
    event_version: 1,
    producer: 'customer-identity',
    aggregate_type: 'User',
    aggregate_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000d010',
    occurred_at: new Date('2026-10-31T09:15:00Z'),
    actor_type: 'user',
    actor_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000d020',
    market_id: null,
    causation_id: null,
    payload: {
      user_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000d010',
      household_id: null,
      consent_type: 'marketing',
      scope: 'homeowner_account',
      status: 'granted',
      effective_at: `2026-10-31T09:15:0${String(n)}Z`,
    },
  });
  const append = (n: number) =>
    runWithContext({ correlation_id: correlation(n) }, () =>
      db().transaction((tx) => box().append(tx, consent(n))),
    );
  const rowOf = async (eventId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<Record<string, unknown>>(
          'SELECT published_at, attempt_count, last_error, next_attempt_at, parked_at FROM platform.outbox_events WHERE id = $1',
          [eventId],
        ),
      )
    ).rows[0];

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [
        migrationSql('0003_outbox-events.sql'),
        migrationSql('0004_idempotency-records.sql'),
        migrationSql('0005_outbox-dispatch.sql'),
        migrationSql('0011_platform-retention.sql'),
      ],
      tables: [
        'platform.scheduled_jobs',
        'platform.job_failures',
        'platform.idempotency_records',
        'platform.outbox_events',
      ],
      functions: ['platform.outbox_events_event_immutable()'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('a tick publishes the due rows oldest first, marks them published, and a second tick finds nothing', async () => {
    const first = await append(1);
    const second = await append(2);
    const publisher = createMemoryEventPublisher();
    const dispatcher = createOutboxDispatcher({ database: db(), publisher, logger, settings, now });
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 2,
      published: 2,
      failed: 0,
      parked: 0,
    });
    expect(publisher.published.map((e) => e.event_id)).toEqual([first.event_id, second.event_id]);
    expect(publisher.published[0]).toEqual(first); // the stored envelope equals the appended one
    expect((await rowOf(first.event_id))?.published_at).toBeInstanceOf(Date);
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 0,
      published: 0,
      failed: 0,
      parked: 0,
    });
  });

  test('AC-01: a failed dispatch stays visible with its attempt, code and due time, is skipped until due, then retried', async () => {
    const event = await append(3);
    const publisher = createMemoryEventPublisher();
    publisher.failNext(new AppError(PUBLISH_FAILED));
    const dispatcher = createOutboxDispatcher({ database: db(), publisher, logger, settings, now });
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 1,
      published: 0,
      failed: 1,
      parked: 0,
    });
    const row = await rowOf(event.event_id);
    expect(row).toMatchObject({
      published_at: null,
      attempt_count: 1,
      last_error: 'QUEUE_PUBLISH_FAILED',
      parked_at: null,
    });
    expect((row?.next_attempt_at as Date).toISOString()).toBe(
      new Date(clock + 60_000).toISOString(),
    );
    const visible = await db().transaction((tx) => readDispatchFailures(tx, { limit: 10 }));
    expect(visible.map((f) => f.eventId)).toEqual([event.event_id]);
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 0,
      published: 0,
      failed: 0,
      parked: 0,
    }); // not due yet
    clock += 60_000;
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 1,
      published: 1,
      failed: 0,
      parked: 0,
    });
    expect(publisher.published.map((e) => e.event_id)).toEqual([event.event_id]);
  });

  test('AC-01: at the maximum attempts the row is parked with an open job failure, ignored by ticks, and an operator retry makes it due again', async () => {
    const health = () => db().transaction((tx) => readOutboxHealth(tx));
    const before = await health();
    const event = await append(4);
    const publisher = createMemoryEventPublisher();
    publisher.failNext(new AppError(PUBLISH_FAILED), new Error('fixture: unexpected'));
    const dispatcher = createOutboxDispatcher({ database: db(), publisher, logger, settings, now });
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 1,
      published: 0,
      failed: 1,
      parked: 0,
    });
    // waiting for its retry, the row is pending: counted, and the oldest if nothing older waits
    const retrying = await health();
    expect(retrying).toMatchObject({
      pending: before.pending + 1,
      parked: before.parked,
      openFailures: before.openFailures,
    });
    expect(retrying.oldestPendingRecordedAt?.toISOString()).toBe(
      before.oldestPendingRecordedAt?.toISOString() ?? event.recorded_at,
    );
    clock += 60_000;
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 1,
      published: 0,
      failed: 0,
      parked: 1,
    });
    const parked = await rowOf(event.event_id);
    expect(parked).toMatchObject({
      published_at: null,
      attempt_count: 2,
      last_error: 'UNKNOWN',
      next_attempt_at: null,
    });
    expect(parked?.parked_at).toBeInstanceOf(Date);
    const failures = await db().transaction((tx) => readOpenJobFailures(tx, { limit: 10 }));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      job_type: 'outbox-dispatch',
      job_id: event.event_id,
      entity_type: 'User',
      last_error_code: 'UNKNOWN',
      attempt_count: 2,
      status: 'open',
      correlation_id: correlation(4),
    });
    // FIX-OBS-003 AC-03, the deliberate failure: the parked row raises the parked and open-failure
    // counts and leaves the pending count and the age of the live backlog where they were
    expect(await health()).toEqual({
      ...before,
      parked: before.parked + 1,
      openFailures: before.openFailures + 1,
    });
    clock += 600_000;
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 0,
      published: 0,
      failed: 0,
      parked: 0,
    }); // parked rows are never claimed
    expect(await db().transaction((tx) => retryParked(tx, event.event_id))).toBe(true);
    expect(await db().transaction((tx) => readOpenJobFailures(tx, { limit: 10 }))).toEqual([]);
    const retried = await health();
    expect(retried).toMatchObject({
      pending: before.pending + 1,
      parked: before.parked,
      openFailures: before.openFailures,
    });
    expect(retried.oldestPendingRecordedAt?.toISOString()).toBe(
      before.oldestPendingRecordedAt?.toISOString() ?? event.recorded_at,
    );
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 1,
      published: 1,
      failed: 0,
      parked: 0,
    });
    expect((await rowOf(event.event_id))?.attempt_count).toBe(0); // the retry granted a fresh set of attempts
    const history = await db().transaction((tx) =>
      tx.query<{ status: string; attempt_count: number; resolved: boolean }>(
        'SELECT status, attempt_count, resolved_at IS NOT NULL AS resolved FROM platform.job_failures WHERE job_id = $1',
        [event.event_id],
      ),
    );
    // the resolved record keeps the history and, since FIX-DATA-007 (AC-08), its resolution time
    expect(history.rows[0]).toEqual({ status: 'resolved', attempt_count: 2, resolved: true });
    expect(await db().transaction((tx) => retryParked(tx, event.event_id))).toBe(false);
  });

  test('G-PROD-006-2: a restarted event that grew too old before the queue took it is parked again, not published; an old one that was never parked still goes', async () => {
    const DAY = 86_400_000;
    const publisher = createMemoryEventPublisher();
    const dispatcher = createOutboxDispatcher({
      database: db(),
      publisher,
      logger,
      settings,
      now,
      markerWindow: { years: 0, days: 30 },
    });
    const never = await append(8); // recorded first, so past the limit too
    const restarted = await append(9);
    clock = Date.parse(restarted.recorded_at) + 1_000;
    await db().transaction((tx) =>
      parkEvent(tx, restarted.event_id, { code: 'UNKNOWN', parkedAt: now() }).then(() =>
        recordJobFailure(tx, {
          jobType: 'outbox-dispatch',
          jobId: restarted.event_id,
          entityType: 'User',
          entityId: null,
          code: 'UNKNOWN',
          attemptCount: 1,
          failedAt: now(),
          correlationId: 'c',
        }),
      ),
    );
    const window = { years: 0, days: 30 };
    const restart = () =>
      db().transaction((tx) =>
        restartParkedEvent(tx, { eventId: restarted.event_id, now: now(), markerWindow: window }),
      );
    clock = Date.parse(restarted.recorded_at) + 30 * DAY - 3_600_001; // the last moment it is allowed
    expect(await restart()).toMatchObject({ outcome: 'restarted' });
    clock += 1; // the worker was not running until now
    expect(await dispatcher.tick()).toMatchObject({ claimed: 2, published: 1, parked: 1 });
    expect(publisher.published.map((e) => e.event_id)).toEqual([never.event_id]);
    expect(await rowOf(restarted.event_id)).toMatchObject({
      published_at: null,
      last_error: 'EVENT_RESTART_EXPIRED',
      parked_at: now(),
    });
    const open = await db().transaction((tx) => readOpenJobFailures(tx, { limit: 10 }));
    expect(open.map((f) => [f.job_id, f.last_error_code])).toEqual([
      [restarted.event_id, 'EVENT_RESTART_EXPIRED'],
    ]);
    expect(await restart()).toEqual({ outcome: 'expired' });
    // an event restarted in time is published as any other
    clock = Date.parse(restarted.recorded_at) + DAY;
    expect(await restart()).toMatchObject({ outcome: 'restarted' });
    expect(await dispatcher.tick()).toMatchObject({ claimed: 1, published: 1, parked: 0 });
  });

  test('two concurrent dispatchers claim disjoint rows (FOR UPDATE SKIP LOCKED) and every row is published exactly once', async () => {
    const events = await Promise.all([5, 6, 7, 8].map((n) => append(n)));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstClaimed = 0;
    // The first transaction claims two rows and holds them; the second must skip those and take the rest.
    const first = db().transaction(async (tx) => {
      const claimed = await claimDueEvents(tx, { now: now(), limit: 2 });
      firstClaimed = claimed.length;
      await held;
      return claimed.map((c) => c.envelope.event_id);
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const second = await db().transaction(async (tx) =>
      (await claimDueEvents(tx, { now: now(), limit: 10 })).map((c) => c.envelope.event_id),
    );
    release();
    const firstIds = await first;
    expect(firstClaimed).toBe(2);
    expect(new Set([...firstIds, ...second]).size).toBe(4);
    expect([...firstIds, ...second].sort()).toEqual(events.map((e) => e.event_id).sort());
    const publisher = createMemoryEventPublisher();
    const dispatcher = createOutboxDispatcher({ database: db(), publisher, logger, settings, now });
    expect(await dispatcher.tick()).toMatchObject({
      claimed: 4,
      published: 4,
      failed: 0,
      parked: 0,
    });
    expect(new Set(publisher.published.map((e) => e.event_id)).size).toBe(4);
  });
});
