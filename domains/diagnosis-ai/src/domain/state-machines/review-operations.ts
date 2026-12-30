import { AppError } from '@fixora/platform-errors';

import type { DiagnosticCase, HumanReview, HumanReviewState } from '../aggregates/model.js';
import {
  DIAGNOSIS_CASE_HELD,
  DIAGNOSIS_INVALID_STATE_TRANSITION,
  DIAGNOSIS_REVIEW_COMPLETED,
  DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE,
  DIAGNOSIS_SAFETY_ESCALATION_ACTIVE,
} from '../errors/diagnosis-errors.js';
import { isDate, isText, isUuid } from '../value-objects/checks.js';
import { type AnalysisOutcome, isAnalysisOutcome } from '../value-objects/vocabulary.js';
import {
  type CaseHistory,
  type CaseOperationResult,
  escalationRecorded,
  evidenceReturns,
} from './case-operations.js';
import {
  type CaseTransitionRecord,
  assertCase,
  assertReview,
  recordMismatch,
  requireLegalOperation,
  transitionRecord,
} from './operation-support.js';
import type { SafetyHold } from './safety-operations.js';
import { type DiagnosisSettings, assertSettings, evidenceReturnAllowed } from './settings.js';

/**
 * The review-bound operations (plan section 2, decisions D-4, D-5, D-10, D-13). They move the case
 * and the review together: the result carries both next states, and the service saves the review
 * first and the case second in one transaction, each by compare-and-set on the version it read.
 */

export interface ReviewOperationResult extends CaseOperationResult {
  readonly review: HumanReviewState;
}

function reviewState(review: HumanReview, change: Partial<HumanReviewState>): HumanReviewState {
  return Object.freeze({
    id: review.id,
    version: review.version,
    status: review.status,
    reviewerUserId: review.reviewerUserId,
    outcome: review.outcome,
    reviewerNotes: review.reviewerNotes,
    completedAt: review.completedAt,
    ...change,
  });
}

function belongs(c: DiagnosticCase, review: HumanReview): void {
  if (review.diagnosticCaseId !== c.id) throw recordMismatch();
}

function combine(
  c: DiagnosticCase,
  record: CaseTransitionRecord,
  review: HumanReviewState,
): ReviewOperationResult {
  return Object.freeze({
    state: Object.freeze({
      case: Object.freeze({ id: c.id, status: record.to, version: c.version }),
    }),
    transition: record,
    review,
  });
}

/** `REVIEW_REQUIRED` to `REVIEWING` and `REQUESTED` to `IN_PROGRESS`. Exclusive on both versions. */
export function startHumanReview(
  c: DiagnosticCase,
  review: HumanReview,
  reviewerUserId: string,
): ReviewOperationResult {
  const operation = 'startHumanReview';
  assertCase(c, operation);
  assertReview(review, operation);
  requireLegalOperation(c, operation);
  belongs(c, review);
  if (!isUuid(reviewerUserId)) throw new TypeError(`${operation}: reviewerUserId must be a uuid`);
  if (review.status === 'COMPLETED') throw new AppError(DIAGNOSIS_REVIEW_COMPLETED);
  if (review.status !== 'REQUESTED') {
    throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
      details: { from: review.status, operation },
    });
  }
  return combine(
    c,
    transitionRecord(c, operation, 'REVIEWING', { reviewId: review.id }),
    reviewState(review, { status: 'IN_PROGRESS', reviewerUserId }),
  );
}

/**
 * A-57. The review names another person from now on; the case stays `REVIEWING` and the review
 * `IN_PROGRESS`, both at a new version. Nothing else of the review changes. That the replaced person is
 * not independent of the case is the command's to prove; the rule here is that it is still they whom
 * the review names.
 */
export function takeOverHumanReview(
  c: DiagnosticCase,
  review: HumanReview,
  input: { readonly reviewerUserId: string; readonly replacedUserId: string },
): ReviewOperationResult {
  const operation = 'takeOverHumanReview';
  assertCase(c, operation);
  assertReview(review, operation);
  requireLegalOperation(c, operation);
  belongs(c, review);
  if (!isUuid(input.reviewerUserId) || input.reviewerUserId === input.replacedUserId) {
    throw new TypeError(`${operation}: reviewerUserId must be the uuid of another person`);
  }
  if (review.status === 'COMPLETED') throw new AppError(DIAGNOSIS_REVIEW_COMPLETED);
  if (review.status !== 'IN_PROGRESS' || review.reviewerUserId !== input.replacedUserId) {
    throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
      details: { from: review.status, operation },
    });
  }
  return combine(
    c,
    transitionRecord(c, operation, 'REVIEWING', { reviewId: review.id }),
    reviewState(review, { reviewerUserId: input.reviewerUserId }),
  );
}

