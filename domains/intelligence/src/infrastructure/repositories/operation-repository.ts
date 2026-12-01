import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { OperationRepository } from '../../domain/aggregates/model.js';
import { assertThat, isCommandName, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type OperationAggregate,
  isOperationAggregate,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The idempotency key of a domain operation (FIX-INT-001 decision D-13). The HTTP store stays
 * FIX-API-003's. FD-14 statement 8 keeps keys 30 days: the retention class
 * `intelligence-aggregate-operation` is registered deferred and FIX-INT-004 activates it with its expiry
 * operation, with the first consumer that writes a key (FIX-INT-002 plan D-14: the staff commands
 * write none; HTTP idempotency covers them).
 */

const INSERT_SQL = `INSERT INTO intelligence.aggregate_operations
  (aggregate_type, aggregate_id, operation_id, command) VALUES ($1, $2, $3, $4)
  ON CONFLICT DO NOTHING`;
const SELECT_SQL = `SELECT command FROM intelligence.aggregate_operations
  WHERE aggregate_type = $1 AND aggregate_id = $2 AND operation_id = $3`;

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
  });
}

export const operationRepository: OperationRepository = createOperationRepository();
