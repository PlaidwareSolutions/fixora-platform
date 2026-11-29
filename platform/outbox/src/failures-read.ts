import type { QueryParam, QueryRow, Transaction } from '@fixora/platform-database';
import { isErrorCode } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { assertTransaction } from './failures.js';

/**
 * The staff read of `platform.job_failures` (FIX-PLAT-009, plan decisions D-1, D-3, D-4, D-5; the
 * OD-W5-02 option B item). One keyset page, newest last failure first. The table holds no payload
 * and no message (FIX-EVT-003); an identifier is returned only when it is a uuid and a code only in
 * the writer's grammar, any other stored value as null named in `withheld`. This function neither
 * authorises nor audits nor opens a transaction: the caller does all three (`apps/api`).
 */

/** One page: an implementation bound, not policy (the same 50 as the audit read). */
export const JOB_FAILURE_PAGE_LIMIT = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The job-field token `recordJobFailure` enforces. */
const JOB_FIELD = /^[a-z][a-z0-9_.:-]{0,127}$/i;
/** An entity type as the writers name it (`DiagnosticCase`, `work_order`): letters, digits, `_`. */
const ENTITY_TYPE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const STATUSES: readonly string[] = Object.freeze(['open', 'resolved']);

const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

export function isJobType(value: unknown): value is string {
  return typeof value === 'string' && JOB_FIELD.test(value);
}

export function isEntityType(value: unknown): value is string {
  return typeof value === 'string' && ENTITY_TYPE.test(value);
}

export interface JobFailureQuery {
  readonly status?: 'open' | 'resolved';
  readonly jobType?: string;
  readonly entity?: { readonly type: string; readonly id: string };
  /** Inclusive lower bound on `last_failed_at`. */
  readonly failedFrom?: Date;
  /** Exclusive upper bound on `last_failed_at`. */
  readonly failedBefore?: Date;
  /** The id of the last row of the previous page. */
  readonly after?: string;
}

export type JobFailureField =
  | 'job_type'
  | 'job_id'
  | 'entity_type'
  | 'entity_id'
  | 'last_error_code'
  | 'correlation_id'
  | 'ops_case_id';

export interface JobFailureView {
  readonly jobFailureId: string;
  readonly jobType: string | null;
  readonly jobId: string | null;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly lastErrorCode: string | null;
  readonly attemptCount: number;
  readonly firstFailedAt: string;
  readonly lastFailedAt: string;
  readonly status: 'open' | 'resolved';
  readonly resolvedAt: string | null;
  readonly correlationId: string | null;
  readonly opsCaseId: string | null;
  readonly withheld: readonly JobFailureField[];
}

export interface JobFailurePage {
  readonly rows: readonly JobFailureView[];
  readonly nextAfter: string | null;
}

interface StoredJobFailure extends QueryRow {
  readonly id: string;
  readonly job_type: string;
  readonly job_id: string;
  readonly entity_type: string | null;
  readonly entity_id: string | null;
  readonly last_error_code: string;
  readonly attempt_count: number;
  readonly first_failed_at: Date;
  readonly last_failed_at: Date;
  readonly correlation_id: string;
  readonly status: 'open' | 'resolved';
  readonly ops_case_id: string | null;
  readonly resolved_at: Date | null;
}

export const JOB_FAILURE_READ_COLUMNS =
  'id, job_type, job_id, entity_type, entity_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id, status, ops_case_id, resolved_at';

