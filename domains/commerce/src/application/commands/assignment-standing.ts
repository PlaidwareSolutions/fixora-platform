/**
 * G-COM-002-21, G-COM-002-22: what the end of a work order's own assignment means for its money. The
 * one rule for whoever asks: the payee of a new payment, every request for new money (`isPayable`)
 * and, later, a hold placed for a company that no longer has the job (`TAKEN_BACK` only, never
 * `UNKNOWN`).
 *
 * - `LIVE`: the company has the job.
 * - `COMPLETED`: the company did the work (OD-COM-004-01). The completion ended it, or Service
 *   Execution says that the work was completed, although staff took the job over or the homeowner
 *   cancelled it before Fulfillment heard of the completion. That end reason then stays for good.
 * - `TAKEN_BACK`: staff took the job over, or the homeowner cancelled it, and the work was not
 *   completed.
 * - `UNKNOWN`: no assignment was read, or it ended for an unrecorded reason or one Commerce does not
 *   know. Nothing new is asked for it, and nothing is concluded from it.
 */
export type AssignmentStanding = 'LIVE' | 'COMPLETED' | 'TAKEN_BACK' | 'UNKNOWN';

/** How Fulfillment says an assignment stands; `endReason` as it is stored, never trusted to be known. */
export interface AssignmentEndFacts {
  readonly endedAt: Date | null;
  readonly endReason: string | null;
}

/**
 * The work-order states that only `CompleteWork` leads to, and that no takeover or cancellation
 * leaves (Service Execution specification section 5): the company of the work order did the work.
 */
export const WORK_ORDER_STATES_WORK_COMPLETED: ReadonlySet<string> = new Set([
  'COMPLETED',
  'CUSTOMER_REVIEW',
  'CLOSED',
]);

export function assignmentStandingOf(
  facts: AssignmentEndFacts | undefined,
  workCompleted: boolean,
): AssignmentStanding {
  if (facts === undefined) return 'UNKNOWN';
  if (facts.endedAt === null) return 'LIVE';
  if (facts.endReason === 'WORK_COMPLETED') return 'COMPLETED';
  if (facts.endReason === 'STAFF_TAKEOVER' || facts.endReason === 'REQUEST_CANCELLED') {
    return workCompleted ? 'COMPLETED' : 'TAKEN_BACK';
  }
  return 'UNKNOWN';
}

/** Whether the assignment's company may be paid for the work order. */
export const isPayable = (standing: AssignmentStanding): boolean =>
  standing === 'LIVE' || standing === 'COMPLETED';
