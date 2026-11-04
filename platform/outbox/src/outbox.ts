import { randomUUID } from 'node:crypto';

import type { ActorType, EventEnvelope } from '@fixora/event-types';
import {
  type JsonValue,
  type QueryParam,
  type Transaction,
  jsonParam,
} from '@fixora/platform-database';
import {
  type EventContracts,
  type SystemActorRegistry,
  assertValidEvent,
} from '@fixora/platform-events';
import { getContext } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import { isTransaction } from './guards.js';
import { INSERT_OUTBOX_EVENT_SQL } from './sql.js';

export interface OutboxOptions {
  /** The loaded event contracts (`loadEventContracts` of `@fixora/platform-events`). */
  readonly contracts: EventContracts;
  /** The clock for `recorded_at`; the system clock by default. */
  readonly now?: () => Date;
  /** The `event_id` source; `node:crypto` `randomUUID` by default. Must return a UUID string. */
  readonly generateId?: () => string;
  /**
   * Test-only (FIX-ID-004): a system-actor registry replacing `SYSTEM_ACTORS` for the actor rule, as
   * `recordAuditEvent` takes one, so a suite's fixture system actor can append. Production
   * compositions never pass it.
   */
  readonly registry?: SystemActorRegistry;
}

/**
 * What the owning operation supplies (FIX-EVT-002, decision D4). Exactly these eleven keys, so a
 * misspelt or extra field (`metadata`, `actor`, `event_id`) is refused rather than silently dropped.
 * The outbox mints `event_id` and `recorded_at`, takes `correlation_id` from the current unit of
 * work and builds `metadata` from `producer`.
 */
