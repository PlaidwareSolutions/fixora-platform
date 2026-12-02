import type { EventEnvelope } from '@fixora/event-types';

import { isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';

/**
 * Reading a consumed envelope (FIX-INT-004): a consumer takes only the fields it names, and a field
 * that is absent or malformed is the producer's contract fault (a `TypeError`: the runner records
 * the failure and nothing is written). No message carries a value of the payload.
 */

const lower = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

export function fieldsOf(
  event: EventEnvelope,
  consumer: string,
  fields: readonly string[],
): Readonly<Record<string, unknown>> {
  const payload: unknown = event.payload;
  if (!isRecord(payload) || fields.some((field) => payload[field] === undefined)) {
    throw new TypeError(`${consumer}: the payload lacks a required field`);
  }
  return payload;
}

export function uuidOf(
  payload: Readonly<Record<string, unknown>>,
  field: string,
  consumer: string,
): string {
  const id = lower(payload[field]);
  if (!isUuid(id)) throw new TypeError(`${consumer}: ${field} is not a uuid`);
  return id;
}

/** A nullable reference: `null` stays `null`. */
export function optionalUuidOf(
  payload: Readonly<Record<string, unknown>>,
  field: string,
  consumer: string,
): string | null {
  return payload[field] === null ? null : uuidOf(payload, field, consumer);
}

export function dateOf(value: unknown, consumer: string): Date {
  const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (!isDate(date)) throw new TypeError(`${consumer}: an instant is invalid`);
  return date;
}

export function generationOf(value: unknown, consumer: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${consumer}: the generation is invalid`);
  }
  return value;
}

/** The envelope's own reference and instant, as every derived row names them (invariant 2). */
export function sourceOf(
  event: EventEnvelope,
  consumer: string,
): { readonly eventId: string; readonly occurredAt: Date; readonly marketId: string | null } {
  const eventId = lower(event.event_id);
  if (!isUuid(eventId)) throw new TypeError(`${consumer}: the event id is not a uuid`);
  const marketId = event.market_id === null ? null : lower(event.market_id);
  if (marketId !== null && !isUuid(marketId)) {
    throw new TypeError(`${consumer}: the market id is not a uuid`);
  }
  return Object.freeze({ eventId, occurredAt: dateOf(event.occurred_at, consumer), marketId });
}
