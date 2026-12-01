import type { EventEnvelope } from '@fixora/event-types';
import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isErrorCode } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { envelopeFromRow } from './dispatch.js';
import { assertLimit, assertTransaction, isValidDate } from './failures.js';

/*
 * The operator's re-delivery of ONE published event to ONE named consumer (G-PLAT-EVT-REDELIVER-1,
 * plan decisions D-2 to D-7; migration `platform-event-redeliveries`). This package owns
 * `platform.event_redeliveries`: the API records a request (`requestEventRedelivery`, after the D-3
 * checks against `platform.outbox_events`) and reads it back (`readEventRedelivery`); the worker,
 * which alone knows the registered consumers, reads the pending requests
 * (`readPendingEventRedeliveries`), loads the stored envelope (`readPublishedEvent`) and writes the
 * outcome once (`completeEventRedelivery`). Nothing here authorises, audits, logs or opens a
 * transaction: the callers do. The statements are internal. No payload, message or reason is stored.
 */

/** D-6: the margin kept below the marker window (the run bound, the timeouts and clock skew). */
export const EVENT_REDELIVERY_MARGIN_MS = 3_600_000;

export const EVENT_REDELIVERY_STATUSES = Object.freeze([
  'REQUESTED',
  'DELIVERED',
  'ALREADY_APPLIED',
  'FAILED',
  'REFUSED',
] as const);
export type EventRedeliveryStatus = (typeof EVENT_REDELIVERY_STATUSES)[number];
/** The statuses a request ends in. */
export type EventRedeliveryOutcome = Exclude<EventRedeliveryStatus, 'REQUESTED'>;

/** The consumer marker window as bind parameters (`WindowParams` of `@fixora/platform-retention`). */
export interface MarkerWindow {
  readonly years: number;
  readonly days: number;
}

export interface EventRedelivery {
  readonly id: string;
  readonly eventId: string;
  readonly consumer: string;
  readonly requestedByUserId: string;
  readonly requestedAt: Date;
  readonly status: EventRedeliveryStatus;
  readonly outcomeCode: string | null;
  readonly completedAt: Date | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The consumer-name grammar of `@fixora/platform-idempotency` (`CONSUMER_NAME_PATTERN`), held by the table's CHECK too. */
const CONSUMER = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/;
const DAY_MS = 86_400_000;

const COLUMNS =
  'id, event_id, consumer, requested_by_user_id, requested_at, status, outcome_code, completed_at';

const READ_PUBLISHED_AT_SQL =
  'SELECT recorded_at, published_at FROM platform.outbox_events WHERE id = $1';

/** The partial unique index `event_redeliveries_pending_key` decides a pending duplicate, race free. */
const INSERT_REDELIVERY_SQL = `INSERT INTO platform.event_redeliveries (event_id, consumer, requested_by_user_id, requested_at) VALUES ($1, $2, $3, $4) ON CONFLICT (event_id, consumer) WHERE status = 'REQUESTED' DO NOTHING RETURNING ${COLUMNS}`;

const READ_REDELIVERY_SQL = `SELECT ${COLUMNS} FROM platform.event_redeliveries WHERE id = $1`;

/** Served by `event_redeliveries_pending_idx`; keyset after (`requested_at`, `id`). */
const READ_PENDING_SQL = `SELECT ${COLUMNS} FROM platform.event_redeliveries WHERE status = 'REQUESTED' AND (requested_at, id) > ($1, $2::uuid) ORDER BY requested_at, id LIMIT $3`;

/** Written once: a finished request is never changed again. */
const COMPLETE_REDELIVERY_SQL =
  "UPDATE platform.event_redeliveries SET status = $2, outcome_code = $3, completed_at = $4 WHERE id = $1 AND status = 'REQUESTED'";

const READ_PUBLISHED_EVENT_SQL =
  'SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, attempt_count, last_error, next_attempt_at, published_at FROM platform.outbox_events WHERE id = $1 AND published_at IS NOT NULL';

export function isRedeliveryConsumerName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && CONSUMER.test(value);
}

