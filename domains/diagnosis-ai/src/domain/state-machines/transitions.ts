import type { CaseStatus, ReviewStatus } from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-DIAG-003 (plan section 2). They are the only place a status move is
 * listed: every operation looks its target up here before it returns, and a test compares these
 * rows with the tables in `docs/implementation/FIX-DIAG-003-plan.md` and, for the two rows of
 * FIX-DIAG-005, `docs/implementation/FIX-DIAG-005-plan.md`.
 *
 * Not in the table by decision D-7: `SERVICE_REQUESTED` (Wave 4), `DIY_RESOLVED` (OD-W2-04; no do-it-yourself
 * outcome exists in Wave 2, amendment A-14) and `ESCALATED` (proposed amendment A-1). A later requirement adds a row and widens the database
 * `CHECK` by an expand migration.
 */

export const CASE_OPERATIONS = Object.freeze([
  'submitCase',
  'startMediaProcessing',
  'startAnalysis',
  'applyAnalysisResult',
  'applyAnalysisFailure',
  'startHumanReview',
  'takeOverHumanReview',
  'completeHumanReview',
  'routeHeldCaseToReview',
  'closeWithSafetyGuidance',
  'concludeHeldCaseWithResult',
  'presentResult',
  'closeCase',
  'cancelCase',
] as const);
export type CaseOperation = (typeof CASE_OPERATIONS)[number];

export interface CaseTransition {
  readonly from: CaseStatus;
  readonly operation: CaseOperation;
  readonly to: CaseStatus;
}

/** `CLOSED` and `CANCELLED` are terminal: no row leaves them. */
export const TERMINAL_CASE_STATUSES = Object.freeze(['CLOSED', 'CANCELLED'] as const);

const CANCELLABLE: readonly CaseStatus[] = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'MEDIA_PROCESSING',
  'ANALYZING',
  'REVIEW_REQUIRED',
  'REVIEWING',
  'PRELIMINARY_RESULT_READY',
  'CUSTOMER_DECISION',
]);

const row = (from: CaseStatus, operation: CaseOperation, to: CaseStatus): CaseTransition =>
  Object.freeze({ from, operation, to });

export const CASE_TRANSITIONS: readonly CaseTransition[] = Object.freeze([
  row('DRAFT', 'submitCase', 'SUBMITTED'),
  row('SUBMITTED', 'startMediaProcessing', 'MEDIA_PROCESSING'),
  row('MEDIA_PROCESSING', 'startAnalysis', 'ANALYZING'),
  row('ANALYZING', 'applyAnalysisResult', 'PRELIMINARY_RESULT_READY'),
  row('ANALYZING', 'applyAnalysisResult', 'DRAFT'),
  row('ANALYZING', 'applyAnalysisResult', 'REVIEW_REQUIRED'),
  row('ANALYZING', 'applyAnalysisFailure', 'REVIEW_REQUIRED'),
  row('REVIEW_REQUIRED', 'startHumanReview', 'REVIEWING'),
  // A-57: an independent reviewer takes the place of a named one who is not; the case does not move
  row('REVIEWING', 'takeOverHumanReview', 'REVIEWING'),
  row('REVIEWING', 'completeHumanReview', 'PRELIMINARY_RESULT_READY'),
  row('REVIEWING', 'completeHumanReview', 'DRAFT'),
  // FIX-DIAG-005 (amendments A-12, A-13): a held case reaches a reviewer; a safety case is closed by
  // its named reviewer. Neither row reaches a result or `ANALYZING`.
  row('MEDIA_PROCESSING', 'routeHeldCaseToReview', 'REVIEW_REQUIRED'),
  row('REVIEWING', 'closeWithSafetyGuidance', 'CLOSED'),
  // G-HO-004-1: an unpublished result of a case whose safety check no longer allows one goes to a person
  row('PRELIMINARY_RESULT_READY', 'routeHeldCaseToReview', 'REVIEW_REQUIRED'),
  // FIX-DIAG-007 (amendment A-20): the named reviewer's own preliminary result for a case held for a
  // person (no active policy). The command presents it in the same transaction (`presentResult`).
  row('REVIEWING', 'concludeHeldCaseWithResult', 'PRELIMINARY_RESULT_READY'),
  row('PRELIMINARY_RESULT_READY', 'presentResult', 'CUSTOMER_DECISION'),
  row('CUSTOMER_DECISION', 'closeCase', 'CLOSED'),
  ...CANCELLABLE.map((from) => row(from, 'cancelCase', 'CANCELLED')),
]);

export function isLegalCaseTransition(
  from: CaseStatus,
  operation: CaseOperation,
  to: CaseStatus,
): boolean {
  return CASE_TRANSITIONS.some((t) => t.from === from && t.operation === operation && t.to === to);
}

/** The operations the table allows in `from`; empty for a terminal state. */
export function legalOperations(from: CaseStatus): readonly CaseOperation[] {
  return Object.freeze([
    ...new Set(CASE_TRANSITIONS.filter((t) => t.from === from).map((t) => t.operation)),
  ]);
}

export interface ReviewTransition {
  readonly from: ReviewStatus;
  readonly operation:
    | 'startHumanReview'
    | 'takeOverHumanReview'
    | 'completeHumanReview'
    | 'closeWithSafetyGuidance'
    | 'concludeHeldCaseWithResult';
  readonly to: ReviewStatus;
}

/** `COMPLETED` is terminal (decision D-10). */
export const REVIEW_TRANSITIONS: readonly ReviewTransition[] = Object.freeze([
  Object.freeze({ from: 'REQUESTED', operation: 'startHumanReview', to: 'IN_PROGRESS' } as const),
  Object.freeze({
    from: 'IN_PROGRESS',
    operation: 'takeOverHumanReview',
    to: 'IN_PROGRESS',
  } as const),
  Object.freeze({
    from: 'IN_PROGRESS',
    operation: 'completeHumanReview',
    to: 'COMPLETED',
  } as const),
  Object.freeze({
    from: 'IN_PROGRESS',
    operation: 'closeWithSafetyGuidance',
    to: 'COMPLETED',
  } as const),
  Object.freeze({
    from: 'IN_PROGRESS',
    operation: 'concludeHeldCaseWithResult',
    to: 'COMPLETED',
  } as const),
]);
