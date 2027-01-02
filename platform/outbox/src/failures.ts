import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isErrorCode } from '@fixora/platform-errors';

import {
  JOB_FAILURE_OPEN_WITH_SQL,
  READ_OPEN_JOB_FAILURES_SQL,
  RESOLVE_OTHER_JOB_FAILURES_SQL,
  RESOLVE_JOB_FAILURE_SQL,
  RENEW_OPEN_JOB_FAILURE_SQL,
  RESOLVE_QUIET_JOB_FAILURE_SQL,
  UPSERT_JOB_FAILURE_SQL,
} from './dispatch-sql.js';
import { isTransaction } from './guards.js';

/** The `job_type` of an outbox dispatch that exhausted its attempts. */
export const OUTBOX_DISPATCH_JOB_TYPE = 'outbox-dispatch';

export function isValidDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function assertLimit(limit: unknown, where: string): asserts limit is number {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new TypeError(`${where}: limit must be an integer between 1 and 1000`);
  }
}

export function assertTransaction(tx: unknown, where: string): asserts tx is Transaction {
  if (!isTransaction(tx))
    throw new TypeError(`${where}: tx must be a Transaction (an object with query)`);
}

export interface JobFailureInput {
  readonly jobType: string;
  readonly jobId: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  /** The failure's stable code (`AppError.code`, or `UNKNOWN`); never a message with values. */
  readonly code: string;
  readonly attemptCount: number;
  readonly failedAt: Date;
  readonly correlationId: string;
  /**
   * A code that a later failure does not replace while the record is open with it: it names work that
   * is still to be done, and the later failure says nothing about that work (G-PROD-004-1).
   */
  readonly keepCode?: string;
}

const JOB_FIELD = /^[a-z][a-z0-9_.:-]{0,127}$/i;

/**
 * Records a persistent failure (Initial Deployment Specification section 19) in the caller's
 * transaction: one open row per (job type, job id); a repeated failure updates the attempt count,
 * code and last failure time and reopens the row. The correlation lets an operator reconstruct the
 * business operation; no payload or message is stored. Answers the code the open record now has:
 * the given one, or the one `keepCode` protected.
 */
export async function recordJobFailure(tx: Transaction, input: JobFailureInput): Promise<string> {
  assertTransaction(tx, 'recordJobFailure');
  if (!JOB_FIELD.test(input.jobType) || typeof input.jobId !== 'string' || input.jobId === '') {
    throw new TypeError('recordJobFailure: jobType and jobId must be non-empty identifiers');
  }
  if (!isErrorCode(input.code)) {
    throw new TypeError(
      'recordJobFailure: code must be a stable error code of the taxonomy, such as QUEUE_PUBLISH_FAILED',
    );
  }
  if (input.keepCode !== undefined && !isErrorCode(input.keepCode)) {
    throw new TypeError('recordJobFailure: keepCode must be a stable error code of the taxonomy');
  }
  if (!Number.isSafeInteger(input.attemptCount) || input.attemptCount < 1) {
    throw new TypeError('recordJobFailure: attemptCount must be a positive integer');
  }
  if (!isValidDate(input.failedAt))
    throw new TypeError('recordJobFailure: failedAt must be a valid Date');
  if (typeof input.correlationId !== 'string' || input.correlationId === '') {
    throw new TypeError('recordJobFailure: correlationId must be a non-empty string');
  }
  const result = await tx.query<{ last_error_code: string }>(UPSERT_JOB_FAILURE_SQL, [
    input.jobType,
    input.jobId,
    input.entityType,
    input.entityId,
    input.code,
    input.attemptCount,
    input.failedAt.toISOString(),
    input.correlationId,
    input.keepCode ?? null,
  ]);
  if (result.rowCount !== 1) {
    throw new Error(`recordJobFailure: the upsert affected ${String(result.rowCount)} rows, not 1`);
  }
  return result.rows[0]?.last_error_code ?? input.code;
}

/** Closes the open failure record of a job; `true` when one was open. */
export async function resolveJobFailure(
  tx: Transaction,
  jobType: string,
  jobId: string,
): Promise<boolean> {
  assertTransaction(tx, 'resolveJobFailure');
  const result = await tx.query(RESOLVE_JOB_FAILURE_SQL, [jobType, jobId]);
  return result.rowCount === 1;
}

/**
 * Closes the open records of a job type except those of `keepJobIds`, for a caller that knows everything of
 * that type which still fails (G-COM-005-55). Answers how many it closed.
 */
export async function resolveOtherJobFailures(
  tx: Transaction,
  jobType: string,
  keepJobIds: readonly string[],
): Promise<number> {
  assertTransaction(tx, 'resolveOtherJobFailures');
  const result = await tx.query(RESOLVE_OTHER_JOB_FAILURES_SQL, [jobType, keepJobIds]);
  return result.rowCount;
}

/**
 * Closes the open record of something that fails and works by turns (G-PROD-006-5): only when nothing failed
 * for `quietMs`. The caller knows that it works. `true` when it closed.
 */
export async function resolveQuietJobFailure(
  tx: Transaction,
  input: {
    readonly jobType: string;
    readonly jobId: string;
    readonly quietMs: number;
  },
): Promise<boolean> {
  assertTransaction(tx, 'resolveQuietJobFailure');
  if (!Number.isSafeInteger(input.quietMs) || input.quietMs < 0) {
    throw new TypeError('resolveQuietJobFailure: quietMs must be a whole number, not negative');
  }
  const result = await tx.query(RESOLVE_QUIET_JOB_FAILURE_SQL, [
    input.jobType,
    input.jobId,
    input.quietMs,
  ]);
  return result.rowCount === 1;
}

/**
 * Moves the last failure time of an open record (G-PROD-006-4), for a caller that has seen a failure
 * which is not enough to open one. `true` when a record was open; it never opens or reopens one.
 */
export async function renewOpenJobFailure(
  tx: Transaction,
  input: { readonly jobType: string; readonly jobId: string; readonly failedAt: Date },
): Promise<boolean> {
  assertTransaction(tx, 'renewOpenJobFailure');
  if (!isValidDate(input.failedAt))
    throw new TypeError('renewOpenJobFailure: failedAt must be a valid Date');
  const result = await tx.query(RENEW_OPEN_JOB_FAILURE_SQL, [
    input.jobType,
    input.jobId,
    input.failedAt.toISOString(),
  ]);
  return result.rowCount === 1;
}

/** Whether the failure record of a job is open with this code. */
export async function isJobFailureOpenWith(
  tx: Transaction,
  jobType: string,
  jobId: string,
  code: string,
): Promise<boolean> {
  assertTransaction(tx, 'isJobFailureOpenWith');
  const result = await tx.query(JOB_FAILURE_OPEN_WITH_SQL, [jobType, jobId, code]);
  return result.rows.length > 0;
}

export interface JobFailureRecord extends QueryRow {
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
}

/** The open failure records, oldest last failure first: the operator's view of persistent failures. */
export async function readOpenJobFailures(
  tx: Transaction,
  options: { readonly limit: number },
): Promise<readonly JobFailureRecord[]> {
  assertTransaction(tx, 'readOpenJobFailures');
  assertLimit(options.limit, 'readOpenJobFailures');
  const result = await tx.query<JobFailureRecord>(READ_OPEN_JOB_FAILURES_SQL, [options.limit]);
  return Object.freeze([...result.rows]);
}
