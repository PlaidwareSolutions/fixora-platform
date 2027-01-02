import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { EXPIRE_DELIVERED_EVENTS_SQL, EXPIRE_RESOLVED_FAILURES_SQL } from './dispatch-sql.js';
import { recordJobFailure, resolveJobFailure } from './failures.js';
import {
  DELIVERED_OUTBOX_RETENTION,
  type ExpiryOperation,
  RESOLVED_JOB_FAILURE_RETENTION,
} from './retention.js';

/**
 * Real PostgreSQL proof of the two retention classes this package owns (FIX-DATA-007 AC-07, AC-08)
 * against the dedicated test database named by `DATABASE_URL`, under the shared marker guard; fails
 * closed without it. Applies `0003`, `0004`, `0005` and `0011`. Rows are written at controlled ages
 * relative to the database clock; the cutoff is computed here in UTC exactly as the registry's
 * reading does (FIX-DATA-007 D3), with the windows of FD-14 statement 8.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-DATA-007 outbox retention suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const actor = { type: 'system', id: systemActorId('retention-expiry') } as const;
const CUTOFF_SQL =
  "SELECT now() AS as_of, (now() AT TIME ZONE 'UTC' - make_interval(years => $1::int, days => $2::int)) AT TIME ZONE 'UTC' AS cutoff";
const DAYS_30 = [0, 30] as const;
const YEAR_1 = [1, 0] as const;

describe('FIX-DATA-007 outbox and failure-record retention against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  let sequence = 0;
  /** One outbox row recorded `recorded` ago; `published` and `parked` are SQL intervals ago, or null. */
  const event = async (
    name: string,
    recorded: string,
    published: string | null,
    parked: string | null,
    attempts = 0,
  ) => {
    sequence += 1;
    const id = `0f6a9a3e-6c2b-4f0e-9b1a-${sequence.toString(16).padStart(12, '0')}`;
    await ta().rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, published_at, attempt_count, last_error, parked_at, correlation_id, actor_type, actor_id)
       VALUES ($1, 'fixora.test.retention_probe', 1, 'Probe', $1, jsonb_build_object('name', $2::text), '{}'::jsonb, now() - $3::interval, now() - $3::interval, now() - $4::interval, $6, CASE WHEN $6 > 0 THEN 'QUEUE_PUBLISH_FAILED' END, now() - $5::interval, $1, 'system', $1)`,
      [id, name, recorded, published, parked, attempts],
    );
    return id;
  };
  const eventNames = async () =>
    (
      await ta().rows<{ name: string }>(
        "SELECT payload_json->>'name' AS name FROM platform.outbox_events ORDER BY (payload_json->>'name') COLLATE \"C\"",
      )
    ).map((row) => row.name);
  /** One failure record; `resolved` is SQL interval ago, or null for an open record. */
  const failure = (jobId: string, failed: string, resolved: string | null) =>
    ta().rows(
      `INSERT INTO platform.job_failures (job_type, job_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id, status, resolved_at)
       VALUES ('outbox-dispatch', $1, 'UNKNOWN', 1, now() - $2::interval, now() - $2::interval, 'c', CASE WHEN $3::interval IS NULL THEN 'open' ELSE 'resolved' END, now() - $3::interval)`,
      [jobId, failed, resolved],
    );
  const failureIds = async () =>
    (
      await ta().rows<{ job_id: string }>(
        'SELECT job_id FROM platform.job_failures ORDER BY job_id COLLATE "C"',
      )
    ).map((row) => row.job_id);
  const run = (operation: ExpiryOperation, window: readonly [number, number], batchSize = 100) =>
    db().transaction(async (tx) => {
      const row = (await tx.query<{ as_of: Date; cutoff: Date }>(CUTOFF_SQL, [...window])).rows[0];
      if (row === undefined) throw new Error('no cutoff');
      const asOf = row.as_of;
      const cutoff = row.cutoff;
      const result = await operation.expire(tx, { actor, asOf, cutoff, batchSize });
      const due = await operation.oldestOverdue(tx, { asOf, cutoff });
      return { ...result, due, asOf };
    });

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
  });

  beforeEach(async () => {
    await ta().rows('DELETE FROM platform.outbox_events');
    await ta().rows('DELETE FROM platform.job_failures');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-07: a row delivered 31 days ago is deleted, 29 days ago kept; unpublished, retrying and parked rows are kept at any age', async () => {
    await event('delivered-31', '32 days', '31 days', null);
    await event('delivered-29', '30 days', '29 days', null);
    await event('unpublished-2y', '2 years', null, null);
    await event('retrying-2y', '2 years', null, null, 3);
    await event('parked-2y', '2 years', null, '2 years', 5);

    const first = await run(DELIVERED_OUTBOX_RETENTION, DAYS_30);
    expect(first.deleted).toBe(1);
    expect(first.due).toBeNull();
    expect(await eventNames()).toEqual([
      'delivered-29',
      'parked-2y',
      'retrying-2y',
      'unpublished-2y',
    ]);
    // idempotent: the same cutoff deletes nothing more
    expect((await run(DELIVERED_OUTBOX_RETENTION, DAYS_30)).deleted).toBe(0);
  });

  test('AC-07: batches are bounded and the overdue report shows what is left', async () => {
    for (let i = 1; i <= 5; i += 1)
      await event(`delivered-${String(i)}`, '40 days', `${String(30 + i)} days`, null);
    const first = await run(DELIVERED_OUTBOX_RETENTION, DAYS_30, 3);
    expect(first.deleted).toBe(3);
    // the oldest left was delivered 32 days ago, so due 2 days ago
    const ageMs = first.asOf.getTime() - (first.due?.getTime() ?? 0);
    expect(Math.round(ageMs / 86_400_000)).toBe(2);
    expect(await eventNames()).toEqual(['delivered-1', 'delivered-2']);
    expect((await run(DELIVERED_OUTBOX_RETENTION, DAYS_30, 3)).deleted).toBe(2);
  });

  test('AC-08: a record resolved one year and a day ago is deleted, 364 days ago kept, an open one kept at any age', async () => {
    await failure('resolved-1y1d', '400 days', '1 year 1 day');
    await failure('resolved-364d', '400 days', '364 days');
    await failure('open-2y', '2 years', null);
    const first = await run(RESOLVED_JOB_FAILURE_RETENTION, YEAR_1);
    expect(first.deleted).toBe(1);
    expect(first.due).toBeNull();
    expect(await failureIds()).toEqual(['open-2y', 'resolved-364d']);
    expect((await run(RESOLVED_JOB_FAILURE_RETENTION, YEAR_1)).deleted).toBe(0);
  });

  test('AC-08: resolving sets resolved_at; a reopened record clears it and is never expired while open', async () => {
    const read = async () =>
      (
        await ta().rows<{ status: string; resolved: boolean }>(
          "SELECT status, resolved_at IS NOT NULL AS resolved FROM platform.job_failures WHERE job_id = 'job-1'",
        )
      )[0];
    const fail = () =>
      db().transaction((tx) =>
        recordJobFailure(tx, {
          jobType: 'outbox-dispatch',
          jobId: 'job-1',
          entityType: null,
          entityId: null,
          code: 'UNKNOWN',
          attemptCount: 1,
          failedAt: new Date(),
          correlationId: 'c',
        }),
      );
    await fail();
    expect(await read()).toEqual({ status: 'open', resolved: false });
    expect(await db().transaction((tx) => resolveJobFailure(tx, 'outbox-dispatch', 'job-1'))).toBe(
      true,
    );
    expect(await read()).toEqual({ status: 'resolved', resolved: true });
    await fail();
    expect(await read()).toEqual({ status: 'open', resolved: false });
    // an open record whose earlier resolution is old is still never expired
    await ta().rows(
      "UPDATE platform.job_failures SET first_failed_at = now() - interval '3 years', last_failed_at = now() - interval '3 years' WHERE job_id = 'job-1'",
    );
    expect((await run(RESOLVED_JOB_FAILURE_RETENTION, YEAR_1)).deleted).toBe(0);
    expect(await failureIds()).toEqual(['job-1']);
  });

  test('both delete scans are served by their partial index of migration 0011', async () => {
    const plan = (sql: string) =>
      db().transaction(async (tx) => {
        await tx.query("SELECT set_config('enable_seqscan', 'off', true)");
        const result = await tx.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${sql}`, [
          new Date().toISOString(),
          10,
        ]);
        return JSON.stringify(result.rows[0]?.['QUERY PLAN']);
      });
    expect(await plan(EXPIRE_DELIVERED_EVENTS_SQL)).toContain('outbox_events_published_idx');
    expect(await plan(EXPIRE_RESOLVED_FAILURES_SQL)).toContain('job_failures_resolved_idx');
  });
});
