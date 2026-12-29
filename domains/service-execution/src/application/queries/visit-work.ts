import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import type { WorkOrderState } from '../../domain/value-objects/vocabulary.js';

/**
 * Whether work has started, for the staff who end a visit in Marketplace Fulfillment (G-FUL-002-1 step
 * 1). Service Execution owns the fact and says it in five words; the state of a work order stays here.
 * Assignment ids and a word only: no price, task, note or person. The API route reads it on the decision
 * pool and hands it over (ADR-0011 S4). A failed read rejects and is never "not started" (S6).
 */
export type VisitWorkState =
  'NOT_STARTED' | 'STARTED' | 'STOP_CONFIRMED' | 'COMPLETED' | 'NOT_KNOWN';

/** Every state before `startWork`. A `Record`, so a new state must be placed on purpose. */
const WORK_OF_STATE: Readonly<Record<WorkOrderState, VisitWorkState>> = Object.freeze({
  CREATED: 'NOT_STARTED',
  ACCEPTED: 'NOT_STARTED',
  TECH_REVIEW: 'NOT_STARTED',
  SCOPE_CONFIRMED: 'NOT_STARTED',
  SCHEDULED: 'NOT_STARTED',
  EN_ROUTE: 'NOT_STARTED',
  ARRIVED: 'NOT_STARTED',
  IN_PROGRESS: 'STARTED',
  SCOPE_CHANGE_PENDING: 'STARTED',
  CUSTOMER_APPROVED: 'STARTED',
  CUSTOMER_REJECTED: 'STARTED',
  COMPLETED: 'COMPLETED',
  CUSTOMER_REVIEW: 'COMPLETED',
  CLOSED: 'COMPLETED',
  // superseded, or closed by staff after the assignment ended: the state has lost the fact, the stored
  // start of the work (migration 0164) keeps it, see `workOf`
  CANCELLED: 'NOT_KNOWN',
});

function workOf(row: {
  readonly state: string;
  readonly work_start: string;
  readonly stop_confirmed: boolean;
}): VisitWorkState {
  if (row.state === 'CANCELLED') {
    if (row.stop_confirmed) return 'STOP_CONFIRMED';
    const { work_start: start } = row;
    return start === 'NOT_STARTED' || start === 'STARTED' ? start : 'NOT_KNOWN';
  }
  return (
    (WORK_OF_STATE as Readonly<Record<string, VisitWorkState | undefined>>)[row.state] ??
    'NOT_KNOWN'
  );
}

/** An engineering bound on the input, as of the counts read; a longer list is refused, never cut. */
const MAX_REQUESTS = 1000;

/** `cancelled` stands beside the word, because no word tells whether a cancelled job had started. */
export interface VisitWorkEntry {
  readonly assignmentId: string;
  readonly work: VisitWorkState;
  readonly cancelled: boolean;
}

export interface ServiceExecutionVisitWork {
  /** One entry for each work order of these requests. An assignment without an entry has none. */
  readonly workOfRequests: (
    serviceRequestIds: readonly string[],
  ) => Promise<readonly VisitWorkEntry[]>;
}

export function createServiceExecutionVisitWork(options: {
  readonly database: Database;
}): ServiceExecutionVisitWork {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createServiceExecutionVisitWork: database is required');
  }
  const { database } = options;
  return Object.freeze({
    workOfRequests: async (serviceRequestIds: readonly string[]) => {
      if (
        !Array.isArray(serviceRequestIds) ||
        serviceRequestIds.length > MAX_REQUESTS ||
        !serviceRequestIds.every(isUuid)
      ) {
        throw new TypeError(
          `workOfRequests: serviceRequestIds must be an array of at most ${String(MAX_REQUESTS)} lowercase uuids`,
        );
      }
      const rows = await database.transaction(
        async (tx) =>
          (
            await tx.query<{
              assignment_id: string;
              state: string;
              work_start: string;
              stop_confirmed: boolean;
            }>(
              `SELECT w.assignment_id, w.state, w.work_start,
                      EXISTS (SELECT 1 FROM service.rejection_path_choices c
                              WHERE c.work_order_id = w.id AND c.choice = 'CANCEL'
                                AND c.confirmed_at IS NOT NULL) AS stop_confirmed
               FROM service.work_orders w WHERE w.service_request_id = ANY($1::uuid[])
               ORDER BY w.id`,
              [[...new Set(serviceRequestIds)]],
            )
          ).rows,
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            assignmentId: row.assignment_id,
            work: workOf(row),
            cancelled: row.state === 'CANCELLED',
          }),
        ),
      );
    },
  });
}
