import type { QueryRow, Transaction } from '@fixora/platform-database';

import { isTransaction } from './guards.js';
import { OUTBOX_BACKLOG_SQL } from './sql.js';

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
