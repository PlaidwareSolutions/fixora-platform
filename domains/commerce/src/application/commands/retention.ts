import type { Transaction } from '@fixora/platform-database';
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
 * The expiry operation of the retention class `commerce-aggregate-operation` (FD-14 statement 8;
 * FIX-COM-001 plan section 7; FIX-COM-004 plan Part 4): `expire` deletes, within one batch, the stored
 * idempotency keys of `commerce.aggregate_operations` recorded at or before the cutoff. The window is
 * the registry's (`platform/retention/src/registry.ts`), never this package's: the job passes the
 * cutoff. It accepts only the registered system actor `retention-expiry` and refuses any other actor
 * with a `TypeError` before a statement (ADR-0012; FIX-DATA-007 D4). It writes no log line and returns
 * no identifier.
 *
 * Deleting an old key allows no second money action: every key is a fresh id made in the command that
 * records it, and what stops a second provider call is the call's own record (ADR-0019) and the
 * payment's or payout's state, none of which expires.
 */

export const COMMERCE_AGGREGATE_OPERATION_CLASS_ID = 'commerce-aggregate-operation';

/**
 * The registered actor id of the expiry job (`contracts/schemas/system-actors.json`), kept here as the
 * other Commerce actors are because Commerce takes no dependency on `@fixora/platform-events` (D-2);
 * `system-actors.test.ts` holds it equal to the file.
 */
export const RETENTION_EXPIRY_ACTOR_ID = 'c4be69ce-95d0-43c4-a059-98de6da62645';

const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

function assertActor(actor: unknown, where: string): void {
  if (
    !isRecord(actor) ||
    actor.type !== 'system' ||
    typeof actor.id !== 'string' ||
    actor.id.toLowerCase() !== RETENTION_EXPIRY_ACTOR_ID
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

export function createCommerceAggregateOperationRetention(
  options: {
    readonly repository?: Pick<OperationRepository, 'expireOperations' | 'oldestOverdueOperation'>;
  } = {},
): RetentionOperation {
  const repository = options.repository ?? operationRepository;
  return Object.freeze({
    async expire(tx: Transaction, input: RetentionExpireInput) {
      const where = 'COMMERCE_AGGREGATE_OPERATION_RETENTION.expire';
      assertActor(isRecord(input) ? input.actor : undefined, where);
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
      const where = 'COMMERCE_AGGREGATE_OPERATION_RETENTION.oldestOverdue';
      assertTimes(input, where);
      return repository.oldestOverdueOperation(tx, input.cutoff);
    },
  });
}

/** The operation `fixora-worker` binds to `commerce-aggregate-operation`; accepts only `retention-expiry`. */
export const COMMERCE_AGGREGATE_OPERATION_RETENTION: RetentionOperation =
  createCommerceAggregateOperationRetention();
