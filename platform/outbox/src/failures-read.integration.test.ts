import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { JOB_FAILURE_PAGE_LIMIT, listJobFailurePage } from './failures-read.js';

/**
 * Real PostgreSQL proof of the FIX-PLAT-009 job-failure read port (plan D-1, D-3, D-4, D-5) against
 * the dedicated test database named by `DATABASE_URL`, under the shared marker guard; fails closed
 * without it. Applies `0003`, `0004`, `0005` and `0011`. Rows are written at controlled times; the
 * order, the filters, the keyset and the field rules are checked on the real statement, and the
 * read changes no row.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-PLAT-009 job-failure read suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('FIX-PLAT-009 listJobFailurePage over PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not open');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not ready');
    return admin;
  };

  const insert = (
    n: number,
    seconds: number,
    change: {
      readonly jobType?: string;
      readonly jobId?: string;
      readonly entityType?: string | null;
      readonly entityId?: string | null;
      readonly status?: 'open' | 'resolved';
    } = {},
  ) =>
    adm().rows(
      `INSERT INTO platform.job_failures (id, job_type, job_id, entity_type, entity_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id, status, resolved_at)
       VALUES ($1, $2, $3, $4, $5, 'QUEUE_PUBLISH_FAILED', 3, timestamptz '2026-11-28T10:00:00Z', timestamptz '2026-11-28T12:00:00Z' + make_interval(secs => $6), $7, $8,
               CASE WHEN $8 = 'resolved' THEN timestamptz '2026-11-28T13:00:00Z' END) RETURNING id`,
      [
        ID(n),
        change.jobType ?? 'outbox-dispatch',
        change.jobId ?? ID(100 + n),
        change.entityType === undefined ? 'DiagnosticCase' : change.entityType,
        change.entityId === undefined ? ID(200 + n) : change.entityId,
        seconds,
        ID(300 + n),
        change.status ?? 'open',
      ],
    );
  const page = (query: Parameters<typeof listJobFailurePage>[1]) =>
    db().transaction((tx) => listJobFailurePage(tx, query));
  const ids = async (query: Parameters<typeof listJobFailurePage>[1]) =>
    (await page(query)).rows.map((row) => row.jobFailureId);
  const snapshot = () => adm().rows('SELECT * FROM platform.job_failures ORDER BY id');

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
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
    await adm().rows('DELETE FROM platform.job_failures');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('newest last failure first, every permitted field; the read changes no row', async () => {
    await insert(1, 1);
    await insert(2, 3, { status: 'resolved' });
    await insert(3, 2, { entityType: null, entityId: null });
    const before = await snapshot();
    const result = await page({});
    expect(result.rows.map((row) => row.jobFailureId)).toEqual([ID(2), ID(3), ID(1)]);
    expect(result.rows[0]).toEqual({
      jobFailureId: ID(2),
      jobType: 'outbox-dispatch',
      jobId: ID(102),
      entityType: 'DiagnosticCase',
      entityId: ID(202),
      lastErrorCode: 'QUEUE_PUBLISH_FAILED',
      attemptCount: 3,
      firstFailedAt: '2026-11-28T10:00:00.000Z',
      lastFailedAt: '2026-11-28T12:00:03.000Z',
      status: 'resolved',
      resolvedAt: '2026-11-28T13:00:00.000Z',
      correlationId: ID(302),
      opsCaseId: null,
      withheld: [],
    });
    expect(result.rows[1]).toMatchObject({ entityType: null, entityId: null, withheld: [] });
    expect(await snapshot()).toEqual(before);
  });

  test('a job id that is not a uuid (the retention job names a registry entry) is withheld', async () => {
    await insert(1, 1, { jobType: 'retention-expiry', jobId: 'resolved-job-failure' });
    const [row] = (await page({})).rows;
    expect(row).toMatchObject({ jobType: 'retention-expiry', jobId: null, withheld: ['job_id'] });
  });

  test('each filter narrows exactly', async () => {
    await insert(1, 1, { status: 'open', entityId: ID(500) });
    await insert(2, 2, { status: 'resolved', entityId: ID(500) });
    await insert(3, 3, {
      jobType: 'diagnosis.analysis',
      entityType: 'MediaAsset',
      entityId: ID(500),
    });
    expect(await ids({ status: 'resolved' })).toEqual([ID(2)]);
    expect(await ids({ status: 'open' })).toEqual([ID(3), ID(1)]);
    expect(await ids({ jobType: 'diagnosis.analysis' })).toEqual([ID(3)]);
    expect(await ids({ entity: { type: 'DiagnosticCase', id: ID(500) } })).toEqual([ID(2), ID(1)]);
    expect(
      await ids({
        failedFrom: new Date('2026-11-28T12:00:02Z'),
        failedBefore: new Date('2026-11-28T12:00:03Z'),
      }),
    ).toEqual([ID(2)]);
  });

  test('keyset paging across the bound; an unknown cursor is an empty page', async () => {
    const total = JOB_FAILURE_PAGE_LIMIT + 3;
    for (let n = 1; n <= total; n += 1) await insert(n, Math.ceil(n / 2));
    const first = await page({});
    expect(first.rows).toHaveLength(JOB_FAILURE_PAGE_LIMIT);
    const second = await page({ after: first.nextAfter ?? '' });
    expect(second.nextAfter).toBeNull();
    expect([...first.rows, ...second.rows].map((row) => row.jobFailureId)).toEqual(
      Array.from({ length: total }, (_, i) => ID(total - i)),
    );
    expect(await ids({ after: ID(99_999) })).toEqual([]);
  });
});
