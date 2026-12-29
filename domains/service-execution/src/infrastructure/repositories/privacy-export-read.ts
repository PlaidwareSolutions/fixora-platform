import type { Transaction } from '@fixora/platform-database';

import { assertThat, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction } from './sql.js';

/** One problem report of the person whose copy is made (FIX-PROD-005 plan section 17). */
export interface OwnConcern {
  readonly id: string;
  readonly workOrderId: string;
  readonly statement: string;
  readonly reportedAt: Date;
}

/** Every problem this person reported, oldest first. No page: a copy is never cut short in silence. */
export async function listOwnConcerns(
  tx: Transaction,
  userId: string,
): Promise<readonly OwnConcern[]> {
  const operation = 'listOwnConcerns';
  assertTransaction(tx, operation);
  assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
  const { rows } = await tx.query<{
    id: string;
    work_order_id: string;
    statement: string;
    reported_at: Date;
  }>(
    `SELECT id, work_order_id, statement, reported_at
       FROM service.customer_concerns WHERE reported_by_user_id = $1 ORDER BY reported_at, id`,
    [userId],
  );
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        id: row.id,
        workOrderId: row.work_order_id,
        statement: row.statement,
        reportedAt: row.reported_at,
      }),
    ),
  );
}
