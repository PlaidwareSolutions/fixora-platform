import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  READ_NEWEST_RECORDED_EVENT_OF_TYPES_SQL,
  READ_RECORDED_EVENTS_OF_TYPES_SQL,
} from './dispatch-sql.js';
import { assertLimit, assertTransaction, isValidDate } from './failures.js';

/*
 * The replay read of recorded events (FIX-INT-004 plan D-6): what a projection rebuild re-applies.
 * It reads the outbox rows the platform still holds (delivered rows expire 30 days after delivery,
 * FD-14 statement 8), in source order: the instant to the millisecond (a JavaScript `Date` carries
 * no more), then the event id. A row is read whether or not the dispatcher has published it yet.
 * Nothing of the payload, the actor or the metadata leaves this read, and it changes no row.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENT_TYPE = /^fixora\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const EPOCH = new Date(0);
/** The most event types one read may name: a bound on the statement, not a business value. */
export const RECORDED_EVENT_TYPES_LIMIT = 64;

/** A recorded event by reference: its type, its instant (to the millisecond) and its market. */
export interface RecordedEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: Date;
  readonly marketId: string | null;
}

/** A position in source order; a read resumes after it. */
export interface RecordedEventPosition {
  readonly occurredAt: Date;
  readonly eventId: string;
}

interface RecordedRow extends QueryRow {
  readonly id: string;
  readonly event_type: string;
  readonly occurred_at: Date | string;
  readonly market_id: string | null;
}

function assertEventTypes(value: unknown, where: string): asserts value is readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > RECORDED_EVENT_TYPES_LIMIT ||
    !value.every((type) => typeof type === 'string' && EVENT_TYPE.test(type))
  ) {
    throw new TypeError(
      `${where}: eventTypes must be 1 to ${String(RECORDED_EVENT_TYPES_LIMIT)} fixora.<domain>.<fact> event types`,
    );
  }
}

function instantOf(value: unknown, where: string): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!isValidDate(date)) throw new TypeError(`${where}: occurred_at is not a timestamp`);
  return date;
}

/**
 * The recorded events of `eventTypes` after `after` (omitted: from the start), in source order, at
 * most `limit`.
 */
export async function readRecordedEventsOfTypes(
  tx: Transaction,
  options: {
    readonly eventTypes: readonly string[];
    readonly after?: RecordedEventPosition;
    readonly limit: number;
  },
): Promise<readonly RecordedEvent[]> {
  const where = 'readRecordedEventsOfTypes';
  assertTransaction(tx, where);
  assertEventTypes(options.eventTypes, where);
  assertLimit(options.limit, where);
  const after = options.after;
  if (after !== undefined && (!isValidDate(after.occurredAt) || !UUID.test(after.eventId))) {
    throw new TypeError(`${where}: after must hold a valid Date and a lower-case uuid`);
  }
  const result = await tx.query<RecordedRow>(READ_RECORDED_EVENTS_OF_TYPES_SQL, [
    [...options.eventTypes],
    (after?.occurredAt ?? EPOCH).toISOString(),
    after?.eventId ?? NIL_UUID,
    options.limit,
  ]);
  return Object.freeze(
    result.rows.map((row) =>
      Object.freeze({
        eventId: row.id,
        eventType: row.event_type,
        occurredAt: instantOf(row.occurred_at, where),
        marketId: row.market_id,
      }),
    ),
  );
}

/** The newest recorded event of `eventTypes` in source order, or `undefined` when there is none. */
export async function readNewestRecordedEventOfTypes(
  tx: Transaction,
  options: { readonly eventTypes: readonly string[] },
): Promise<RecordedEventPosition | undefined> {
  const where = 'readNewestRecordedEventOfTypes';
  assertTransaction(tx, where);
  assertEventTypes(options.eventTypes, where);
  const row = (
    await tx.query<QueryRow & { readonly id: string; readonly occurred_at: Date | string }>(
      READ_NEWEST_RECORDED_EVENT_OF_TYPES_SQL,
      [[...options.eventTypes]],
    )
  ).rows[0];
  return row === undefined
    ? undefined
    : Object.freeze({ eventId: row.id, occurredAt: instantOf(row.occurred_at, where) });
}
