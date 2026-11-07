import type { StatusStep } from '../value-objects/status-wording.js';
import type { CaseStatus } from '../value-objects/vocabulary.js';

/**
 * The step a household sees for a case (FIX-HO-006; specification amendment A-32). One pure
 * function, total over `CaseStatus`: a status added later without a row here fails the exhaustive
 * switch at compile time and the table test at run time. It decides nothing about danger: a stop is
 * only what the stored facts already say (a `deny` check, a recorded escalation, a safety close).
 */
export interface StatusFacts {
  readonly status: CaseStatus;
  /** A recommendation exists, so the result read answers (the rule `GetPreliminaryResult` uses). */
  readonly hasRecommendation: boolean;
  /** A completed review or an analysis ended `MORE_EVIDENCE_REQUIRED` (the case is back in `DRAFT`). */
  readonly returnedForEvidence: boolean;
  /** The latest stored check is `deny`, an analysis escalated, or a review ended `SAFETY_ESCALATION`. */
  readonly stopRecorded: boolean;
}

export function statusStep(facts: StatusFacts): StatusStep {
  const { status } = facts;
  if (status === 'CANCELLED') return 'CANCELLED';
  if (facts.stopRecorded) return 'STOPPED';
  switch (status) {
    case 'DRAFT':
      return facts.returnedForEvidence ? 'MORE_EVIDENCE' : 'NOT_SENT';
    case 'SUBMITTED':
      return 'RECEIVED';
    case 'MEDIA_PROCESSING':
      return 'PROCESSING';
    case 'ANALYZING':
      return 'ANALYSING';
    case 'REVIEW_REQUIRED':
      return 'WAITING_FOR_PERSON';
    case 'REVIEWING':
      return 'WITH_A_PERSON';
    // not readable as a result: an AI result stops here (H-Result), a reviewer's passes through
    case 'PRELIMINARY_RESULT_READY':
      return 'PREPARING_RESULT';
    case 'CUSTOMER_DECISION':
      return 'READY';
    // a close without a recommendation is the safety close (A-12), never a result. Fail-safe by
    // design: if a later requirement adds a close that is not a safety close and not a result, it
    // needs its own step here, or it would read as a stop (pinned by a test)
    case 'CLOSED':
      return facts.hasRecommendation ? 'READY' : 'STOPPED';
  }
}

/** The steps in which the system, not a person, has to move the case on. */
const AUTOMATIC_STEPS: ReadonlySet<StatusStep> = new Set<StatusStep>([
  'RECEIVED',
  'PROCESSING',
  'ANALYSING',
  'PREPARING_RESULT',
]);

/**
 * True when the case has stayed in an automatic step longer than the governed `maxWaitSeconds`
 * (OD-DIAG-003-01, `null` while open: then no case is ever stuck). A person's wait is not stuck: a
 * time there is the turnaround of OD-W2-05.
 */
export function isStuck(
  step: StatusStep,
  stateAgeMs: number,
  maxWaitSeconds: number | null,
): boolean {
  return maxWaitSeconds !== null && AUTOMATIC_STEPS.has(step) && stateAgeMs > maxWaitSeconds * 1000;
}

/**
 * The one rule for "a stop is recorded" (FIX-HO-006 A-32, FIX-HO-007 A-46): the latest stored check
 * is `deny`, or an analysis or a review ended `SAFETY_ESCALATION`. Both the status read and the
 * result read use it, so the two cannot disagree: a stopped case is never served a result.
 */
export function isStopRecorded(
  latestCheckOutcome: string | undefined,
  outcomes: readonly (string | null)[],
): boolean {
  return latestCheckOutcome === 'deny' || outcomes.includes('SAFETY_ESCALATION');
}
