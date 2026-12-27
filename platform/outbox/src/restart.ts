import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { READ_PARKED_FOR_RESTART_SQL, WAS_EVER_PARKED_SQL } from './dispatch-sql.js';
import { retryParked } from './dispatch.js';
import { OUTBOX_DISPATCH_JOB_TYPE, assertTransaction, isValidDate } from './failures.js';
import { type MarkerWindow, isPastRedeliveryDeadline } from './redelivery.js';

/*
 * The operator's restart of ONE parked event (G-PROD-006-2; owner decision of 2026-12-25, statement 2):
 * the checks around `retryParked`, in the caller's transaction. The dispatcher then publishes the
 * event to every consumer, as it would have. Nothing here authorises, audits or logs: the caller does.
 */

export interface ParkedEventRestartInput {
  readonly eventId: string;
  readonly now: Date;
  /** The consumer marker window, or `null` while the class is deferred (no age limit). */
  readonly markerWindow: MarkerWindow | null;
}

/** What `restartParkedEvent` decided; only `restarted` changed anything. */
export type ParkedEventRestartResult =
  | {
      readonly outcome: 'restarted';
      /** The parked state it left, which the restart clears from the row. */
      readonly attemptCount: number;
      readonly lastErrorCode: string | null;
    }
  | { readonly outcome: 'event-not-found' }
  | { readonly outcome: 'not-parked' }
  | { readonly outcome: 'expired' };

interface ParkedRow extends QueryRow {
  readonly recorded_at: Date | string;
  readonly published_at: Date | string | null;
  readonly parked_at: Date | string | null;
  readonly attempt_count: number;
  readonly last_error: string | null;
}

/**
 * Makes a parked event due at once with a fresh set of attempts and resolves its failure record.
 * The row is locked first, so of two requests at once the second sees it is no longer parked.
 * Refused once the event was recorded the marker window less the margin ago (`redeliveryDeadline`):
 * a publish that timed out may still have arrived, and a consumer that applied it then would no
 * longer recognise it. The event's own columns are never written.
 */
export async function restartParkedEvent(
  tx: Transaction,
  input: ParkedEventRestartInput,
): Promise<ParkedEventRestartResult> {
  const where = 'restartParkedEvent';
  assertTransaction(tx, where);
  if (!isRecord(input)) throw new TypeError(`${where}: input must be an object`);
  if (!isValidDate(input.now)) throw new TypeError(`${where}: now must be a valid Date`);
  const stored = await tx.query<ParkedRow>(READ_PARKED_FOR_RESTART_SQL, [input.eventId]);
  const row = stored.rows[0];
  if (row === undefined) return Object.freeze({ outcome: 'event-not-found' });
  if (row.published_at !== null || row.parked_at === null) {
    return Object.freeze({ outcome: 'not-parked' });
  }
  if (isPastRedeliveryDeadline(new Date(row.recorded_at), input.now, input.markerWindow)) {
    return Object.freeze({ outcome: 'expired' });
  }
  if (!(await retryParked(tx, input.eventId))) return Object.freeze({ outcome: 'not-parked' });
  return Object.freeze({
    outcome: 'restarted',
    attemptCount: row.attempt_count,
    lastErrorCode: row.last_error,
  });
}

/** The events among these that the dispatcher parked at some time, whether or not restarted since. */
export async function readEverParked(
  tx: Transaction,
  eventIds: readonly string[],
): Promise<ReadonlySet<string>> {
  assertTransaction(tx, 'readEverParked');
  if (eventIds.length === 0) return new Set();
  const found = await tx.query<{ job_id: string } & QueryRow>(WAS_EVER_PARKED_SQL, [
    OUTBOX_DISPATCH_JOB_TYPE,
    eventIds,
  ]);
  return new Set(found.rows.map((row) => row.job_id));
}

/**
 * Whether a due event must not be published any more: it was parked before (its failure record, open
 * or resolved, is the trace) and is past the restart deadline, for instance because the worker was
 * not running after the restart. An event never parked is always published, whatever its age.
 */
export async function isPastRestart(
  tx: Transaction,
  event: { readonly eventId: string; readonly recordedAt: Date; readonly now: Date },
  markerWindow: MarkerWindow | null,
): Promise<boolean> {
  if (!isPastRedeliveryDeadline(event.recordedAt, event.now, markerWindow)) return false;
  return (await readEverParked(tx, [event.eventId])).has(event.eventId);
}
