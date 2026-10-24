import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

/** The unpublished backlog of `platform.outbox_events` at the time of the read. */
export interface OutboxBacklog {
  /** Rows with `published_at IS NULL`. */
  readonly unpublished: number;
  /** The oldest `recorded_at` among them, or `null` when there is none. */
  readonly oldestUnpublishedRecordedAt: Date | null;
}

/** The one read statement of this package, served by the partial unpublished index. */
export const OUTBOX_BACKLOG_SQL =
  'SELECT count(*) AS unpublished, min(recorded_at) AS oldest FROM platform.outbox_events WHERE published_at IS NULL';

function toCount(value: unknown): number {
  const count =
    typeof value === 'string' && /^\d+$/.test(value)
      ? Number(value)
      : typeof value === 'number'
        ? value
        : Number.NaN;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('readOutboxBacklog: the unpublished count is not a safe non-negative integer');
  }
  return count;
}

/**
 * Reads the unpublished backlog (Operating Manual section 17: async work exposes its backlog) in
 * the caller's transaction. Read-only; no threshold, alert or metric is decided here: Ops metrics
 * are FIX-OBS-003's, retry and failure visibility FIX-EVT-003's.
 */
export async function readOutboxBacklog(tx: Transaction): Promise<OutboxBacklog> {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError('readOutboxBacklog: tx must be a Transaction');
  }
  const result = await tx.query<{ unpublished: unknown; oldest: unknown }>(OUTBOX_BACKLOG_SQL);
  const row = result.rows[0];
  if (row === undefined) throw new Error('readOutboxBacklog: the backlog query returned no row');
  const oldest = row.oldest;
  if (oldest !== null && !(oldest instanceof Date && !Number.isNaN(oldest.getTime()))) {
    throw new Error('readOutboxBacklog: the oldest unpublished time is not a timestamp');
  }
  return Object.freeze({
    unpublished: toCount(row.unpublished),
    oldestUnpublishedRecordedAt: oldest,
  });
}
