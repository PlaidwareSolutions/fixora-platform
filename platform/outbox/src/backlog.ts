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

/** A `count(*)::text` column as a number; anything else is a `TypeError`, never a guessed number. */
function count(value: unknown, what: string): number {
  const parsed = typeof value === 'string' && COUNT_TEXT.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) {
    throw new TypeError(`${what} count is not a non-negative integer`);
  }
  return parsed;
}

/** A nullable `timestamptz` column as a `Date` or `null`; anything else is a `TypeError`. */
function timestamp(value: unknown, what: string): Date | null {
  let parsed: Date | null;
  if (value === null || value === undefined) parsed = null;
  else if (value instanceof Date) parsed = value;
  else if (typeof value === 'string') parsed = new Date(value);
  else throw new TypeError(`${what} is not a timestamp`);
  if (parsed !== null && !Number.isFinite(parsed.getTime())) {
    throw new TypeError(`${what} is not a valid timestamp`);
  }
  return parsed;
}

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
  return Object.freeze({
    unpublished: count(row.unpublished, 'readOutboxBacklog: the unpublished'),
    oldestUnpublishedRecordedAt: timestamp(
      row.oldest,
      'readOutboxBacklog: the oldest recorded time',
    ),
  });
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
  return Object.freeze({
    pending: count(row.pending, 'readOutboxHealth: the pending'),
    parked: count(row.parked, 'readOutboxHealth: the parked'),
    oldestPendingRecordedAt: timestamp(
      row.oldest_pending,
      'readOutboxHealth: the oldest pending time',
    ),
    openFailures: count(row.open_failures, 'readOutboxHealth: the open failure'),
  });
}
