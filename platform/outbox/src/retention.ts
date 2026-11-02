import type { QueryRow, Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import type { ActorType } from '@fixora/event-types';
import { isRecord } from '@fixora/shared-types';

import {
  EXPIRE_DELIVERED_EVENTS_SQL,
  EXPIRE_RESOLVED_FAILURES_SQL,
  OLDEST_DELIVERED_OVERDUE_SQL,
  OLDEST_RESOLVED_OVERDUE_SQL,
} from './dispatch-sql.js';
import { assertTransaction, isValidDate } from './failures.js';

/*
 * The expiry operations of the retention classes this package owns (FIX-DATA-007 D4):
 * `delivered-outbox-event` (30 days after delivery) and `resolved-job-failure` (one year after
 * resolution), both FD-14 statement 8. Their shape is the `RetentionOperation` contract of
 * @fixora/platform-retention, restated here structurally because that package depends on this one
 * (it records the job's failures through `recordJobFailure`); the worker binds them to the class
 * ids, and its bindings test holds the two shapes together.
 */

/** The only system actor an expiry operation accepts (ADR-0012 registry; FIX-DATA-007 D12). */
const RETENTION_EXPIRY_ACTOR_KEY = 'retention-expiry';

/** The largest batch one call deletes; `MAX_RETENTION_BATCH_SIZE` of @fixora/platform-retention. */
const MAX_BATCH_SIZE = 10_000;

export interface ExpiryActor {
  readonly type: ActorType;
  readonly id: string;
}

export interface ExpiryInput {
  readonly actor: ExpiryActor;
  readonly asOf: Date;
  readonly cutoff: Date;
  readonly batchSize: number;
}

export interface ExpiryWindowInput {
  readonly asOf: Date;
  readonly cutoff: Date;
}

/** `RetentionOperation` of @fixora/platform-retention, structurally. */
export interface ExpiryOperation {
  expire(tx: Transaction, input: ExpiryInput): Promise<{ readonly deleted: number }>;
  oldestOverdue(tx: Transaction, input: ExpiryWindowInput): Promise<Date | null>;
}

/**
 * ADR-0012 ("the operation names the system actors that may invoke it"): only the registered
 * system actor `retention-expiry`. A `user`, the `anonymous` actor, an unregistered id and any other
 * registered system actor are refused with a `TypeError` naming the rule, never the value.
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

function assertWindow(input: unknown, where: string): asserts input is ExpiryWindowInput {
  if (!isRecord(input) || !isValidDate(input.asOf) || !isValidDate(input.cutoff)) {
    throw new TypeError(`${where}: asOf and cutoff must be valid Dates`);
  }
  if (input.cutoff.getTime() > input.asOf.getTime()) {
    throw new TypeError(`${where}: cutoff must not be later than asOf`);
  }
}

interface AnchorRow extends QueryRow {
  readonly anchor: Date | null;
}

interface ExpiryStatements {
  readonly name: string;
  readonly expire: string;
  readonly oldest: string;
}

export interface OutboxRetentionOptions {
  /** The system-actor registry the actor is checked against; the real one by default (tests only). */
  readonly registry?: SystemActorRegistry;
}

function createExpiryOperation(
  statements: ExpiryStatements,
  options: OutboxRetentionOptions,
): ExpiryOperation {
  const registry = options.registry ?? SYSTEM_ACTORS;
  return Object.freeze({
    async expire(tx: Transaction, input: ExpiryInput) {
      const where = `${statements.name}.expire`;
      assertRetentionActor(isRecord(input) ? input.actor : undefined, where, registry);
      assertTransaction(tx, where);
      assertWindow(input, where);
      const { batchSize } = input;
      if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
        throw new TypeError(
          `${where}: batchSize must be an integer from 1 to ${String(MAX_BATCH_SIZE)}`,
        );
      }
      const result = await tx.query(statements.expire, [input.cutoff.toISOString(), batchSize]);
      return Object.freeze({ deleted: result.rowCount });
    },
    async oldestOverdue(tx: Transaction, input: ExpiryWindowInput) {
      const where = `${statements.name}.oldestOverdue`;
      assertTransaction(tx, where);
      assertWindow(input, where);
      const result = await tx.query<AnchorRow>(statements.oldest, [input.cutoff.toISOString()]);
      const anchor = result.rows[0]?.anchor ?? null;
      // the oldest overdue row became due one window (asOf - cutoff) after its anchor
      return anchor === null
        ? null
        : new Date(anchor.getTime() + (input.asOf.getTime() - input.cutoff.getTime()));
    },
  });
}

/** `delivered-outbox-event`: delivered rows whose `published_at` is at or before the cutoff. */
export function createDeliveredOutboxRetention(
  options: OutboxRetentionOptions = {},
): ExpiryOperation {
  return createExpiryOperation(
    {
      name: 'DELIVERED_OUTBOX_RETENTION',
      expire: EXPIRE_DELIVERED_EVENTS_SQL,
      oldest: OLDEST_DELIVERED_OVERDUE_SQL,
    },
    options,
  );
}

/** `resolved-job-failure`: resolved failure records whose `resolved_at` is at or before the cutoff. */
export function createResolvedJobFailureRetention(
  options: OutboxRetentionOptions = {},
): ExpiryOperation {
  return createExpiryOperation(
    {
      name: 'RESOLVED_JOB_FAILURE_RETENTION',
      expire: EXPIRE_RESOLVED_FAILURES_SQL,
      oldest: OLDEST_RESOLVED_OVERDUE_SQL,
    },
    options,
  );
}

/** The operations the worker binds; each accepts only `retention-expiry`. */
export const DELIVERED_OUTBOX_RETENTION: ExpiryOperation = createDeliveredOutboxRetention();
export const RESOLVED_JOB_FAILURE_RETENTION: ExpiryOperation = createResolvedJobFailureRetention();