export function jobFailurePageStatement(query: JobFailureQuery): {
  readonly sql: string;
  readonly params: readonly QueryParam[];
} {
  const where: string[] = [];
  const params: QueryParam[] = [];
  const bind = (value: QueryParam): string => {
    params.push(value);
    return `$${String(params.length)}`;
  };
  if (query.status !== undefined) where.push(`status = ${bind(query.status)}`);
  if (query.jobType !== undefined) where.push(`job_type = ${bind(query.jobType)}`);
  if (query.entity !== undefined) {
    where.push(`entity_type = ${bind(query.entity.type)}`);
    where.push(`entity_id = ${bind(query.entity.id)}`);
  }
  if (query.failedFrom !== undefined) where.push(`last_failed_at >= ${bind(query.failedFrom)}`);
  if (query.failedBefore !== undefined) where.push(`last_failed_at < ${bind(query.failedBefore)}`);
  if (query.after !== undefined) {
    // an id that names no row compares with NULL and yields an empty page (plan D-4)
    where.push(
      `(last_failed_at, id) < (SELECT c.last_failed_at, c.id FROM platform.job_failures c WHERE c.id = ${bind(query.after)}::uuid)`,
    );
  }
  const limit = bind(JOB_FAILURE_PAGE_LIMIT + 1);
  const sql = `SELECT ${JOB_FAILURE_READ_COLUMNS} FROM platform.job_failures${
    where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`
  } ORDER BY last_failed_at DESC, id DESC LIMIT ${limit}`;
  return Object.freeze({ sql, params: Object.freeze(params) });
}

function assertQuery(query: unknown): asserts query is JobFailureQuery {
  if (!isRecord(query)) throw new TypeError('listJobFailurePage: query must be an object');
  const { status, jobType, entity, failedFrom, failedBefore, after } = query;
  if (status !== undefined && !STATUSES.includes(status as string)) {
    throw new TypeError('listJobFailurePage: status must be open or resolved');
  }
  if (jobType !== undefined && !isJobType(jobType)) {
    throw new TypeError('listJobFailurePage: jobType must be a job-field token');
  }
  if (
    entity !== undefined &&
    (!isRecord(entity) || !isEntityType(entity.type) || !isUuid(entity.id))
  ) {
    throw new TypeError('listJobFailurePage: entity must be { type: a code, id: a uuid }');
  }
  for (const bound of [failedFrom, failedBefore]) {
    if (bound !== undefined && !(bound instanceof Date && Number.isFinite(bound.getTime()))) {
      throw new TypeError('listJobFailurePage: time bounds must be valid Dates');
    }
  }
  if (after !== undefined && !isUuid(after)) {
    throw new TypeError('listJobFailurePage: after must be a uuid');
  }
}

/** The field rules of plan section 1.2, applied to one stored row. */
export function presentJobFailure(row: StoredJobFailure): JobFailureView {
  const withheld: JobFailureField[] = [];
  const keep = (
    field: JobFailureField,
    value: string | null,
    rule: (candidate: unknown) => boolean,
  ): string | null => {
    if (value === null) return null;
    if (rule(value)) return value;
    withheld.push(field);
    return null;
  };
  return Object.freeze({
    jobFailureId: row.id,
    jobType: keep('job_type', row.job_type, isJobType),
    jobId: keep('job_id', row.job_id, isUuid),
    entityType: keep('entity_type', row.entity_type, isEntityType),
    entityId: keep('entity_id', row.entity_id, isUuid),
    lastErrorCode: keep('last_error_code', row.last_error_code, isErrorCode),
    attemptCount: row.attempt_count,
    firstFailedAt: row.first_failed_at.toISOString(),
    lastFailedAt: row.last_failed_at.toISOString(),
    status: row.status,
    resolvedAt: row.resolved_at === null ? null : row.resolved_at.toISOString(),
    correlationId: keep('correlation_id', row.correlation_id, isUuid),
    opsCaseId: keep('ops_case_id', row.ops_case_id, isUuid),
    withheld: Object.freeze(withheld),
  });
}

/** One page of job failures, newest last failure first, in the caller's transaction (FIX-PLAT-009). */
export async function listJobFailurePage(
  tx: Transaction,
  query: JobFailureQuery,
): Promise<JobFailurePage> {
  assertTransaction(tx, 'listJobFailurePage');
  assertQuery(query);
  const statement = jobFailurePageStatement(query);
  const result = await tx.query<StoredJobFailure>(statement.sql, statement.params);
  const more = result.rows.length > JOB_FAILURE_PAGE_LIMIT;
  const page = result.rows.slice(0, JOB_FAILURE_PAGE_LIMIT);
  return Object.freeze({
    rows: Object.freeze(page.map(presentJobFailure)),
    nextAfter: more ? (page.at(-1)?.id ?? null) : null,
  });
}
