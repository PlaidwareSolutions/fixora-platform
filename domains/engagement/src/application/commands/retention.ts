import type { Transaction } from '@fixora/platform-database';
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
  type RetentionOperation,
  type RetentionOverdueInput,
} from '@fixora/platform-retention';
import { isRecord } from '@fixora/shared-types';

import type { OperationRepository } from '../../domain/aggregates/model.js';
import { operationRepository } from '../../infrastructure/repositories/operation-repository.js';

/**
 * The expiry operation of the retention class `engagement-aggregate-operation` (FIX-ENG-004 D-13;
 * FIX-ENG-001 D-12, D-13 and section 7; FD-14 statement 8, read as FIX-FUL-004 D-16): `expire`
 * deletes, within one batch, the stored idempotency keys
 * of `engagement.aggregate_operations` recorded at or before the cutoff. The window is the registry's
 * (`platform/retention/src/registry.ts`), never this package's: the job passes the cutoff. Like every
 * expiry operation it accepts only the registered system actor `retention-expiry` and refuses any
 * other actor with a `TypeError` before a statement (ADR-0012; FIX-DATA-007 D4). It writes no log line
 * and returns no identifier.
 */

export const ENGAGEMENT_AGGREGATE_OPERATION_CLASS_ID = 'engagement-aggregate-operation';

const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

function assertActor(actor: unknown, where: string, registry: SystemActorRegistry): void {
  const candidate = isRecord(actor) ? actor : {};
  if (
    actorViolation(candidate.type, candidate.id, registry) !== undefined ||
    candidate.type !== 'system' ||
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

export function createEngagementAggregateOperationRetention(
  options: {
    readonly registry?: SystemActorRegistry;
    readonly repository?: Pick<OperationRepository, 'expireOperations' | 'oldestOverdueOperation'>;
  } = {},
): RetentionOperation {
  const registry = options.registry ?? SYSTEM_ACTORS;
  const repository = options.repository ?? operationRepository;
  return Object.freeze({
    async expire(tx: Transaction, input: RetentionExpireInput) {
      const where = 'ENGAGEMENT_AGGREGATE_OPERATION_RETENTION.expire';
      assertActor(isRecord(input) ? input.actor : undefined, where, registry);
      assertTimes(input, where);
      if (
        !Number.isSafeInteger(input.batchSize) ||
        input.batchSize < 1 ||
        input.batchSize > MAX_RETENTION_BATCH_SIZE
      ) {
        throw new TypeError(
          `${where}: batchSize must be an integer from 1 to ${String(MAX_RETENTION_BATCH_SIZE)}`,
        );
      }
      const deleted = await repository.expireOperations(tx, input.cutoff, input.batchSize);
      return Object.freeze({ deleted });
    },
    async oldestOverdue(tx: Transaction, input: RetentionOverdueInput) {
      const where = 'ENGAGEMENT_AGGREGATE_OPERATION_RETENTION.oldestOverdue';
      assertTimes(input, where);
      return repository.oldestOverdueOperation(tx, input.cutoff);
    },
  });
}

/** The operation `fixora-worker` binds to `engagement-aggregate-operation`; accepts only `retention-expiry`. */
export const ENGAGEMENT_AGGREGATE_OPERATION_RETENTION: RetentionOperation =
  createEngagementAggregateOperationRetention();
