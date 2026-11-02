import {
  type JsonValue,
  type QueryRow,
  type Transaction,
  jsonParam,
} from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { type RunOutcome, isJobName, isRunOutcome } from './job.js';

/*
 * The run-state store of the scheduler (FIX-DATA-007 D7): one row of `platform.scheduled_jobs` per
 * job (migration 0008), holding the run lease and the record of the last run. Every function runs in
 * the caller's transaction; every value is a bind parameter. The lease is a row lease, not a held
 * lock: acquiring it is one conditional UPDATE, so no connection stays pinned for a run and a crashed
 * run frees it when it expires.
 */

/** Creates the job's row the first time any replica sees the job; a no-op afterwards. */
export const INSERT_JOB_ROW_SQL =
  'INSERT INTO platform.scheduled_jobs (job_name) VALUES ($1) ON CONFLICT (job_name) DO NOTHING';

/**
 * Takes the lease when it is free or expired, on the database clock, and marks the run started. A
 * concurrent acquirer waits for this row and re-checks the condition after the commit, so exactly one
 * of them gets the row back.
 */
export const ACQUIRE_LEASE_SQL =
  "UPDATE platform.scheduled_jobs SET lease_token = $2, lease_expires_at = now() + make_interval(secs => $3::double precision / 1000), last_started_at = now(), last_finished_at = NULL, last_outcome = 'running', last_summary = NULL, last_correlation_id = $4 WHERE job_name = $1 AND (lease_expires_at IS NULL OR lease_expires_at <= now()) RETURNING job_name";

/** The last success and the database clock, for the age gauge of every tick, skipped or not. */
export const READ_LAST_SUCCESS_SQL =
  'SELECT last_succeeded_at, now() AS db_now FROM platform.scheduled_jobs WHERE job_name = $1';

/**
 * Records the run's end and frees the lease, only while this run still holds it (its token);
 * `last_succeeded_at` moves only on `succeeded`.
 */
export const FINISH_RUN_SQL =
  "UPDATE platform.scheduled_jobs SET lease_token = NULL, lease_expires_at = NULL, last_finished_at = now(), last_outcome = $3::text, last_summary = $4, last_succeeded_at = CASE WHEN $3::text = 'succeeded' THEN now() ELSE last_succeeded_at END WHERE job_name = $1 AND lease_token = $2 RETURNING last_succeeded_at, now() AS db_now";

/** The whole row of one job, for an operator or a test. */
export const READ_RUN_STATE_SQL =
  'SELECT job_name, lease_token, lease_expires_at, last_started_at, last_finished_at, last_succeeded_at, last_outcome, last_summary, last_correlation_id FROM platform.scheduled_jobs WHERE job_name = $1';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertTransaction(tx: unknown, where: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${where}: tx must be a Transaction (an object with query)`);
  }
}

function assertJobName(value: unknown, where: string): asserts value is string {
  if (!isJobName(value)) throw new TypeError(`${where}: job must be a kebab-case job name`);
}

function assertUuid(value: unknown, field: string, where: string): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new TypeError(`${where}: ${field} must be a uuid`);
  }
}

interface SuccessRow extends QueryRow {
  readonly last_succeeded_at: Date | null;
  readonly db_now: Date;
}

/** When the job last succeeded and the database clock at the read. */
export interface LastSuccess {
  readonly lastSucceededAt: Date | null;
  readonly databaseNow: Date;
}

export interface AcquireLeaseInput {
  readonly job: string;
  /** This run's token: only it can finish the run and free the lease. */
  readonly token: string;
  readonly leaseMs: number;
  readonly correlationId: string;
}

export interface AcquireLeaseResult extends LastSuccess {
  readonly acquired: boolean;
}

/**
 * Inserts the job's row if absent, then takes the lease if it is free or expired (FIX-DATA-007 D7),
 * and reads the last success in the same transaction. `acquired` is `false` while another run holds
 * an unexpired lease.
 */
export async function acquireJobLease(
  tx: Transaction,
  input: AcquireLeaseInput,
): Promise<AcquireLeaseResult> {
  const where = 'acquireJobLease';
  assertTransaction(tx, where);
  if (!isRecord(input)) throw new TypeError(`${where}: input must be an object`);
  assertJobName(input.job, where);
  assertUuid(input.token, 'token', where);
  assertUuid(input.correlationId, 'correlationId', where);
  if (!Number.isSafeInteger(input.leaseMs) || input.leaseMs < 1) {
    throw new TypeError(`${where}: leaseMs must be a positive integer`);
  }
  await tx.query(INSERT_JOB_ROW_SQL, [input.job]);
  const taken = await tx.query(ACQUIRE_LEASE_SQL, [
    input.job,
    input.token,
    input.leaseMs,
    input.correlationId,
  ]);
  const success = (await tx.query<SuccessRow>(READ_LAST_SUCCESS_SQL, [input.job])).rows[0];
  if (success === undefined) throw new Error(`${where}: the job row is missing after its insert`);
  return Object.freeze({
    acquired: taken.rowCount === 1,
    lastSucceededAt: success.last_succeeded_at,
    databaseNow: success.db_now,
  });
}

export interface FinishRunInput {
  readonly job: string;
  readonly token: string;
  readonly outcome: RunOutcome;
  /** Counts and codes only: never a key, identifier or payload of the work done. */
  readonly summary: JsonValue;
}

/**
 * `recorded: false` when this run no longer held the lease (it expired and another run took it):
 * nothing was written.
 */
export type FinishRunResult =
  ({ readonly recorded: true } & LastSuccess) | { readonly recorded: false };

/** Records the end of the run that holds `token` and frees its lease (FIX-DATA-007 D7). */
export async function finishJobRun(
  tx: Transaction,
  input: FinishRunInput,
): Promise<FinishRunResult> {
  const where = 'finishJobRun';
  assertTransaction(tx, where);
  if (!isRecord(input)) throw new TypeError(`${where}: input must be an object`);
  assertJobName(input.job, where);
  assertUuid(input.token, 'token', where);
  if (!isRunOutcome(input.outcome)) {
    throw new TypeError(`${where}: outcome must be succeeded, partial, failed or interrupted`);
  }
  const result = await tx.query<SuccessRow>(FINISH_RUN_SQL, [
    input.job,
    input.token,
    input.outcome,
    jsonParam(input.summary),
  ]);
  const row = result.rows[0];
  if (row === undefined) {
    return Object.freeze({ recorded: false as const });
  }
  return Object.freeze({
    recorded: true as const,
    lastSucceededAt: row.last_succeeded_at,
    databaseNow: row.db_now,
  });
}

/** One row of `platform.scheduled_jobs`, every column as the driver returns it. */
export interface JobRunState extends QueryRow {
  readonly job_name: string;
  readonly lease_token: string | null;
  readonly lease_expires_at: Date | null;
  readonly last_started_at: Date | null;
  readonly last_finished_at: Date | null;
  readonly last_succeeded_at: Date | null;
  readonly last_outcome: RunOutcome | 'running' | null;
  readonly last_summary: unknown;
  readonly last_correlation_id: string | null;
}

/** The run state of one job, or `null` before its first tick. */
export async function readJobRunState(tx: Transaction, job: string): Promise<JobRunState | null> {
  assertTransaction(tx, 'readJobRunState');
  assertJobName(job, 'readJobRunState');
  const row = (await tx.query<JobRunState>(READ_RUN_STATE_SQL, [job])).rows[0];
  return row === undefined ? null : Object.freeze({ ...row });
}
