import {
  WORK_ORDER_STATES,
  type WorkOrderState,
  type WorkOrderStateCounts,
} from '@fixora/domain-service-execution';

/**
 * The contractor job report of `fixora-api` (FIX-CON-009 plan D-1 to D-3, D-7; OD-W5-15 option A;
 * ADR-0011 S2, P1, T2). Three owning-domain reads on the decision pool, each in its own transaction:
 * Marketplace Supply names the company's technician rows, Marketplace Fulfillment counts their
 * assignments, Service Execution counts their work orders by state. Nothing here reads a table or
 * imports a domain's application entry: Fulfillment's count arrives as a function the bootstrap
 * hands over. The answer is counts and closed statuses only: no identifier beyond the company's own
 * id, no name, homeowner, area, amount, rate, ranking or per-technician figure. A failed owner read
 * rejects the whole report (no partial report and no zero for an owner that did not answer, S6).
 */

/** The closed end reasons of a Fulfillment assignment, as its vocabulary names them. */
export const ASSIGNMENT_END_REASON_KEYS = Object.freeze([
  'REQUEST_CANCELLED',
  'STAFF_TAKEOVER',
  'WORK_COMPLETED',
  'UNRECORDED',
] as const);
export type AssignmentEndReasonKey = (typeof ASSIGNMENT_END_REASON_KEYS)[number];

export interface ContractorJobReport {
  readonly contractor_id: string;
  /** When the reads began (the three reads are not one snapshot, D-3). */
  readonly as_of: string;
  readonly assignments: {
    readonly live: number;
    readonly ended_by_reason: Readonly<Record<AssignmentEndReasonKey, number>>;
  };
  readonly work_orders: {
    readonly by_state: WorkOrderStateCounts;
  };
}

export interface ContractorJobReportSources {
  /** Supply: every technician row of the company, any status. */
  readonly technicianIdsOfContractor: (contractorId: string) => Promise<readonly string[]>;
  /** Fulfillment's lookup `assignmentCountsOfTechnicians`. */
  readonly assignmentCountsOfTechnicians: (technicianIds: readonly string[]) => Promise<{
    readonly live: number;
    readonly ended: Readonly<Record<string, number>>;
  }>;
  /** Service Execution's `countWorkOrdersOfTechnicians`. */
  readonly countWorkOrdersOfTechnicians: (
    technicianIds: readonly string[],
  ) => Promise<WorkOrderStateCounts>;
  readonly clock?: () => Date;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Exactly the closed keys, each a count; anything else is an owner answering out of contract. */
function closedCounts<K extends string>(
  keys: readonly K[],
  answer: Readonly<Record<string, number>>,
  what: string,
): Readonly<Record<K, number>> {
  const extra = Object.keys(answer).filter((key) => !(keys as readonly string[]).includes(key));
  if (extra.length > 0) {
    throw new TypeError(`contractor job report: unknown ${what} ${extra.join(', ')}`);
  }
  const result = {} as Record<K, number>;
  for (const key of keys) {
    const value = answer[key];
    if (!isCount(value)) throw new TypeError(`contractor job report: no count for ${what} ${key}`);
    result[key] = value;
  }
  return Object.freeze(result);
}

export function composeContractorJobReport(
  sources: ContractorJobReportSources,
): (contractorId: string) => Promise<ContractorJobReport> {
  const clock = sources.clock ?? (() => new Date());
  return async (contractorId: string) => {
    const asOf = clock();
    const technicianIds = await sources.technicianIdsOfContractor(contractorId);
    // both counts or none: Promise.all rejects on the first failure, so no partial report leaves
    const [assignments, workOrders] = await Promise.all([
      sources.assignmentCountsOfTechnicians(technicianIds),
      sources.countWorkOrdersOfTechnicians(technicianIds),
    ]);
    if (!isCount(assignments.live)) throw new TypeError('contractor job report: no live count');
    return Object.freeze({
      contractor_id: contractorId,
      as_of: asOf.toISOString(),
      assignments: Object.freeze({
        live: assignments.live,
        ended_by_reason: closedCounts(ASSIGNMENT_END_REASON_KEYS, assignments.ended, 'end reason'),
      }),
      work_orders: Object.freeze({
        by_state: closedCounts<WorkOrderState>(WORK_ORDER_STATES, workOrders, 'work-order state'),
      }),
    });
  };
}
