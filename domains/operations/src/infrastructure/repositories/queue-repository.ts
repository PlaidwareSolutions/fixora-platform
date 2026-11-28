import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { OpsQueue, OpsQueueRepository } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, writeOne } from './sql.js';

/**
 * The OpsQueue repository (FIX-OPS-001 decisions D-1, D-10; OD-W8-15 A). A queue is an immutable
 * record keyed by an opaque code: the schema refuses UPDATE, DELETE and TRUNCATE. No queue is
 * seeded; FIX-OPS-002 creates them as the case kinds are named. A key already used is
 * `OPERATIONS_WRITE_CONFLICT`.
 */

const COLUMNS = 'id, queue_key, created_at';

interface QueueRow extends QueryRow {
  readonly id: string;
  readonly queue_key: string;
  readonly created_at: Date;
}

const toQueue = (row: QueueRow): OpsQueue =>
  Object.freeze({ id: row.id, queueKey: row.queue_key, createdAt: row.created_at });

export function createOpsQueueRepository(): OpsQueueRepository {
  return Object.freeze<OpsQueueRepository>({
    async createQueue(tx: Transaction, input) {
      const operation = 'createQueue';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.queueKey), operation, 'queueKey', 'an upper-case code');
      const row = await writeOne<QueueRow>(
        tx,
        operation,
        `INSERT INTO operations.ops_queues (id, queue_key) VALUES ($1, $2) RETURNING ${COLUMNS}`,
        [id, input.queueKey],
      );
      return toQueue(row);
    },

    async loadQueue(tx: Transaction, id) {
      assertTransaction(tx, 'loadQueue');
      assertThat(isUuid(id), 'loadQueue', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<QueueRow>(`SELECT ${COLUMNS} FROM operations.ops_queues WHERE id = $1`, [id])
      ).rows[0];
      return row === undefined ? undefined : toQueue(row);
    },

    async findQueueByKey(tx: Transaction, queueKey) {
      assertTransaction(tx, 'findQueueByKey');
      assertThat(isCode(queueKey), 'findQueueByKey', 'queueKey', 'an upper-case code');
      const row = (
        await tx.query<QueueRow>(
          `SELECT ${COLUMNS} FROM operations.ops_queues WHERE queue_key = $1`,
          [queueKey],
        )
      ).rows[0];
      return row === undefined ? undefined : toQueue(row);
    },

    async listQueues(tx: Transaction) {
      assertTransaction(tx, 'listQueues');
      const { rows } = await tx.query<QueueRow>(
        `SELECT ${COLUMNS} FROM operations.ops_queues ORDER BY queue_key`,
      );
      return Object.freeze(rows.map(toQueue));
    },
  });
}

export const opsQueueRepository: OpsQueueRepository = createOpsQueueRepository();
