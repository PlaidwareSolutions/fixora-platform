import type { EventEnvelope } from '@fixora/event-types';
import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isErrorCode } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  CLAIM_DUE_EVENTS_SQL,
  MARK_PUBLISHED_SQL,
  PARK_EVENT_SQL,
  READ_DISPATCH_FAILURES_SQL,
  RECORD_DISPATCH_FAILURE_SQL,
  RETRY_PARKED_SQL,
} from './dispatch-sql.js';
import {
  OUTBOX_DISPATCH_JOB_TYPE,
  assertLimit,
  assertTransaction,
  isValidDate,
  resolveJobFailure,
} from './failures.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertEventId(value: unknown, where: string): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new TypeError(`${where}: eventId must be a lower-case UUID string`);
  }
}

function assertDate(value: unknown, name: string, where: string): asserts value is Date {
  if (!isValidDate(value)) throw new TypeError(`${where}: ${name} must be a valid Date`);
}

function assertCode(value: unknown, where: string): asserts value is string {
  if (!isErrorCode(value)) {
    throw new TypeError(`${where}: code must be a stable error code such as QUEUE_PUBLISH_FAILED`);
  }
}

interface OutboxRow extends QueryRow {
  readonly id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: unknown;
  readonly metadata_json: unknown;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly market_id: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly attempt_count: number;
  readonly last_error: string | null;
  readonly next_attempt_at: Date | string | null;
}

/** RFC 3339 UTC with millisecond precision from a driver `Date` (or an already textual timestamp). */
function toIso(value: unknown, column: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  throw new TypeError(`claimDueEvents: ${column} is not a timestamp`);
}

function toDate(value: unknown, column: string): Date {
  const date = toDateOrNull(value, column);
  if (date === null) throw new TypeError(`readDispatchFailures: ${column} is null`);
  return date;
}

function toDateOrNull(value: unknown, column: string): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new TypeError(`claimDueEvents: ${column} is not a timestamp`);
}

/**
 * The envelope exactly as it was validated and stored (FIX-EVT-002 fixed the mapping: `event_id`
 * is `id`, `payload` and `metadata` are the two `jsonb` columns, every other field the column of the
 * same name, times as RFC 3339 UTC). The event columns are immutable, so no re-validation is needed.
 */
export function envelopeFromRow(row: OutboxRow): EventEnvelope {
  if (!isRecord(row.payload_json) || !isRecord(row.metadata_json)) {
    throw new TypeError('claimDueEvents: payload_json and metadata_json must be objects');
  }
  const envelope = {
    event_id: row.id,
    event_type: row.event_type,
    event_version: row.event_version,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    occurred_at: toIso(row.occurred_at, 'occurred_at'),
    recorded_at: toIso(row.recorded_at, 'recorded_at'),
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    market_id: row.market_id,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    payload: Object.freeze({ ...row.payload_json }),
    metadata: Object.freeze({ ...row.metadata_json }),
  };
  return Object.freeze(envelope) as unknown as EventEnvelope;
}

export interface ClaimedEvent {
  readonly envelope: EventEnvelope;
  /** Attempts so far (0 on a first delivery). */
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly nextAttemptAt: Date | null;
}

/**
 * Claims up to `limit` due rows for this transaction (`FOR UPDATE SKIP LOCKED`): unpublished, not
 * parked, with no due time or one at or before `now`, oldest first. Rows another dispatcher holds
 * are skipped, so concurrent dispatchers publish disjoint rows. The locks last until the caller's
 * transaction ends.
 */
export async function claimDueEvents(
  tx: Transaction,
  options: { readonly now: Date; readonly limit: number },
): Promise<readonly ClaimedEvent[]> {
  assertTransaction(tx, 'claimDueEvents');
  assertDate(options.now, 'now', 'claimDueEvents');
  assertLimit(options.limit, 'claimDueEvents');
  const result = await tx.query<OutboxRow>(CLAIM_DUE_EVENTS_SQL, [
    options.now.toISOString(),
    options.limit,
  ]);
  return Object.freeze(
    result.rows.map((row) =>
      Object.freeze({
        envelope: envelopeFromRow(row),
        attemptCount: row.attempt_count,
        lastError: row.last_error,
        nextAttemptAt: toDateOrNull(row.next_attempt_at, 'next_attempt_at'),
      }),
    ),
  );
}