function assertUuid(value: unknown, name: string, where: string): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new TypeError(`${where}: ${name} must be a lower-case uuid`);
  }
}

function assertWindow(value: unknown, where: string): asserts value is MarkerWindow | null {
  if (value === null) return;
  if (
    !isRecord(value) ||
    !Number.isSafeInteger(value.years) ||
    !Number.isSafeInteger(value.days) ||
    (value.years as number) < 0 ||
    (value.days as number) < 0 ||
    (value.years as number) + (value.days as number) < 1
  ) {
    throw new TypeError(
      `${where}: markerWindow must be { years, days } (whole, not both 0) or null`,
    );
  }
}

/** `date` plus whole UTC calendar years, clamped to the month's last day as PostgreSQL does (Feb 29 + 1 year = Feb 28). */
function addUtcYears(date: Date, years: number): Date {
  if (years === 0) return new Date(date.getTime());
  const year = date.getUTCFullYear() + years;
  const month = date.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const shifted = new Date(date.getTime());
  shifted.setUTCDate(1);
  shifted.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDay));
  return shifted;
}

/**
 * D-6 (as corrected by the HIGH review, M-1): the instant from which an event is no longer
 * redelivered. The anchor is the earliest instant the event can have been applied by any consumer:
 * `LEAST(recorded_at, published_at)` of its outbox row (`redeliveryAnchor`). Not `published_at`
 * alone: the dispatcher publishes to the queue before it marks the row, so a publish that timed out
 * but landed, or a parked row later retried, can be applied long before `published_at`. The deadline
 * is the marker window after the anchor less the margin, in UTC calendar arithmetic as PostgreSQL
 * adds `make_interval(years, days)` to a marker's claim time (years first, clamped to the month's
 * last day, then days; review n-1). `null` while the marker class is deferred (`markerWindow` null:
 * no marker expires, so there is no age limit).
 */
export function redeliveryDeadline(
  anchor: Date,
  markerWindow: MarkerWindow | null,
  marginMs: number = EVENT_REDELIVERY_MARGIN_MS,
): Date | null {
  if (!isValidDate(anchor)) throw new TypeError('redeliveryDeadline: anchor must be a Date');
  assertWindow(markerWindow, 'redeliveryDeadline');
  if (!Number.isSafeInteger(marginMs) || marginMs < 0) {
    throw new TypeError('redeliveryDeadline: marginMs must be a whole number of milliseconds');
  }
  if (markerWindow === null) return null;
  const end = addUtcYears(anchor, markerWindow.years);
  return new Date(end.getTime() + markerWindow.days * DAY_MS - marginMs);
}

/** M-1: the earlier of the row's `recorded_at` and `published_at`, the D-6 anchor. */
export function redeliveryAnchor(recordedAt: Date, publishedAt: Date): Date {
  if (!isValidDate(recordedAt) || !isValidDate(publishedAt)) {
    throw new TypeError('redeliveryAnchor: recordedAt and publishedAt must be Dates');
  }
  return recordedAt.getTime() <= publishedAt.getTime() ? recordedAt : publishedAt;
}

/** D-6: whether `now` is at or past the deadline of an event anchored at `anchor`. */
export function isPastRedeliveryDeadline(
  anchor: Date,
  now: Date,
  markerWindow: MarkerWindow | null,
): boolean {
  if (!isValidDate(now)) throw new TypeError('isPastRedeliveryDeadline: now must be a Date');
  const deadline = redeliveryDeadline(anchor, markerWindow);
  return deadline !== null && now.getTime() >= deadline.getTime();
}

interface StoredRedelivery extends QueryRow {
  readonly id: string;
  readonly event_id: string;
  readonly consumer: string;
  readonly requested_by_user_id: string;
  readonly requested_at: Date | string;
  readonly status: EventRedeliveryStatus;
  readonly outcome_code: string | null;
  readonly completed_at: Date | string | null;
}

