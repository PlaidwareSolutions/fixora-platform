import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { OperationRepository } from '../../domain/aggregates/model.js';
import {
  assertThat,
  isCommandName,
  isDate,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import {
  type OperationAggregate,
  isOperationAggregate,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The idempotency key of a domain operation (FIX-ENG-001 decision D-15). The HTTP store stays
 * FIX-API-003's. FD-14 statement 8 keeps keys 30 days: the retention class
 * `engagement-aggregate-operation` is active since FIX-ENG-004 (D-13), which expires keys through
 * `expireOperations` (the table has no delete guard for this reason, FIX-ENG-001 D-12).
 */

const INSERT_SQL = `INSERT INTO engagement.aggregate_operations
  (aggregate_type, aggregate_id, operation_id, command) VALUES ($1, $2, $3, $4)
  ON CONFLICT DO NOTHING`;
const SELECT_SQL = `SELECT command FROM engagement.aggregate_operations
  WHERE aggregate_type = $1 AND aggregate_id = $2 AND operation_id = $3`;
// FIX-ENG-004 D-13: the expiry of the active class engagement-aggregate-operation (30 days)
const EXPIRE_SQL = `DELETE FROM engagement.aggregate_operations
  WHERE (aggregate_type, aggregate_id, operation_id) IN (
    SELECT aggregate_type, aggregate_id, operation_id FROM engagement.aggregate_operations
    WHERE recorded_at <= $1 ORDER BY recorded_at LIMIT $2 FOR UPDATE SKIP LOCKED)`;
const OLDEST_SQL = `SELECT min(recorded_at) AS oldest FROM engagement.aggregate_operations
  WHERE recorded_at <= $1`;

function assertAggregate(
  aggregate: { readonly type: OperationAggregate; readonly id: string },
  operation: string,
): void {
  assertThat(isRecord(aggregate), operation, 'aggregate', 'an object');
  assertThat(isOperationAggregate(aggregate.type), operation, 'aggregate.type', 'a known type');
  assertThat(isUuid(aggregate.id), operation, 'aggregate.id', 'a lowercase uuid');
}

export function createOperationRepository(): OperationRepository {
  return Object.freeze<OperationRepository>({
    async recordOperation(tx: Transaction, aggregate, operationId, command) {
      const operation = 'recordOperation';
      assertTransaction(tx, operation);
      assertAggregate(aggregate, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isCommandName(command), operation, 'command', 'a command name');
      const result = await write(tx, INSERT_SQL, [
        aggregate.type,
        aggregate.id,
        operationId,
        command,
      ]);
      return Object.freeze({ recorded: result.rowCount === 1 });
    },

    async commandOf(tx: Transaction, aggregate, operationId) {
      const operation = 'commandOf';
      assertTransaction(tx, operation);
      assertAggregate(aggregate, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<QueryRow & { readonly command: string }>(SELECT_SQL, [
        aggregate.type,
        aggregate.id,
        operationId,
      ]);
      return rows[0]?.command;
    },

    async expireOperations(tx: Transaction, cutoff: Date, limit: number) {
      const operation = 'expireOperations';
      assertTransaction(tx, operation);
      assertThat(isDate(cutoff), operation, 'cutoff', 'a valid Date');
      assertThat(
        typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1,
        operation,
        'limit',
        'a positive integer',
      );
      const result = await write(tx, EXPIRE_SQL, [cutoff, limit]);
      return result.rowCount;
    },

    async oldestOverdueOperation(tx: Transaction, cutoff: Date) {
      const operation = 'oldestOverdueOperation';
      assertTransaction(tx, operation);
      assertThat(isDate(cutoff), operation, 'cutoff', 'a valid Date');
      const { rows } = await tx.query<QueryRow & { readonly oldest: Date | null }>(OLDEST_SQL, [
        cutoff,
      ]);
      return rows[0]?.oldest ?? null;
    },
  });
}

export const operationRepository: OperationRepository = createOperationRepository();
