/**
 * G-COM-002-21, G-COM-002-22: what the end of a work order's own assignment means for its money. The
 * one rule for whoever asks: the payee of a new payment (`isPayable`) and, later, a hold placed for a
 * company that no longer has the job (`TAKEN_BACK` only, never `UNKNOWN`).
 *
 * - `LIVE`: the company has the job.
 * - `COMPLETED`: the completion of the work ended it. The company did the work (OD-COM-004-01).
 * - `TAKEN_BACK`: staff took the job over, or the homeowner cancelled it.
 * - `UNKNOWN`: no assignment was read, or it ended for an unrecorded reason or one Commerce does not
 *   know. Nothing new is asked for it, and nothing is concluded from it.
 */
export type AssignmentStanding = 'LIVE' | 'COMPLETED' | 'TAKEN_BACK' | 'UNKNOWN';

/** How Fulfillment says an assignment stands; `endReason` as it is stored, never trusted to be known. */
export interface AssignmentEndFacts {
  readonly endedAt: Date | null;
  readonly endReason: string | null;
}

export function assignmentStandingOf(facts: AssignmentEndFacts | undefined): AssignmentStanding {
  if (facts === undefined) return 'UNKNOWN';
  if (facts.endedAt === null) return 'LIVE';
  if (facts.endReason === 'WORK_COMPLETED') return 'COMPLETED';
  if (facts.endReason === 'STAFF_TAKEOVER' || facts.endReason === 'REQUEST_CANCELLED') {
    return 'TAKEN_BACK';
  }
  return 'UNKNOWN';
}

/** Whether the assignment's company may be paid for the work order. */
export const isPayable = (standing: AssignmentStanding): boolean =>
  standing === 'LIVE' || standing === 'COMPLETED';