function dateOf(value: Date | string, column: string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError(`event_redeliveries: ${column} is not a timestamp`);
  }
  return date;
}

function present(row: StoredRedelivery): EventRedelivery {
  return Object.freeze({
    id: row.id,
    eventId: row.event_id,
    consumer: row.consumer,
    requestedByUserId: row.requested_by_user_id,
    requestedAt: dateOf(row.requested_at, 'requested_at'),
    status: row.status,
    outcomeCode: row.outcome_code,
    completedAt: row.completed_at === null ? null : dateOf(row.completed_at, 'completed_at'),
  });
}

export interface EventRedeliveryRequestInput {
  readonly eventId: string;
  readonly consumer: string;
  /** The authenticated staff user who asks (the audit row names them too). */
  readonly requestedByUserId: string;
  readonly now: Date;
  /** The consumer marker window, or `null` while the class is deferred (no age limit). */
  readonly markerWindow: MarkerWindow | null;
}

/** What `requestEventRedelivery` decided; only `requested` wrote a row. */
export type EventRedeliveryRequestResult =
  | { readonly outcome: 'requested'; readonly redelivery: EventRedelivery }
  | { readonly outcome: 'event-not-found' }
  | { readonly outcome: 'not-published' }
  | { readonly outcome: 'expired' }
  | { readonly outcome: 'pending' };

/**
 * D-3, in the caller's transaction: the event row exists, is published, and `now` is before the D-6
 * deadline counted from `LEAST(recorded_at, published_at)` (M-1); then the request is inserted unless one for the same event and consumer is
 * pending. A refusal writes nothing. The consumer is checked for its shape only: the worker alone
 * knows whether it is registered (D-5).
 */
export async function requestEventRedelivery(
  tx: Transaction,
  input: EventRedeliveryRequestInput,
): Promise<EventRedeliveryRequestResult> {
  const where = 'requestEventRedelivery';
  assertTransaction(tx, where);
  if (!isRecord(input)) throw new TypeError(`${where}: input must be an object`);
  assertUuid(input.eventId, 'eventId', where);
  assertUuid(input.requestedByUserId, 'requestedByUserId', where);
  if (!isRedeliveryConsumerName(input.consumer)) {
    throw new TypeError(`${where}: consumer must be a consumer name such as domain.handler`);
  }
  if (!isValidDate(input.now)) throw new TypeError(`${where}: now must be a valid Date`);
  assertWindow(input.markerWindow, where);
  const stored = await tx.query<
    { recorded_at: Date | string; published_at: Date | string | null } & QueryRow
  >(READ_PUBLISHED_AT_SQL, [input.eventId]);
  const row = stored.rows[0];
  if (row === undefined) return Object.freeze({ outcome: 'event-not-found' });
  if (row.published_at === null) return Object.freeze({ outcome: 'not-published' });
  if (
    isPastRedeliveryDeadline(
      redeliveryAnchor(
        dateOf(row.recorded_at, 'recorded_at'),
        dateOf(row.published_at, 'published_at'),
      ),
      input.now,
      input.markerWindow,
    )
  ) {
    return Object.freeze({ outcome: 'expired' });
  }
  const inserted = await tx.query<StoredRedelivery>(INSERT_REDELIVERY_SQL, [
    input.eventId,
    input.consumer,
    input.requestedByUserId,
    input.now.toISOString(),
  ]);
  const created = inserted.rows[0];
  if (created === undefined) return Object.freeze({ outcome: 'pending' });
  return Object.freeze({ outcome: 'requested', redelivery: present(created) });
}

/** One request by id, or `null`. */
export async function readEventRedelivery(
  tx: Transaction,
  redeliveryId: string,
): Promise<EventRedelivery | null> {
  assertTransaction(tx, 'readEventRedelivery');
  assertUuid(redeliveryId, 'redeliveryId', 'readEventRedelivery');
  const result = await tx.query<StoredRedelivery>(READ_REDELIVERY_SQL, [redeliveryId]);
  const row = result.rows[0];
  return row === undefined ? null : present(row);
}