export interface CompleteHumanReviewInput {
  readonly outcome: AnalysisOutcome;
  /** CONFIDENTIAL; never copied into the record. */
  readonly notes: string | null;
  readonly completedAt: Date;
  readonly history: CaseHistory;
  readonly settings: DiagnosisSettings;
  /**
   * What the latest stored safety check makes of the case (A-13, A-25, A-26). A reviewer cannot clear
   * a hold: `REFUSED` (a deny, an absent check) is closed only by the safety close; a case
   * `HELD_FOR_PERSON` is concluded with `ConcludeHeldCaseWithResult` or sent back for more evidence
   * here. Neither gets a result from this operation.
   */
  readonly hold: SafetyHold;
}

/**
 * `REVIEWING` to the case's next state and `IN_PROGRESS` to `COMPLETED`. A review completes
 * `RESULT_READY` or `MORE_EVIDENCE_REQUIRED`; every other outcome is unroutable (D-5), and a
 * `RESULT_READY` on a case with a recorded escalation is refused (D-4). Both refusals write nothing.
 */
export function completeHumanReview(
  c: DiagnosticCase,
  review: HumanReview,
  input: CompleteHumanReviewInput,
): ReviewOperationResult {
  const operation = 'completeHumanReview';
  assertCase(c, operation);
  assertReview(review, operation);
  requireLegalOperation(c, operation);
  belongs(c, review);
  assertSettings(input.settings, operation);
  if (!isAnalysisOutcome(input.outcome)) {
    throw new TypeError(`${operation}: outcome must be a known outcome`);
  }
  if (!isDate(input.completedAt)) throw new TypeError(`${operation}: completedAt must be a Date`);
  if (input.notes !== null && !isText(input.notes, 20_000)) {
    throw new TypeError(`${operation}: notes must be text or null`);
  }
  if (review.status === 'COMPLETED') throw new AppError(DIAGNOSIS_REVIEW_COMPLETED);
  if (review.status !== 'IN_PROGRESS') {
    throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
      details: { from: review.status, operation },
    });
  }
  const done = reviewState(review, {
    status: 'COMPLETED',
    outcome: input.outcome,
    reviewerNotes: input.notes ?? review.reviewerNotes,
    completedAt: input.completedAt,
  });
  const base = { reviewId: review.id };
  // A-15: an escalated case leaves review only through the safety close, never for capture or a
  // result; A-13: a refused case is not cleared by a review. Both refuse before any outcome rule.
  if (
    (input.outcome === 'RESULT_READY' || input.outcome === 'MORE_EVIDENCE_REQUIRED') &&
    escalationRecorded(input.history.analyses)
  ) {
    throw new AppError(DIAGNOSIS_SAFETY_ESCALATION_ACTIVE);
  }
  // RESULT_READY: any hold (the result of a held case is ConcludeHeldCaseWithResult, which asks for
  // the evidence floor); MORE_EVIDENCE_REQUIRED: only a refused case cannot go back (A-26)
  if (
    (input.outcome === 'RESULT_READY' && input.hold !== 'NONE') ||
    (input.outcome === 'MORE_EVIDENCE_REQUIRED' && input.hold === 'REFUSED')
  ) {
    throw new AppError(DIAGNOSIS_CASE_HELD);
  }
  if (input.outcome === 'RESULT_READY') {
    return combine(c, transitionRecord(c, operation, 'PRELIMINARY_RESULT_READY', base), done);
  }
  if (
    input.outcome === 'MORE_EVIDENCE_REQUIRED' &&
    evidenceReturnAllowed(
      evidenceReturns(input.history.analyses, input.history.reviews),
      input.settings,
    )
  ) {
    return combine(c, transitionRecord(c, operation, 'DRAFT', base), done);
  }
  throw new AppError(DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE);
}
