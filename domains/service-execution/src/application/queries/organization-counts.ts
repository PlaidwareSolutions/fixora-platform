import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import { WORK_ORDER_STATES, type WorkOrderState } from '../../domain/value-objects/vocabulary.js';

/**
 * FIX-CON-009 (plan D-1, D-2; OD-W5-15 option A): the count of work orders in each state, over the
 * technician rows the caller names, for the contractor's job report. Service Execution counts its own
 * rows only (`service.work_orders`); which technicians belong to which company is Marketplace
 * Supply's answer, which the composition root passes in. Counts only: no id, request, homeowner,
 * price or time leaves this read. Each call reads on its own transaction of the handle it is given
 * (the decision pool, ADR-0011 P1); nothing here accepts or returns a caller's transaction (T2). A
 * failed read rejects with the database's own error and is never read as zero (S6). Authorization is
 * the caller's: this answers counts to a composition root, never to a client.
 */

/**
 * FIX-CON-009 review m3: the most technician rows one count names, an engineering bound on the input
 * (the 1,000 of the repositories' page limits), not a product value. A longer list is refused with a
 * `TypeError`, never truncated, so the caller fails rather than shows a partial count.
 */
const MAX_COUNTED_TECHNICIANS = 1000;

/** Every state of the closed list, zero when no work order is in it. */
export type WorkOrderStateCounts = Readonly<Record<WorkOrderState, number>>;

export interface ServiceExecutionWorkOrderCounts {
  /** More than 1,000 ids, or one that is not a lowercase uuid, is refused with a `TypeError`. */
  readonly countWorkOrdersOfTechnicians: (
    technicianIds: readonly string[],
  ) => Promise<WorkOrderStateCounts>;
}

function zeroCounts(): Record<WorkOrderState, number> {
  return Object.fromEntries(WORK_ORDER_STATES.map((state) => [state, 0])) as Record<
    WorkOrderState,
    number
  >;
}

export function createServiceExecutionWorkOrderCounts(options: {
  readonly database: Database;
}): ServiceExecutionWorkOrderCounts {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createServiceExecutionWorkOrderCounts: database is required');
  }
  const { database } = options;
  return Object.freeze({
    countWorkOrdersOfTechnicians: async (technicianIds: readonly string[]) => {
      if (
        !Array.isArray(technicianIds) ||
        technicianIds.length > MAX_COUNTED_TECHNICIANS ||
        !technicianIds.every(isUuid)
      ) {
        throw new TypeError(
          `countWorkOrdersOfTechnicians: technicianIds must be an array of at most ${String(MAX_COUNTED_TECHNICIANS)} lowercase uuids`,
        );
      }
      const counts = zeroCounts();
      if (technicianIds.length > 0) {
        const rows = await database.transaction(
          async (tx) =>
            (
              await tx.query<{ state: string; n: string }>(
                `SELECT state, count(*)::text AS n FROM service.work_orders
                 WHERE technician_id = ANY($1::uuid[]) GROUP BY state`,
                [[...new Set(technicianIds)]],
              )
            ).rows,
        );
        for (const row of rows) {
          // a state outside the closed list is a schema the code does not know: fail, never drop it
          if (!(WORK_ORDER_STATES as readonly string[]).includes(row.state)) {
            throw new TypeError(`countWorkOrdersOfTechnicians: unknown state ${row.state}`);
          }
          counts[row.state as WorkOrderState] = Number(row.n);
        }
      }
      return Object.freeze(counts);
    },
  });
}