/** Marks a claimed row published; `true` when it was still unpublished. */
export async function markPublished(
  tx: Transaction,
  eventId: string,
  publishedAt: Date,
): Promise<boolean> {
  assertTransaction(tx, 'markPublished');
  assertEventId(eventId, 'markPublished');
  assertDate(publishedAt, 'publishedAt', 'markPublished');
  const result = await tx.query(MARK_PUBLISHED_SQL, [eventId, publishedAt.toISOString()]);
  return result.rowCount === 1;
}

/** Records a failed attempt: one more attempt, the stable code, and when the row is due again. */
export async function recordDispatchFailure(
  tx: Transaction,
  eventId: string,
  failure: { readonly code: string; readonly nextAttemptAt: Date },
): Promise<boolean> {
  assertTransaction(tx, 'recordDispatchFailure');
  assertEventId(eventId, 'recordDispatchFailure');
  assertCode(failure.code, 'recordDispatchFailure');
  assertDate(failure.nextAttemptAt, 'nextAttemptAt', 'recordDispatchFailure');
  const result = await tx.query(RECORD_DISPATCH_FAILURE_SQL, [
    eventId,
    failure.code,
    failure.nextAttemptAt.toISOString(),
  ]);
  return result.rowCount === 1;
}

/** Parks a row whose attempts are exhausted: one more attempt, the code, no due time, `parked_at` set. */
export async function parkEvent(
  tx: Transaction,
  eventId: string,
  failure: { readonly code: string; readonly parkedAt: Date },
): Promise<boolean> {
  assertTransaction(tx, 'parkEvent');
  assertEventId(eventId, 'parkEvent');
  assertCode(failure.code, 'parkEvent');
  assertDate(failure.parkedAt, 'parkedAt', 'parkEvent');
  const result = await tx.query(PARK_EVENT_SQL, [
    eventId,
    failure.code,
    failure.parkedAt.toISOString(),
  ]);
  return result.rowCount === 1;
}

/**
 * The operator's retry (AC-01): a parked row becomes due at once with a fresh set of attempts
 * (`attempt_count` and `last_error` reset; the resolved failure record keeps the last cycle until the
 * job fails again),
 * and its open failure record is resolved. `true` when a parked row was found.
 */
export async function retryParked(tx: Transaction, eventId: string): Promise<boolean> {
  assertTransaction(tx, 'retryParked');
  assertEventId(eventId, 'retryParked');
  const result = await tx.query(RETRY_PARKED_SQL, [eventId]);
  if (result.rowCount !== 1) return false;
  await resolveJobFailure(tx, OUTBOX_DISPATCH_JOB_TYPE, eventId);
  return true;
}

export interface DispatchFailure {
  readonly eventId: string;
  readonly eventType: string;
  readonly attemptCount: number;
  readonly lastError: string | null;
  readonly nextAttemptAt: Date | null;
  readonly parkedAt: Date | null;
  readonly recordedAt: Date;
  readonly correlationId: string;
}

interface FailureRow extends QueryRow {
  readonly id: string;
  readonly event_type: string;
  readonly attempt_count: number;
  readonly last_error: string | null;
  readonly next_attempt_at: Date | string | null;
  readonly parked_at: Date | string | null;
  readonly recorded_at: Date | string;
  readonly correlation_id: string;
}

/** Unpublished rows that have failed at least once (retrying or parked), oldest first: the visibility of AC-01. */
export async function readDispatchFailures(
  tx: Transaction,
  options: { readonly limit: number },
): Promise<readonly DispatchFailure[]> {
  assertTransaction(tx, 'readDispatchFailures');
  assertLimit(options.limit, 'readDispatchFailures');
  const result = await tx.query<FailureRow>(READ_DISPATCH_FAILURES_SQL, [options.limit]);
  return Object.freeze(
    result.rows.map((row) =>
      Object.freeze({
        eventId: row.id,
        eventType: row.event_type,
        attemptCount: row.attempt_count,
        lastError: row.last_error,
        nextAttemptAt: toDateOrNull(row.next_attempt_at, 'next_attempt_at'),
        parkedAt: toDateOrNull(row.parked_at, 'parked_at'),
        recordedAt: toDate(row.recorded_at, 'recorded_at'),
        correlationId: row.correlation_id,
      }),
    ),
  );
}
