import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';

/**
 * FIX-TECH-013 (plan D-6): the work orders the named technician rows completed, for Commerce's
 * `GetTechnicianEarnings` through the composition root (the FIX-CON-009 D-2 shape). "Completed" is
 * Service Execution's own record: a technician completion whose `completed_by_technician_id` is one
 * of the rows (one completion per work order, append only), so a job another technician completed is
 * never listed, whatever the assignment did afterwards. Ids and the completion instant only: no
 * request, homeowner, address, scope, price or evidence leaves this read. Which rows are the
 * caller's is Marketplace Supply's answer, which the composition root passes in. Each call reads on
 * its own transaction of the handle it is given (the decision pool, ADR-0011 P1); nothing here
 * accepts or returns a caller's transaction (T2). A failed read rejects with the database's own
 * error and is never read as "no completed work" (S6). Authorization is the caller's.
 */

/** An engineering bound on the input, as `countWorkOrdersOfTechnicians`; a longer list is refused. */
const MAX_TECHNICIANS = 1000;
/** An engineering bound on one answer (input hygiene), not a product value. */
export const MAX_COMPLETED_WORK_LIMIT = 100;

export interface CompletedWork {
  readonly workOrderId: string;
  readonly completedAt: Date;
}

export interface ServiceExecutionCompletedWork {
  /**
   * Newest completion first (ties by work order id), at most `limit` (1 to 100). More than 1,000 ids,
   * an id that is not a lowercase uuid or a limit out of range is refused with a `TypeError`.
   */
  readonly completedWorkOfTechnicians: (
    technicianIds: readonly string[],
    limit: number,
  ) => Promise<readonly CompletedWork[]>;
}

export function createServiceExecutionCompletedWork(options: {
  readonly database: Database;
}): ServiceExecutionCompletedWork {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createServiceExecutionCompletedWork: database is required');
  }
  const { database } = options;
  return Object.freeze({
    completedWorkOfTechnicians: async (technicianIds: readonly string[], limit: number) => {
      if (
        !Array.isArray(technicianIds) ||
        technicianIds.length > MAX_TECHNICIANS ||
        !technicianIds.every(isUuid)
      ) {
        throw new TypeError(
          `completedWorkOfTechnicians: technicianIds must be an array of at most ${String(MAX_TECHNICIANS)} lowercase uuids`,
        );
      }
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_COMPLETED_WORK_LIMIT) {
        throw new TypeError(
          `completedWorkOfTechnicians: limit must be an integer from 1 to ${String(MAX_COMPLETED_WORK_LIMIT)}`,
        );
      }
      if (technicianIds.length === 0) return Object.freeze([]);
      const rows = await database.transaction(
        async (tx) =>
          (
            await tx.query<{ work_order_id: string; completed_at: Date }>(
              `SELECT work_order_id, completed_at FROM service.technician_completions
               WHERE completed_by_technician_id = ANY($1::uuid[])
               ORDER BY completed_at DESC, work_order_id LIMIT $2`,
              [[...new Set(technicianIds)], limit],
            )
          ).rows,
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({ workOrderId: row.work_order_id, completedAt: row.completed_at }),
        ),
      );
    },
  });
}