export interface OutboxEventInput {
  readonly event_type: string;
  readonly event_version: number;
  /** The producing domain directory; must equal the registry owner of the event type. */
  readonly producer: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  /** When the fact happened; stored as RFC 3339 UTC with millisecond precision. */
  readonly occurred_at: Date;
  /**
   * ADR-0012 R2 to R5 (FIX-ID-001): `user` with the internal User id, `system` with a registered
   * system actor's id, `anonymous` with the registry's anonymous entry. Checked with the envelope.
   */
  readonly actor_type: ActorType;
  readonly actor_id: string;
  readonly market_id: string | null;
  /**
   * The direct cause's identifier, or `null` when not known (Catalog section 9). When the unit of
   * work names a causation (`continueCorrelation`), `null` takes that value and a different
   * identifier is refused: the row and the context never disagree.
   */
  readonly causation_id: string | null;
  /** The registered payload: JSON values only (`null`, never `undefined`). */
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface Outbox {
  /**
   * Validates and appends one event in the caller's transaction. Returns the validated, frozen
   * envelope exactly as stored. Throws a `TypeError` for a programming error before any statement
   * is sent, `EVENT_CONTRACT_VIOLATION` (FIX-EVT-001) for an event the contracts refuse, and the
   * FIX-DATA-003 database errors unchanged; any of them inside the caller's transaction callback
   * rolls the whole transaction back, state change included.
   */
  append(tx: Transaction, input: OutboxEventInput): Promise<EventEnvelope>;
}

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

/** Identifier fields stored as `uuid`, lower-cased before validation so the row equals the envelope. */
const UUID_FIELDS = [
  'aggregate_id',
  'actor_id',
  'market_id',
  'correlation_id',
  'causation_id',
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

/** RFC 3339 UTC with millisecond precision, from the instant alone: a subclass cannot change the form. */
function utcInstant(value: Date): string {
  return new Date(value.getTime()).toISOString();
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

function lowerIfString(value: unknown): unknown {
  return typeof value === 'string' ? value.toLowerCase() : value;
}

/** The unit of work's causation wins a `null`; anything else must be the same identifier. */
function resolveCausation(fromInput: unknown, fromContext: string | undefined): unknown {
  if (fromContext === undefined) return fromInput;
  if (fromInput === null) return fromContext;
  if (typeof fromInput === 'string' && fromInput.toLowerCase() === fromContext.toLowerCase()) {
    return fromInput;
  }
  throw new TypeError(
    'append: input.causation_id differs from the causation of the unit of work; pass null to take the context value',
  );
}

/**
 * Creates the outbox writer bound to the loaded contracts. Frozen; a misconfiguration is a
 * `TypeError`. The writer holds no database handle and never opens, commits or rolls back a
 * transaction: it writes only in the one it is given (Data Architecture section 11).
 */
export function createOutbox(options: OutboxOptions): Outbox {
  if (
    !isRecord(options) ||
    !isRecord(options.contracts) ||
    typeof options.contracts.validateEnvelope !== 'function' ||
    !(options.contracts.byType instanceof Map)
  ) {
    throw new TypeError('createOutbox: options.contracts must be loaded event contracts');
  }
  if (options.now !== undefined && typeof options.now !== 'function') {
    throw new TypeError('createOutbox: options.now must be a function returning a Date');
  }
  if (options.generateId !== undefined && typeof options.generateId !== 'function') {
    throw new TypeError(
      'createOutbox: options.generateId must be a function returning a UUID string',
    );
  }
  const { contracts } = options;
  const now = options.now ?? (() => new Date());
  const generateId = options.generateId ?? randomUUID;
  if (options.registry !== undefined && !isRecord(options.registry)) {
    throw new TypeError('createOutbox: options.registry must be a system-actor registry');
  }
  const validation = options.registry === undefined ? {} : { registry: options.registry };

  const outbox: Outbox = {
    async append(tx, input) {
      if (!isTransaction(tx)) {
        throw new TypeError(
          'append: tx must be the Transaction of the caller (an object with query)',
        );
      }
      if (!isRecord(input) || !hasExactKeys(input, INPUT_KEYS)) {
        throw new TypeError(`append: input must have exactly the keys ${INPUT_KEYS.join(', ')}`);
      }
      // Every field is read exactly once, here; the locals are what is validated and stored.
      const {
        event_type: eventType,
        event_version: eventVersion,
        producer,
        aggregate_type: aggregateType,
        aggregate_id: aggregateId,
        occurred_at: occurredAt,
        actor_type: actorType,
        actor_id: actorId,
        market_id: marketId,
        causation_id: causationFromInput,
        payload,
      } = input;
      if (typeof eventType !== 'string' || typeof eventVersion !== 'number') {
        throw new TypeError(
          'append: input.event_type must be a string and input.event_version a number',
        );
      }
      if (!isValidDate(occurredAt)) {
        throw new TypeError('append: input.occurred_at must be a valid Date');
      }
      if (!isRecord(payload)) throw new TypeError('append: input.payload must be an object');
      // A non-JSON value (undefined, Date, bigint, a cycle) is a programming error named by its
      // path, whatever the payload schema allows; refused here so the error class never depends on
      // the schema. The validated copy is serialised again below; that result is what is stored.
      jsonParam(payload as unknown as JsonValue);
      const context = getContext();
      if (context === undefined) {
        throw new TypeError(
          'append: an outbox event needs the correlation of the request or job that caused it; call inside runWithContext',
        );
      }
      const causationId = resolveCausation(causationFromInput, context.causation_id);
      const recordedAt = now();
      if (!isValidDate(recordedAt)) throw new TypeError('append: now() must return a valid Date');
      const eventId = generateId();
      if (typeof eventId !== 'string' || !UUID.test(eventId)) {
        throw new TypeError('append: generateId() must return a UUID string');
      }
      const candidate: Record<string, unknown> = {
        event_id: eventId.toLowerCase(),
        event_type: eventType,
        event_version: eventVersion,
        aggregate_type: aggregateType,
        aggregate_id: aggregateId,
        occurred_at: utcInstant(occurredAt),
        recorded_at: utcInstant(recordedAt),
        actor_type: actorType,
        actor_id: actorId,
        market_id: marketId,
        correlation_id: context.correlation_id,
        causation_id: causationId,
        payload,
        metadata: { producer, schema: `${eventType}.v${String(eventVersion)}` },
      };
      for (const field of UUID_FIELDS) candidate[field] = lowerIfString(candidate[field]);
      // Envelope v1, an ADR-0012 actor, a registered type and version, producer equals owner,
      // payload schema: anything else throws EVENT_CONTRACT_VIOLATION here, before any statement
      // (FIX-EVT-001, FIX-ID-001).
      const event = assertValidEvent(contracts, candidate, validation);
      const params: readonly QueryParam[] = [
        event.event_id,
        event.event_type,
        event.event_version,
        event.aggregate_type,
        event.aggregate_id,
        jsonParam(event.payload as unknown as JsonValue),
        jsonParam(event.metadata as unknown as JsonValue),
        event.occurred_at,
        event.recorded_at,
        event.correlation_id,
        event.causation_id,
        event.market_id,
        event.actor_type,
        event.actor_id,
      ];
      const result = await tx.query(INSERT_OUTBOX_EVENT_SQL, params);
      if (result.rowCount !== 1) {
        throw new Error(
          `append: the outbox insert affected ${String(result.rowCount)} rows, not 1`,
        );
      }
      return event;
    },
  };
  return Object.freeze(outbox);
}
