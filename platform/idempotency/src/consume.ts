import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { CONSUMER_MARKER_WINDOW } from './retention.js';
import {
  CLAIM_PROCESSED_EVENT_SQL,
  CONSUMER_OPERATION_PREFIX,
  RELEASE_PROCESSED_EVENT_SQL,
  SELECT_PROCESSED_EVENTS_SQL,
  SELECT_PROCESSED_EVENT_SQL,
} from './sql.js';

/** Anything carrying the envelope's `event_id`: the envelope itself, or a reader's row. */
export type ProcessedEvent = Pick<EventEnvelope, 'event_id'>;

export interface ConsumeOnceInput {
  /** The stable consumer name, `<domain>.<handler>` (at least one dot); its processed events are its own namespace. */
  readonly consumer: string;
  readonly event: ProcessedEvent;
}

/** The consumer's effects, run in the caller's transaction on a first delivery only. */
export type ConsumerHandler<T> = (tx: Transaction) => Promise<T>;

export type ConsumeOutcome<T> =
  { readonly outcome: 'applied'; readonly result: T } | { readonly outcome: 'duplicate' };

/**
 * `<domain>.<handler>` in lower case: at least two dot-separated segments, each starting with a
 * letter and continuing with letters, digits, `_` or `-`; at most 100 characters. A single segment
 * is refused so two domains' handlers can never share one namespace by accident.
 */
export const CONSUMER_NAME_PATTERN = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/;
export const MAX_CONSUMER_NAME_LENGTH = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isConsumerName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_CONSUMER_NAME_LENGTH &&
    CONSUMER_NAME_PATTERN.test(value)
  );
}

/** The `operation` a consumer's markers are stored under. */
export function consumerOperation(consumer: string): string {
  if (!isConsumerName(consumer)) {
    throw new TypeError('consumerOperation: consumer must be a name such as domain.handler');
  }
  return `${CONSUMER_OPERATION_PREFIX}${consumer}`;
}

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

const DUPLICATE: ConsumeOutcome<never> = Object.freeze({ outcome: 'duplicate' });

/**
 * Applies a delivered event exactly once per consumer (FIX-EVT-004, AC-01). In the caller's
 * transaction it records the event as processed for this consumer; if the record is new the
 * handler runs in the same transaction and its result is returned as `applied`; if the record
 * already exists nothing runs and the outcome is `duplicate`. The marker and the effects commit or
 * roll back together. A handler that throws has its marker released again before the error
 * propagates, so even a caller that swallows the error and commits stores no false `completed`, and
 * at-least-once delivery retries the event (after a failed statement the transaction is aborted and
 * cannot be committed anyway). A concurrent duplicate waits for the first transaction and then finds
 * the marker, or proceeds if that transaction rolled back or released it. Programming errors are `TypeError`s
 * before any statement; database failures keep the FIX-DATA-003 codes; the handler's errors pass
 * through unchanged. No log line. In-transaction effects only: an external side effect needs a
 * claim-then-complete protocol this foundation does not define (decision D4).
 */
export async function consumeOnce<T>(
  tx: Transaction,
  input: ConsumeOnceInput,
  handle: ConsumerHandler<T>,
): Promise<ConsumeOutcome<T>> {
  if (!isTransaction(tx)) {
    throw new TypeError(
      'consumeOnce: tx must be the Transaction of the consumer (an object with query)',
    );
  }
  if (!isRecord(input) || !isConsumerName(input.consumer)) {
    throw new TypeError(
      `consumeOnce: input.consumer must be a name such as domain.handler (lower case, at most ${String(MAX_CONSUMER_NAME_LENGTH)} characters)`,
    );
  }
  const eventId = isRecord(input.event) ? input.event.event_id : undefined;
  if (typeof eventId !== 'string' || !UUID.test(eventId)) {
    throw new TypeError('consumeOnce: input.event.event_id must be a UUID string');
  }
  if (typeof handle !== 'function') {
    throw new TypeError('consumeOnce: handle must be a function of the transaction');
  }
  const operation = consumerOperation(input.consumer);
  const key = eventId.toLowerCase();
  const claimed = await tx.query(CLAIM_PROCESSED_EVENT_SQL, [
    operation,
    key,
    CONSUMER_MARKER_WINDOW?.years ?? null,
    CONSUMER_MARKER_WINDOW?.days ?? null,
  ]);
  if (claimed.rowCount === 0) return DUPLICATE;
  if (claimed.rowCount !== 1) {
    throw new Error(
      `consumeOnce: the processed-event insert affected ${String(claimed.rowCount)} rows, not 0 or 1`,
    );
  }
  let result: T;
  try {
    result = await handle(tx);
  } catch (error) {
    // Release the marker before the error propagates: a caller that swallows the error and commits
    // then stores no false 'completed'. After a failed statement the transaction is aborted and the
    // release fails too, which is fine: that transaction cannot be committed (FIX-DATA-003).
    await tx.query(RELEASE_PROCESSED_EVENT_SQL, [operation, key]).catch(() => undefined);
    throw error;
  }
  return Object.freeze({ outcome: 'applied', result });
}

