import type { EventEnvelope } from '@fixora/event-types';
import type { QueryRow, Transaction } from '@fixora/platform-database';

import { envelopeFromRow } from './dispatch.js';
import {
  READ_OPEN_JOB_FAILURE_KEYS_SQL,
  READ_WATCHED_EVENTS_SQL,
  SETTLE_REDISPATCH_SQL,
} from './dispatch-sql.js';
import { assertLimit, assertTransaction, isValidDate } from './failures.js';

/*
 * The outbox side of the redispatch sweep (FIX-EVT-003B). The sweep itself runs in the worker, which
 * knows the registered consumers; this package owns the rows it reads and marks. `published_at` is
 * never changed here (the dispatcher's publication mark stays as it was): the sweep's own mark is
 * `redispatch_settled_at`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const EPOCH = new Date(0);

/** A published row the sweep still watches, with the keyset position to resume after it. */
export interface WatchedEvent {
  readonly envelope: EventEnvelope;
  readonly publishedAt: Date;
}

export interface WatchedEventsPosition {
  readonly publishedAt: Date;
  readonly eventId: string;
}

interface WatchedRow extends QueryRow {
  readonly id: string;
  readonly published_at: Date | string;
}

/**
 * Published rows with no sweep mark, oldest published first, resuming after `after` (the last row of
 * the previous page; omitted for the first page). The envelope is the stored one, ready to publish.
 */
export async function readWatchedEvents(
  tx: Transaction,
  options: { readonly after?: WatchedEventsPosition; readonly limit: number },
): Promise<readonly WatchedEvent[]> {
  assertTransaction(tx, 'readWatchedEvents');
  assertLimit(options.limit, 'readWatchedEvents');
  const after = options.after;
  if (after !== undefined && (!isValidDate(after.publishedAt) || !UUID.test(after.eventId))) {
    throw new TypeError('readWatchedEvents: after must hold a valid Date and a lower-case uuid');
  }
  const result = await tx.query<WatchedRow>(READ_WATCHED_EVENTS_SQL, [
    (after?.publishedAt ?? EPOCH).toISOString(),
    after?.eventId ?? NIL_UUID,
    options.limit,
  ]);
  return Object.freeze(
    result.rows.map((row) => {
      const publishedAt = new Date(row.published_at);
      if (!Number.isFinite(publishedAt.getTime())) {
        throw new TypeError('readWatchedEvents: published_at is not a timestamp');
      }
      return Object.freeze({
        envelope: envelopeFromRow(row as unknown as Parameters<typeof envelopeFromRow>[0]),
        publishedAt,
      });
    }),
  );
}

/** Marks published rows as finished with by the sweep; returns how many rows changed. Idempotent. */
export async function settleRedispatch(
  tx: Transaction,
  eventIds: readonly string[],
  settledAt: Date,
): Promise<number> {
  assertTransaction(tx, 'settleRedispatch');
  if (!isValidDate(settledAt)) throw new TypeError('settleRedispatch: settledAt must be a Date');
  if (!eventIds.every((id) => UUID.test(id))) {
    throw new TypeError('settleRedispatch: every event id must be a lower-case uuid');
  }
  if (eventIds.length === 0) return 0;
  const result = await tx.query(SETTLE_REDISPATCH_SQL, [eventIds, settledAt.toISOString()]);
  return result.rowCount ?? 0;
}

/**
 * The open failure records among the given job types and ids, as `${jobType}|${jobId}` keys. A
 * consumer with an open record for an event has an operator or the retry path owning it.
 */
export async function readOpenJobFailureKeys(
  tx: Transaction,
  input: { readonly jobTypes: readonly string[]; readonly jobIds: readonly string[] },
): Promise<ReadonlySet<string>> {
  assertTransaction(tx, 'readOpenJobFailureKeys');
  if (input.jobTypes.length === 0 || input.jobIds.length === 0) return new Set();
  const result = await tx.query<{ job_type: string; job_id: string } & QueryRow>(
    READ_OPEN_JOB_FAILURE_KEYS_SQL,
    [input.jobTypes, input.jobIds],
  );
  return new Set(result.rows.map((row) => `${row.job_type}|${row.job_id}`));
}
