import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import {
  JOB_FAILURE_PAGE_LIMIT,
  JOB_FAILURE_READ_COLUMNS,
  jobFailurePageStatement,
  listJobFailurePage,
  presentJobFailure,
} from './failures-read.js';

/** FIX-PLAT-009 (plan section 1.2, D-1, D-3, D-4, D-5): the staff read of `platform.job_failures`. */

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function stored(n: number, change: Record<string, unknown> = {}) {
  return {
    id: ID(n),
    job_type: 'outbox-dispatch',
    job_id: ID(100 + n),
    entity_type: 'DiagnosticCase',
    entity_id: ID(200 + n),
    last_error_code: 'QUEUE_PUBLISH_FAILED',
    attempt_count: 5,
    first_failed_at: new Date('2026-11-27T10:00:00Z'),
    last_failed_at: new Date('2026-11-28T10:00:00Z'),
    correlation_id: ID(300 + n),
    status: 'open' as 'open' | 'resolved',
    ops_case_id: null,
    resolved_at: null,
    ...change,
  };
}

function recordingTx(rows: readonly QueryRow[]) {
  const calls: { sql: string; params: readonly QueryParam[] | undefined }[] = [];
  const tx = {
    query<Row extends QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows, rowCount: rows.length } as unknown as QueryResult<Row>);
    },
  } as unknown as Transaction;
  return { tx, calls };
}

describe('the statement', () => {
  test('is one SELECT of the named columns, newest last failure first, one page plus one', () => {
    const { sql, params } = jobFailurePageStatement({});
    expect(sql).toBe(
      `SELECT ${JOB_FAILURE_READ_COLUMNS} FROM platform.job_failures ORDER BY last_failed_at DESC, id DESC LIMIT $1`,
    );
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|FOR UPDATE|FOR SHARE)\b/i);
    expect(params).toEqual([JOB_FAILURE_PAGE_LIMIT + 1]);
  });

  test('binds every filter value', () => {
    const from = new Date('2026-11-01T00:00:00Z');
    const before = new Date('2026-11-02T00:00:00Z');
    const { sql, params } = jobFailurePageStatement({
      status: 'open',
      jobType: 'outbox-dispatch',
      entity: { type: 'DiagnosticCase', id: ID(5) },
      failedFrom: from,
      failedBefore: before,
      after: ID(9),
    });
    expect(sql).toContain(
      'WHERE status = $1 AND job_type = $2 AND entity_type = $3 AND entity_id = $4 AND last_failed_at >= $5 AND last_failed_at < $6 AND (last_failed_at, id) < (SELECT c.last_failed_at, c.id FROM platform.job_failures c WHERE c.id = $7::uuid)',
    );
    expect(params).toEqual([
      'open',
      'outbox-dispatch',
      'DiagnosticCase',
      ID(5),
      from,
      before,
      ID(9),
      JOB_FAILURE_PAGE_LIMIT + 1,
    ]);
  });
});

describe('the field rules', () => {
  test('a well-formed row is shown in full', () => {
    expect(
      presentJobFailure(
        stored(1, {
          status: 'resolved',
          resolved_at: new Date('2026-11-28T11:00:00Z'),
          ops_case_id: ID(9),
        }),
      ),
    ).toEqual({
      jobFailureId: ID(1),
      jobType: 'outbox-dispatch',
      jobId: ID(101),
      entityType: 'DiagnosticCase',
      entityId: ID(201),
      lastErrorCode: 'QUEUE_PUBLISH_FAILED',
      attemptCount: 5,
      firstFailedAt: '2026-11-27T10:00:00.000Z',
      lastFailedAt: '2026-11-28T10:00:00.000Z',
      status: 'resolved',
      resolvedAt: '2026-11-28T11:00:00.000Z',
      correlationId: ID(301),
      opsCaseId: ID(9),
      withheld: [],
    });
  });

  test('identifiers that are not uuids and codes outside the grammar are withheld and named', () => {
    const view = presentJobFailure(
      stored(2, {
        job_id: 'resolved-job-failure',
        entity_type: 'Jane Doe',
        entity_id: 'jane@example.com',
        last_error_code: 'failed for 4111 1111 1111 1111',
        correlation_id: 'c-4',
        job_type: 'job with spaces',
      }),
    );
    expect([
      view.jobType,
      view.jobId,
      view.entityType,
      view.entityId,
      view.lastErrorCode,
      view.correlationId,
    ]).toEqual([null, null, null, null, null, null]);
    expect(view.withheld).toEqual([
      'job_type',
      'job_id',
      'entity_type',
      'entity_id',
      'last_error_code',
      'correlation_id',
    ]);
  });

  test('an absent entity is null, not withheld', () => {
    expect(presentJobFailure(stored(3, { entity_type: null, entity_id: null })).withheld).toEqual(
      [],
    );
  });
});

describe('listJobFailurePage', () => {
  test('returns one page and the cursor of its last row when more exist; none on the last page', async () => {
    const rows = Array.from({ length: JOB_FAILURE_PAGE_LIMIT + 1 }, (_, i) => stored(i + 1));
    const full = await listJobFailurePage(recordingTx(rows).tx, {});
    expect(full.rows).toHaveLength(JOB_FAILURE_PAGE_LIMIT);
    expect(full.nextAfter).toBe(ID(JOB_FAILURE_PAGE_LIMIT));
    const last = await listJobFailurePage(recordingTx([stored(1)]).tx, {});
    expect(last.nextAfter).toBeNull();
  });

  test.each([
    ['an unknown status', { status: 'parked' }],
    ['a job type outside the token', { jobType: 'a b' }],
    ['an entity id that is not a uuid', { entity: { type: 'DiagnosticCase', id: 'x' } }],
    ['an entity type outside the grammar', { entity: { type: 'a-b', id: ID(1) } }],
    ['an invalid bound', { failedBefore: new Date(Number.NaN) }],
    ['a cursor that is not a uuid', { after: 'x' }],
  ])('refuses %s before any statement', async (_label, query) => {
    const { tx, calls } = recordingTx([]);
    await expect(listJobFailurePage(tx, query as never)).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});
