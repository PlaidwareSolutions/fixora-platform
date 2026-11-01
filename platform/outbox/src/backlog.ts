import type { QueryRow, Transaction } from '@fixora/platform-database';

import { isTransaction } from './guards.js';
import { OUTBOX_BACKLOG_SQL, OUTBOX_HEALTH_SQL } from './sql.js';

/** What an operator needs to know about the only asynchronous state this requirement creates. */
export interface OutboxBacklog {
  /** Rows not yet published. */
  readonly unpublished: number;
  /** `recorded_at` of the oldest unpublished row, or `null` when there is none. */
  readonly oldestUnpublishedRecordedAt: Date | null;
}

interface BacklogRow extends QueryRow {
  readonly unpublished: unknown;
  readonly oldest: unknown;
}

/** PostgreSQL returns `count(*)` as a bigint, cast to text in the statement: decimal digits only. */
const COUNT_TEXT = /^\d+$/;

/**
 * Reads the backlog in the caller's transaction (FIX-EVT-002, decision D5): one fixed statement
 * over the partial index on unpublished rows. Read-only; no threshold, metric or alert lives here
 * (FIX-OBS-003 and FIX-EVT-003 own those). A row the database returns in an unexpected shape is a
 * `TypeError`, never a guessed number.
 */
export async function readOutboxBacklog(tx: Transaction): Promise<OutboxBacklog> {
  if (!isTransaction(tx)) {
    throw new TypeError('readOutboxBacklog: tx must be a Transaction (an object with query)');
  }
  const result = await tx.query<BacklogRow>(OUTBOX_BACKLOG_SQL);
  const row = result.rows[0];
  if (row === undefined)
    throw new TypeError('readOutboxBacklog: the backlog query returned no row');
  const unpublished =
    typeof row.unpublished === 'string' && COUNT_TEXT.test(row.unpublished)
      ? Number(row.unpublished)
      : NaN;
  if (!Number.isSafeInteger(unpublished)) {
    throw new TypeError('readOutboxBacklog: the unpublished count is not a non-negative integer');
  }
  let oldest: Date | null;
  if (row.oldest === null || row.oldest === undefined) oldest = null;
  else if (row.oldest instanceof Date) oldest = row.oldest;
  else if (typeof row.oldest === 'string') oldest = new Date(row.oldest);
  else throw new TypeError('readOutboxBacklog: the oldest recorded time is not a timestamp');
  if (oldest !== null && !Number.isFinite(oldest.getTime())) {
    throw new TypeError('readOutboxBacklog: the oldest recorded time is not a valid timestamp');
  }
  return Object.freeze({ unpublished, oldestUnpublishedRecordedAt: oldest });
}

/** The outbox's workflow health (FIX-OBS-003, decision D2): what a sampler records as gauges. */
export interface OutboxHealth {
  /** Rows not yet published and not parked: due now or waiting for their retry. */
  readonly pending: number;
  /** Rows parked after their last attempt; each has an open `platform.job_failures` row. */
  readonly parked: number;
  /** `recorded_at` of the oldest pending row, or `null` when none is pending. */
  readonly oldestPendingRecordedAt: Date | null;
  /** Open rows of `platform.job_failures`, whatever job recorded them. */
  readonly openFailures: number;
}

interface HealthRow extends QueryRow {
  readonly pending: unknown;
  readonly parked: unknown;
  readonly oldest_pending: unknown;
  readonly open_failures: unknown;
}

function count(value: unknown, what: string): number {
  const parsed = typeof value === 'string' && COUNT_TEXT.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) {
    throw new TypeError(`readOutboxHealth: the ${what} count is not a non-negative integer`);
  }
  return parsed;
}

/**
 * Reads the outbox's workflow health in the caller's transaction (FIX-OBS-003, decision D2): parked
 * rows are counted apart from the pending ones, so a parked row never inflates the age of the live
 * backlog. Read-only; no threshold or alert lives here. A row in an unexpected shape is a `TypeError`.
 */
export async function readOutboxHealth(tx: Transaction): Promise<OutboxHealth> {
  if (!isTransaction(tx)) {
    throw new TypeError('readOutboxHealth: tx must be a Transaction (an object with query)');
  }
  const row = (await tx.query<HealthRow>(OUTBOX_HEALTH_SQL)).rows[0];
  if (row === undefined) throw new TypeError('readOutboxHealth: the health query returned no row');
  let oldest: Date | null;
  if (row.oldest_pending === null || row.oldest_pending === undefined) oldest = null;
  else if (row.oldest_pending instanceof Date) oldest = row.oldest_pending;
  else if (typeof row.oldest_pending === 'string') oldest = new Date(row.oldest_pending);
  else throw new TypeError('readOutboxHealth: the oldest pending time is not a timestamp');
  if (oldest !== null && !Number.isFinite(oldest.getTime())) {
    throw new TypeError('readOutboxHealth: the oldest pending time is not a valid timestamp');
  }
  return Object.freeze({
    pending: count(row.pending, 'pending'),
    parked: count(row.parked, 'parked'),
    oldestPendingRecordedAt: oldest,
    openFailures: count(row.open_failures, 'open failure'),
  });
}
