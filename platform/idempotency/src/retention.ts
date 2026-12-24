import type { QueryRow, Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import {
  MAX_RETENTION_BATCH_SIZE,
  RETENTION_EXPIRY_ACTOR_KEY,
  type RetentionExpireInput,
  RETENTION_CLASSES,
  type RetentionOperation,
  type RetentionOverdueInput,
  type RetentionRegistry,
  type WindowParams,
  windowParams,
} from '@fixora/platform-retention';
import { isRecord } from '@fixora/shared-types';

import {
  EXPIRE_CONSUMER_MARKERS_SQL,
  EXPIRE_HTTP_LEGACY_SQL,
  EXPIRE_HTTP_STAMPED_SQL,
  EXPIRE_WEBHOOK_RECEIPTS_SQL,
  OLDEST_CONSUMER_MARKER_OVERDUE_SQL,
  OLDEST_HTTP_OVERDUE_SQL,
  OLDEST_WEBHOOK_RECEIPT_OVERDUE_SQL,
} from './sql.js';

/** The retention class of HTTP idempotency records (FIX-DATA-007 registry). */
export const HTTP_IDEMPOTENCY_CLASS_ID = 'http-idempotency-key';

/**
 * The bind parameters of the HTTP window in a registry (decision D5), or `null` while the class is
 * deferred. Deferring the class is the requirement's Ops Fallback for stopping its expiry, a reviewed
 * registry change, so it must not stop the package from loading: with `null` the claim stamps no
 * `expires_at` and `runIdempotent` treats no record as expired, so no record expires at request time
 * either. A registry without the class at all is a programming error (`TypeError`).
 */
export function httpRecordWindow(
  registry: RetentionRegistry = RETENTION_CLASSES,
): WindowParams | null {
  const entry = registry.find((candidate) => candidate.id === HTTP_IDEMPOTENCY_CLASS_ID);
  if (entry === undefined) {
    throw new TypeError(
      `httpRecordWindow: the registry holds no class ${HTTP_IDEMPOTENCY_CLASS_ID}`,
    );
  }
  return entry.status === 'active' ? windowParams(entry.window) : null;
}

/** The retention class of consumer markers (FIX-DATA-007 registry; activated by FIX-ID-004 D13). */
export const CONSUMER_MARKER_CLASS_ID = 'consumer-dedupe-marker';

/**
 * The bind parameters of the consumer-marker window in a registry, or `null` while the class is
 * deferred: `consumeOnce` then stamps no `expires_at` and nothing expires (FIX-ID-004 D13). A
 * registry without the class is a programming error.
 */
export function consumerMarkerWindow(
  registry: RetentionRegistry = RETENTION_CLASSES,
): WindowParams | null {
  const entry = registry.find((candidate) => candidate.id === CONSUMER_MARKER_CLASS_ID);
  if (entry === undefined) {
    throw new TypeError(
      `consumerMarkerWindow: the registry holds no class ${CONSUMER_MARKER_CLASS_ID}`,
    );
  }
  return entry.status === 'active' ? windowParams(entry.window) : null;
}

/** The retention class of payment webhook receipts (FIX-DATA-007 registry; activated by G-COM-006-2). */
export const WEBHOOK_RECEIPT_CLASS_ID = 'webhook-receipt-marker';

/**
 * The bind parameters of the payment-receipt window in a registry, or `null` while the class is
 * deferred: `receiveOnce` then stamps no `expires_at` and nothing expires. A registry without the
 * class is a programming error.
 */
export function webhookReceiptWindow(
  registry: RetentionRegistry = RETENTION_CLASSES,
): WindowParams | null {
  const entry = registry.find((candidate) => candidate.id === WEBHOOK_RECEIPT_CLASS_ID);
  if (entry === undefined) {
    throw new TypeError(
      `webhookReceiptWindow: the registry holds no class ${WEBHOOK_RECEIPT_CLASS_ID}`,
    );
  }
  return entry.status === 'active' ? windowParams(entry.window) : null;
}

/** The payment-receipt window read once from the registry, or `null` while the class is deferred. */
export const WEBHOOK_RECEIPT_WINDOW: WindowParams | null = webhookReceiptWindow(RETENTION_CLASSES);

/** The consumer-marker window read once from the registry, or `null` while the class is deferred. */
export const CONSUMER_MARKER_WINDOW: WindowParams | null = consumerMarkerWindow(RETENTION_CLASSES);

/**
 * The HTTP window read once from the registry, the only place the 30 days exist (decision D5), or
 * `null` while the class is deferred. Internal.
 */
export const HTTP_RECORD_WINDOW: WindowParams | null = httpRecordWindow(RETENTION_CLASSES);

const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

/**
 * ADR-0012 ("the operation names the system actors that may invoke it"; FIX-DATA-007 D4): only the
 * registered system actor `retention-expiry` may expire records. A `user`, the `anonymous` actor,
 * an unregistered id and any other registered system actor are refused with a `TypeError` naming the
 * rule, never the value. Built only on the exports of `@fixora/platform-events`.
 */
export function assertRetentionActor(
  actor: unknown,
  where: string,
  registry: SystemActorRegistry = SYSTEM_ACTORS,
): void {
  const candidate = isRecord(actor) ? actor : {};
  const violation = actorViolation(candidate.type, candidate.id, registry);
  const allowed = registry.entries.some((entry) => entry.key === RETENTION_EXPIRY_ACTOR_KEY);
  if (
    violation !== undefined ||
    candidate.type !== 'system' ||
    !allowed ||
    typeof candidate.id !== 'string' ||
    candidate.id.toLowerCase() !== systemActorId(RETENTION_EXPIRY_ACTOR_KEY, registry).toLowerCase()
  ) {
    throw new TypeError(
      `${where}: actor must be the system actor ${RETENTION_EXPIRY_ACTOR_KEY} (ADR-0012; FIX-DATA-007)`,
    );
  }
}

function assertTimes(input: unknown, where: string): asserts input is RetentionOverdueInput {
  if (!isRecord(input) || !isDate(input.asOf) || !isDate(input.cutoff)) {
    throw new TypeError(`${where}: asOf and cutoff must be valid Dates`);
  }
  if (input.cutoff.getTime() > input.asOf.getTime()) {
    throw new TypeError(`${where}: cutoff must not be later than asOf`);
  }
}

function assertTransaction(tx: unknown, where: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${where}: tx must be a Transaction`);
  }
}

interface OverdueRow extends QueryRow {
  readonly stamped: Date | null;
  readonly legacy: Date | null;
}

export interface HttpIdempotencyRetentionOptions {
  /** The system-actor registry the actor is checked against; the real one by default (tests only). */
  readonly registry?: SystemActorRegistry;
}

/**
 * The expiry operation of `http-idempotency-key` (FIX-DATA-007 D4, D5). `expire` deletes, within one
 * batch, `http:` records past their `expires_at` first and then records written before FIX-DATA-007
 * whose creation is at or before the cutoff; consumer and webhook markers are never touched.
 */
export function createHttpIdempotencyRetention(
  options: HttpIdempotencyRetentionOptions = {},
): RetentionOperation {
  const registry = options.registry ?? SYSTEM_ACTORS;
  return Object.freeze({
    async expire(tx: Transaction, input: RetentionExpireInput) {
      const where = 'HTTP_IDEMPOTENCY_RETENTION.expire';
      assertRetentionActor(isRecord(input) ? input.actor : undefined, where, registry);
      assertTransaction(tx, where);
      assertTimes(input, where);
      const { batchSize } = input;
      if (
        !Number.isSafeInteger(batchSize) ||
        batchSize < 1 ||
        batchSize > MAX_RETENTION_BATCH_SIZE
      ) {
        throw new TypeError(
          `${where}: batchSize must be an integer from 1 to ${String(MAX_RETENTION_BATCH_SIZE)}`,
        );
      }
      const stamped = await tx.query(EXPIRE_HTTP_STAMPED_SQL, [
        input.asOf.toISOString(),
        batchSize,
      ]);
      let deleted = stamped.rowCount;
      if (deleted < batchSize) {
        const legacy = await tx.query(EXPIRE_HTTP_LEGACY_SQL, [
          input.cutoff.toISOString(),
          batchSize - deleted,
        ]);
        deleted += legacy.rowCount;
      }
      return Object.freeze({ deleted });
    },
    async oldestOverdue(tx: Transaction, input: RetentionOverdueInput) {
      const where = 'HTTP_IDEMPOTENCY_RETENTION.oldestOverdue';
      assertTransaction(tx, where);
      assertTimes(input, where);
      const result = await tx.query<OverdueRow>(OLDEST_HTTP_OVERDUE_SQL, [
        input.asOf.toISOString(),
        input.cutoff.toISOString(),
      ]);
      const row = result.rows[0];
      // a legacy record became due one window after its creation: asOf - cutoff later
      const due = [
        row?.stamped?.getTime(),
        row?.legacy === null || row?.legacy === undefined
          ? undefined
          : row.legacy.getTime() + (input.asOf.getTime() - input.cutoff.getTime()),
      ].filter((time): time is number => time !== undefined);
      return due.length === 0 ? null : new Date(Math.min(...due));
    },
  });
}

/** The expiry operation of a class whose markers are all stamped with `expires_at` when they are written. */
function createStampedMarkerRetention(
  name: string,
  statements: { readonly expire: string; readonly oldestOverdue: string },
  options: HttpIdempotencyRetentionOptions,
): RetentionOperation {
  const registry = options.registry ?? SYSTEM_ACTORS;
  return Object.freeze({
    async expire(tx: Transaction, input: RetentionExpireInput) {
      const where = `${name}.expire`;
      assertRetentionActor(isRecord(input) ? input.actor : undefined, where, registry);
      assertTransaction(tx, where);
      assertTimes(input, where);
      const { batchSize } = input;
      if (
        !Number.isSafeInteger(batchSize) ||
        batchSize < 1 ||
        batchSize > MAX_RETENTION_BATCH_SIZE
      ) {
        throw new TypeError(
          `${where}: batchSize must be an integer from 1 to ${String(MAX_RETENTION_BATCH_SIZE)}`,
        );
      }
      const deleted = await tx.query(statements.expire, [input.asOf.toISOString(), batchSize]);
      return Object.freeze({ deleted: deleted.rowCount });
    },
    async oldestOverdue(tx: Transaction, input: RetentionOverdueInput) {
      const where = `${name}.oldestOverdue`;
      assertTransaction(tx, where);
      assertTimes(input, where);
      const result = await tx.query<{ stamped: Date | null }>(statements.oldestOverdue, [
        input.asOf.toISOString(),
      ]);
      return result.rows[0]?.stamped ?? null;
    },
  });
}

/**
 * The expiry operation of `consumer-dedupe-marker` (FIX-ID-004 D13): `expire` deletes, within one
 * batch, `event-consumer:` markers past their `expires_at`; HTTP records, webhook receipts and
 * markers without an expiry (none exist outside tests: no consumer ran before FIX-ID-004) are never
 * touched. The marker keeps the event applied-once for the 30 days of FD-14 statement 8, longer than
 * any redelivery the dispatcher and the runner can make (the worker checks its horizon at start-up).
 */
export function createConsumerMarkerRetention(
  options: HttpIdempotencyRetentionOptions = {},
): RetentionOperation {
  return createStampedMarkerRetention(
    'CONSUMER_MARKER_RETENTION',
    { expire: EXPIRE_CONSUMER_MARKERS_SQL, oldestOverdue: OLDEST_CONSUMER_MARKER_OVERDUE_SQL },
    options,
  );
}

/**
 * The expiry operation of `webhook-receipt-marker` (G-COM-006-2; ADR-0021 SC-9): `expire` deletes,
 * within one batch, `webhook:payments.` receipts past their `expires_at`. Receipts of email and
 * partner webhooks, and receipts written before the class was active, carry no expiry and are never
 * touched. A replay after the marker is gone meets Commerce's own record of the event, which is unique
 * per provider event id and never deleted.
 */
export function createWebhookReceiptRetention(
  options: HttpIdempotencyRetentionOptions = {},
): RetentionOperation {
  return createStampedMarkerRetention(
    'WEBHOOK_RECEIPT_RETENTION',
    { expire: EXPIRE_WEBHOOK_RECEIPTS_SQL, oldestOverdue: OLDEST_WEBHOOK_RECEIPT_OVERDUE_SQL },
    options,
  );
}

/** The expiry operation the worker binds to `webhook-receipt-marker`; accepts only `retention-expiry`. */
export const WEBHOOK_RECEIPT_RETENTION: RetentionOperation = createWebhookReceiptRetention();

/** The expiry operation the worker binds to `consumer-dedupe-marker`; accepts only `retention-expiry`. */
export const CONSUMER_MARKER_RETENTION: RetentionOperation = createConsumerMarkerRetention();

/** The expiry operation the worker binds to `http-idempotency-key`; accepts only `retention-expiry`. */
export const HTTP_IDEMPOTENCY_RETENTION: RetentionOperation = createHttpIdempotencyRetention();