export interface PendingRedeliveriesPosition {
  readonly requestedAt: Date;
  readonly id: string;
}

const EPOCH = new Date(0);
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** The pending requests, oldest first, resuming after `after` (the last row of the previous page). */
export async function readPendingEventRedeliveries(
  tx: Transaction,
  options: { readonly limit: number; readonly after?: PendingRedeliveriesPosition },
): Promise<readonly EventRedelivery[]> {
  const where = 'readPendingEventRedeliveries';
  assertTransaction(tx, where);
  assertLimit(options.limit, where);
  const after = options.after;
  if (after !== undefined) {
    if (!isValidDate(after.requestedAt))
      throw new TypeError(`${where}: after.requestedAt must be a Date`);
    assertUuid(after.id, 'after.id', where);
  }
  const result = await tx.query<StoredRedelivery>(READ_PENDING_SQL, [
    (after?.requestedAt ?? EPOCH).toISOString(),
    after?.id ?? NIL_UUID,
    options.limit,
  ]);
  return Object.freeze(result.rows.map(present));
}

export interface EventRedeliveryCompletion {
  readonly redeliveryId: string;
  readonly status: EventRedeliveryOutcome;
  /** The stable code of a FAILED or REFUSED outcome; absent (null) for DELIVERED and ALREADY_APPLIED. */
  readonly outcomeCode: string | null;
  readonly completedAt: Date;
}

/**
 * Writes a request's outcome once; `true` when the request was still pending (a request another run
 * already finished is left as it is).
 */
export async function completeEventRedelivery(
  tx: Transaction,
  input: EventRedeliveryCompletion,
): Promise<boolean> {
  const where = 'completeEventRedelivery';
  assertTransaction(tx, where);
  assertUuid(input.redeliveryId, 'redeliveryId', where);
  const withCode = input.status === 'FAILED' || input.status === 'REFUSED';
  if (
    !(EVENT_REDELIVERY_STATUSES as readonly string[]).includes(input.status) ||
    input.status === ('REQUESTED' as string)
  ) {
    throw new TypeError(`${where}: status must be an outcome status`);
  }
  if (withCode ? !isErrorCode(input.outcomeCode) : input.outcomeCode !== null) {
    throw new TypeError(
      `${where}: FAILED and REFUSED take a stable error code, DELIVERED and ALREADY_APPLIED none`,
    );
  }
  if (!isValidDate(input.completedAt)) throw new TypeError(`${where}: completedAt must be a Date`);
  const result = await tx.query(COMPLETE_REDELIVERY_SQL, [
    input.redeliveryId,
    input.status,
    input.outcomeCode,
    input.completedAt.toISOString(),
  ]);
  return result.rowCount === 1;
}

/** A published outbox row: the stored envelope, ready to deliver, and its D-6 anchor. */
export interface PublishedEvent {
  readonly envelope: EventEnvelope;
  readonly publishedAt: Date;
  /** `LEAST(recorded_at, published_at)`: the earliest the event can have been applied (M-1). */
  readonly anchor: Date;
}

/** The stored envelope of a published row, or `null` when the row is gone or not published. */
export async function readPublishedEvent(
  tx: Transaction,
  eventId: string,
): Promise<PublishedEvent | null> {
  assertTransaction(tx, 'readPublishedEvent');
  assertUuid(eventId, 'eventId', 'readPublishedEvent');
  const result = await tx.query<
    { recorded_at: Date | string; published_at: Date | string } & QueryRow
  >(READ_PUBLISHED_EVENT_SQL, [eventId]);
  const row = result.rows[0];
  if (row === undefined) return null;
  const publishedAt = dateOf(row.published_at, 'published_at');
  return Object.freeze({
    envelope: envelopeFromRow(row as unknown as Parameters<typeof envelopeFromRow>[0]),
    publishedAt,
    anchor: redeliveryAnchor(dateOf(row.recorded_at, 'recorded_at'), publishedAt),
  });
}