/**
 * An event consumer (FIX-ID-004 decision D8): what a domain declares and the worker's consumer
 * runner runs under `consumeOnce`, in a transaction of its own continued from the event's
 * correlation. The handler receives the envelope only after the runner validated it against the
 * registered contract (ADR-0011 E1), and only for a version it lists; its effects stay inside the
 * transaction (no external side effect: decision D4 of FIX-EVT-004).
 */
export interface EventConsumer {
  /** The stable consumer name, `<domain>.<handler>` (the marker operation `event-consumer:<name>`). */
  readonly name: string;
  /** The machine event type it consumes, for example `fixora.home_intelligence.property_created`. */
  readonly eventType: string;
  /** The payload versions it reads; any other version is counted and recorded, never applied. */
  readonly versions: readonly number[];
  /**
   * Applies the event in the consumer's transaction and names what it did: `applied` (its effects),
   * `held` (a hold keeps it from acting; nothing written) or `skipped` (nothing to do, for example
   * an access grant that already exists). The runner logs it as the line's `outcome`.
   */
  handle(tx: Transaction, event: EventEnvelope): Promise<ConsumerEffect>;
}

/** What a consumer's handler reports (FIX-ID-004 D15). */
export type ConsumerEffect = 'applied' | 'held' | 'skipped';

/** A frozen consumer declaration, or a `TypeError` naming the rule it breaks. */
export function defineEventConsumer(consumer: EventConsumer): EventConsumer {
  if (!isRecord(consumer) || !isConsumerName(consumer.name)) {
    throw new TypeError('defineEventConsumer: name must be a consumer name such as domain.handler');
  }
  if (
    typeof consumer.eventType !== 'string' ||
    !/^fixora\.[a-z_]+\.[a-z_]+$/.test(consumer.eventType)
  ) {
    throw new TypeError('defineEventConsumer: eventType must be a machine event type');
  }
  const versions: readonly unknown[] = Array.isArray(consumer.versions) ? consumer.versions : [];
  if (
    versions.length === 0 ||
    !versions.every(
      (version) => typeof version === 'number' && Number.isSafeInteger(version) && version >= 1,
    )
  ) {
    throw new TypeError('defineEventConsumer: versions must list positive integers');
  }
  if (typeof consumer.handle !== 'function') {
    throw new TypeError('defineEventConsumer: handle must be a function');
  }
  return Object.freeze({
    name: consumer.name,
    eventType: consumer.eventType,
    versions: Object.freeze([...versions] as number[]),
    handle: consumer.handle.bind(consumer),
  });
}

/**
 * Whether `consumer` has applied `event` (its marker exists), read in the caller's transaction with
 * no lock (FIX-ID-004 D8): the consumer runner records an exhausted job only for the consumers that
 * have not, when BullMQ's stall limit failed the job before any consumer ran.
 */
export async function isEventProcessed(tx: Transaction, input: ConsumeOnceInput): Promise<boolean> {
  if (!isTransaction(tx)) throw new TypeError('isEventProcessed: tx must be a Transaction');
  if (!isRecord(input) || !isConsumerName(input.consumer)) {
    throw new TypeError('isEventProcessed: input.consumer must be a consumer name');
  }
  const eventId = isRecord(input.event) ? input.event.event_id : undefined;
  if (typeof eventId !== 'string' || !UUID.test(eventId)) {
    throw new TypeError('isEventProcessed: input.event.event_id must be a UUID string');
  }
  const found = await tx.query(SELECT_PROCESSED_EVENT_SQL, [
    consumerOperation(input.consumer),
    eventId.toLowerCase(),
  ]);
  return found.rows.length > 0;
}

/**
 * Which consumers have applied which events (FIX-EVT-003B), in one read with no lock: the set of
 * `${consumer}|${event_id}` keys (event id lower case) that have a marker. Used by the worker's
 * redispatch sweep to find the consumers that have not applied an event; a marker is the only
 * record that a consumer did.
 */
export async function readProcessedEvents(
  tx: Transaction,
  input: { readonly consumers: readonly string[]; readonly eventIds: readonly string[] },
): Promise<ReadonlySet<string>> {
  if (!isTransaction(tx)) throw new TypeError('readProcessedEvents: tx must be a Transaction');
  if (input.consumers.length === 0 || input.eventIds.length === 0) return new Set();
  const byOperation = new Map(input.consumers.map((c) => [consumerOperation(c), c]));
  const ids = input.eventIds.map((id) => {
    if (!UUID.test(id)) throw new TypeError('readProcessedEvents: event ids must be UUID strings');
    return id.toLowerCase();
  });
  const found = await tx.query<{ operation: string; idempotency_key: string }>(
    SELECT_PROCESSED_EVENTS_SQL,
    [[...byOperation.keys()], ids],
  );
  return new Set(
    found.rows.flatMap((row) => {
      const consumer = byOperation.get(row.operation);
      return consumer === undefined ? [] : [`${consumer}|${row.idempotency_key}`];
    }),
  );
}
