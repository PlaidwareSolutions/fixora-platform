import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Sla, SlaRepository } from '../../domain/aggregates/model.js';
import { assertThat, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction } from './sql.js';

/**
 * The SLA repository (FIX-OPS-001 decision D-9; OD-W8-05 option B, age only). No SLA target exists:
 * `operations.slas` refuses every row (`slas_target_undecided_check`), so this repository reads only
 * and always answers an empty list. The requirement that records the FD-15 values adds the target
 * shape, drops that CHECK and adds the write here.
 */

interface SlaRow extends QueryRow {
  readonly id: string;
  readonly ops_queue_id: string;
  readonly created_at: Date;
}

export function createSlaRepository(): SlaRepository {
  return Object.freeze<SlaRepository>({
    async listSlasForQueue(tx: Transaction, queueId) {
      assertTransaction(tx, 'listSlasForQueue');
      assertThat(isUuid(queueId), 'listSlasForQueue', 'queueId', 'a lowercase uuid');
      const { rows } = await tx.query<SlaRow>(
        `SELECT id, ops_queue_id, created_at FROM operations.slas
         WHERE ops_queue_id = $1 ORDER BY created_at, id`,
        [queueId],
      );
      return Object.freeze(
        rows.map(
          (row): Sla =>
            Object.freeze({ id: row.id, opsQueueId: row.ops_queue_id, createdAt: row.created_at }),
        ),
      );
    },
  });
}

export const slaRepository: SlaRepository = createSlaRepository();
