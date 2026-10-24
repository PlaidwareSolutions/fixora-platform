import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { type JsonValue, type Transaction, jsonParam } from '@fixora/platform-database';
import { type EventValidator, assertValidEvent } from '@fixora/platform-events';
import { getContext } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

export interface OutboxOptions {
  /** The validator of the loaded contracts: `createEventValidator(await loadEventContracts(...))`. */
  readonly validator: EventValidator;
  /** The clock of `recorded_at`; defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** The source of `event_id`; defaults to `randomUUID` of `node:crypto`. */
  readonly generateId?: () => string;
}

/**
 * One canonical event to record, as the producing domain's server-side state knows it. The
 * outbox adds `event_id`, `recorded_at`, `correlation_id` (from the current unit of work) and
 * `metadata`; it never reads an envelope field from anywhere else. Every key is required: an
 * absent market or direct cause is an explicit `null`.
 */
export interface OutboxEventInput {
  readonly event_type: string;
  readonly event_version: number;
  /** The producing domain directory; must equal the registry owner of the event. */
  readonly producer: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  /** When the business fact happened. */
  readonly occurred_at: Date;
  readonly actor_type: string;
  readonly actor_id: string;
  /** The market of a market-scoped event; `null` only without market context. */
  readonly market_id: string | null;
  /** The UUID of the command or event that directly caused this one, or `null` (Catalog 9). */
  readonly causation_id: string | null;
  /** The business facts, validated against the registered payload schema. */
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface Outbox {
  /**
   * Validates one event and inserts it into `platform.outbox_events` through `tx`, so it commits
   * or rolls back with the caller's state change. Returns the recorded envelope, frozen.
   */
  append(tx: Transaction, input: OutboxEventInput): Promise<EventEnvelope>;
}

/** The one write statement of this package; every value is a bind parameter. */
export const INSERT_OUTBOX_EVENT_SQL =
  'INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)';

const INPUT_KEYS: readonly (keyof OutboxEventInput)[] = Object.freeze([
  'event_type',
  'event_version',
  'producer',
  'aggregate_type',
  'aggregate_id',
  'occurred_at',
  'actor_type',
  'actor_id',
  'market_id',
  'causation_id',
  'payload',
]);

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

/** Canonical UUID text is lower case (RFC 9562); anything else is left for the validator. */
const canonical = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

/**
 * Reads every input key exactly once, so a getter cannot change a value between the checks and
 * the candidate. Refuses a missing or unknown key: nothing is silently dropped or defaulted.
 */
function readInput(input: unknown): Record<keyof OutboxEventInput, unknown> {
  if (!isPlainObject(input)) throw new TypeError('outbox.append: input must be a plain object');
  const keys = Object.keys(input);
  const unknown = keys.filter((key) => !(INPUT_KEYS as readonly string[]).includes(key));
  const missing = INPUT_KEYS.filter((key) => !keys.includes(key));
  if (unknown.length > 0 || missing.length > 0) {
    throw new TypeError(
      `outbox.append: input must have exactly the keys ${INPUT_KEYS.join(', ')}${
        unknown.length > 0 ? `; unknown: ${unknown.join(', ')}` : ''
      }${missing.length > 0 ? `; missing: ${missing.join(', ')}` : ''}`,
    );
  }
  const read = Object.fromEntries(INPUT_KEYS.map((key) => [key, input[key]])) as Record<
    keyof OutboxEventInput,
    unknown
  >;
  if (!isValidDate(read.occurred_at)) {
    throw new TypeError('outbox.append: occurred_at must be a valid Date');
  }
  return read;
}

/**
 * Creates the outbox of one process (FIX-EVT-002). It holds no `Database` and never opens,
 * commits or rolls back a transaction: each `append` writes in the transaction it is given.
 */
export function createOutbox(options: OutboxOptions): Outbox {
  if (!isRecord(options)) throw new TypeError('createOutbox: options must be an object');
  const { validator, now = () => new Date(), generateId = randomUUID } = options;
  if (!isRecord(validator) || typeof validator.validateEvent !== 'function') {
    throw new TypeError('createOutbox: validator must be an EventValidator');
  }
  if (typeof now !== 'function') throw new TypeError('createOutbox: now must be a function');
  if (typeof generateId !== 'function') {
    throw new TypeError('createOutbox: generateId must be a function');
  }

  /**
   * In order, and nothing is sent before the last step:
   * 1. `tx` and `input` are checked (`TypeError`);
   * 2. the current unit of work supplies `correlation_id`; outside one, `TypeError`: the outbox
   *    never mints a correlation;
   * 3. the envelope v1 candidate is built; identifiers are lower-cased and instants normalised to
   *    `toISOString()`, so the stored row reconstructs to exactly the returned envelope;
   * 4. `assertValidEvent` fails closed with `EVENT_CONTRACT_VIOLATION` for anything but a valid
   *    REGISTERED event of its registry owner (PENDING, unregistered, unknown version, wrong
   *    producer, invalid payload, non-UUID identifier);
   * 5. one parameterised insert of the validated, frozen copy through `tx`.
   *
   * Every failure throws; inside the caller's transaction callback it rolls the whole transaction
   * back, state change included. A database failure keeps its FIX-DATA-003 code. Nothing is logged.
   */
  const append = async (tx: Transaction, input: OutboxEventInput): Promise<EventEnvelope> => {
    if (!isTransaction(tx)) throw new TypeError('outbox.append: tx must be a Transaction');
    const fields = readInput(input);
    const context = getContext();
    if (context === undefined) {
      throw new TypeError(
        'outbox.append: no unit-of-work context; an outbox event needs the correlation of the request or job that caused it',
      );
    }
    const recordedAt: unknown = now();
    if (!isValidDate(recordedAt))
      throw new TypeError('outbox.append: now() must return a valid Date');
    const occurredAt = fields.occurred_at as Date;

    const candidate = {
      event_id: canonical(generateId()),
      event_type: fields.event_type,
      event_version: fields.event_version,
      aggregate_type: fields.aggregate_type,
      aggregate_id: canonical(fields.aggregate_id),
      occurred_at: occurredAt.toISOString(),
      recorded_at: recordedAt.toISOString(),
      actor_type: fields.actor_type,
      actor_id: canonical(fields.actor_id),
      market_id: canonical(fields.market_id),
      correlation_id: canonical(context.correlation_id),
      causation_id: canonical(fields.causation_id),
      payload: fields.payload,
      metadata: {
        producer: fields.producer,
        schema: `${String(fields.event_type)}.v${String(fields.event_version)}`,
      },
    };
    // The validated event is a frozen deep copy; nothing below reads `input` again.
    const event = assertValidEvent(validator, candidate);

    const result = await tx.query(INSERT_OUTBOX_EVENT_SQL, [
      event.event_id,
      event.event_type,
      event.event_version,
      event.aggregate_type,
      event.aggregate_id,
      jsonParam(event.payload as JsonValue),
      jsonParam(event.metadata as unknown as JsonValue),
      event.occurred_at,
      event.recorded_at,
      event.correlation_id,
      event.causation_id,
      event.market_id,
      event.actor_type,
      event.actor_id,
    ]);
    if (result.rowCount !== 1) {
      throw new Error('outbox.append: the insert did not record exactly one row');
    }
    return event;
  };

  return Object.freeze({ append });
}
