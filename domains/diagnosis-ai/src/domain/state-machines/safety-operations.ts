import { AppError } from '@fixora/platform-errors';

import type {
  AIAnalysisAggregate,
  DiagnosticCase,
  HumanReview,
  MediaAsset,
} from '../aggregates/model.js';
import {
  DIAGNOSIS_ACTOR_NOT_PERMITTED,
  DIAGNOSIS_CASE_NOT_HELD,
  DIAGNOSIS_INVALID_STATE_TRANSITION,
  DIAGNOSIS_NOT_SAFETY_CASE,
  DIAGNOSIS_REVIEW_COMPLETED,
  DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED,
} from '../errors/diagnosis-errors.js';
import { isDate, isUuid } from '../value-objects/checks.js';
import type { SafetyGuidanceRef } from '../value-objects/vocabulary.js';
import { escalationRecorded } from './case-operations.js';
import type { ReviewOperationResult } from './review-operations.js';
import {
  type CaseTransitionRecord,
  type ClosureBasis,
  type FallbackReason,
  type RouteBasis,
  assertCase,
  assertReview,
  recordMismatch,
  requireLegalOperation,
  transitionRecord,
} from './operation-support.js';
import { type DiagnosisSettings, assertSettings, isApprovedSafetyGuidance } from './settings.js';

/**
 * The safety operations of FIX-DIAG-005 (specification amendments A-12 to A-15; founder decisions
 * of 2026-11-05). SERVICE-ONLY, like the operations of FIX-DIAG-003: they trust the facts their
 * caller read (the latest stored safety check, the media assets, the analyses) and are pure.
 *
 * - `routeHeldCaseToReview` moves a held case from `MEDIA_PROCESSING` to `REVIEW_REQUIRED`. It
 *   stores no check and changes none: the refusal is read, unchanged, before and after.
 * - `closeWithSafetyGuidance` is the only operation that ends a safety-sticky case. The reviewer is
 *   a recorded person (the user the review names), the guidance reference must be approved, and the
 *   case becomes `CLOSED`: never a result, so nothing here reaches `PRELIMINARY_RESULT_READY`.
 *
 * No hazard, severity, threshold or guidance wording is here: those are open (OD-W2-04).
 */

/** The facts of the latest stored safety check these operations read (absent: none was stored). */
export interface SafetyCheckFacts {
  readonly allowsResult: boolean;
  /** Null when no policy was active when the check was taken. */
  readonly policyName: string | null;
}

/**
 * The refusal of the safety check, the single definition (plan D-2): a stored check that does not
 * allow a result, or none at all. This is the rule `StartAnalysis` applies; absent fails closed.
 */
export const safetyCheckRefused = (check: SafetyCheckFacts | undefined): boolean =>
  check?.allowsResult !== true;

/** A media asset that failed or was rejected by validation (A-13). An abandoned upload has no code. */
export function mediaFailed(assets: readonly MediaAsset[]): boolean {
  return assets.some(
    (a) =>
      a.sourceAssetId === null &&
      (a.processingStatus === 'FAILED' ||
        (a.processingStatus === 'REJECTED' && a.processingFailureCode !== null)),
  );
}

/** Statuses in which a case has been submitted, so an absent or refusing check means it is held. */
const SUBMITTED_STATUSES: readonly DiagnosticCase['status'][] = [
  'SUBMITTED',
  'MEDIA_PROCESSING',
  'REVIEW_REQUIRED',
  'REVIEWING',
];

/**
 * What makes cancelling a case unsafe (A-15): a recorded escalation, or a refused check on a case
 * that has been submitted. `null` when the case may be cancelled by the table alone.
 */
export function stickySafety(
  c: DiagnosticCase,
  analyses: readonly AIAnalysisAggregate[],
  check: SafetyCheckFacts | undefined,
): 'ESCALATION' | 'REFUSED' | null {
  if (escalationRecorded(analyses)) return 'ESCALATION';
  if (SUBMITTED_STATUSES.includes(c.status) && safetyCheckRefused(check)) return 'REFUSED';
  return null;
}

export interface RouteHeldInput {
  readonly check: SafetyCheckFacts | undefined;
  readonly assets: readonly MediaAsset[];
}

/** A-13. Refused with `DIAGNOSIS_CASE_NOT_HELD` unless the check refused or a media asset failed. */
export function routeHeldCaseToReview(
  c: DiagnosticCase,
  input: RouteHeldInput,
): { readonly state: ReviewOperationResult['state']; readonly transition: CaseTransitionRecord } {
  const operation = 'routeHeldCaseToReview';
  assertCase(c, operation);
  requireLegalOperation(c, operation);
  const refused = safetyCheckRefused(input.check);
  const failed = mediaFailed(input.assets);
  if (!refused && !failed) throw new AppError(DIAGNOSIS_CASE_NOT_HELD);
  const bases: RouteBasis[] = [];
  const reasons: FallbackReason[] = [];
  if (refused) {
    bases.push('SAFETY_CHECK_NOT_ALLOWED');
    // a check taken with no active policy names none; one that names a policy refused by it
    reasons.push(
      (input.check?.policyName ?? null) === null
        ? 'NO_ACTIVE_SAFETY_POLICY'
        : 'SAFETY_POLICY_BLOCKS_RESULT',
    );
  }
  if (failed) bases.push('MEDIA_FAILED');
  const transition = transitionRecord(c, operation, 'REVIEW_REQUIRED', {
    routeBases: bases,
    fallbackReasons: reasons,
  });
  return Object.freeze({
    state: Object.freeze({
      case: Object.freeze({ id: c.id, status: transition.to, version: c.version }),
    }),
    transition,
  });
}

export interface CloseWithGuidanceInput {
  /** The acting user. A system actor never reaches here: the command accepts only a user. */
  readonly actorUserId: string;
  readonly guidance: SafetyGuidanceRef;
  readonly completedAt: Date;
  readonly analyses: readonly AIAnalysisAggregate[];
  /** True when the latest stored check refused the case or none exists. */
  readonly checkRefused: boolean;
  readonly settings: DiagnosisSettings;
}

/** A-12. The one operation that ends a safety-sticky case; the case is `CLOSED`, never a result. */
export function closeWithSafetyGuidance(
  c: DiagnosticCase,
  review: HumanReview,
  input: CloseWithGuidanceInput,
): ReviewOperationResult {
  const operation = 'closeWithSafetyGuidance';
  assertCase(c, operation);
  assertReview(review, operation);
  assertSettings(input.settings, operation);
  // the reviewer is a recorded person: the user the review names, nobody else, no system actor
  if (!isUuid(input.actorUserId) || review.reviewerUserId !== input.actorUserId) {
    throw new AppError(DIAGNOSIS_ACTOR_NOT_PERMITTED);
  }
  requireLegalOperation(c, operation);
  if (review.diagnosticCaseId !== c.id) throw recordMismatch();
  if (!isDate(input.completedAt)) throw new TypeError(`${operation}: completedAt must be a Date`);
  if (review.status === 'COMPLETED') throw new AppError(DIAGNOSIS_REVIEW_COMPLETED);
  if (review.status !== 'IN_PROGRESS') {
    throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
      details: { from: review.status, operation },
    });
  }
  const basis: ClosureBasis | null = escalationRecorded(input.analyses)
    ? 'SAFETY_ESCALATION_RECORDED'
    : input.checkRefused
      ? 'SAFETY_CHECK_NOT_ALLOWED'
      : null;
  if (basis === null) throw new AppError(DIAGNOSIS_NOT_SAFETY_CASE);
  if (!isApprovedSafetyGuidance(input.settings, input.guidance)) {
    throw new AppError(DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED);
  }
  const guidance: SafetyGuidanceRef = Object.freeze({
    id: input.guidance.id,
    version: input.guidance.version,
  });
  const transition = transitionRecord(c, operation, 'CLOSED', {
    reviewId: review.id,
    closureBasis: basis,
    guidance,
  });
  return Object.freeze({
    state: Object.freeze({
      case: Object.freeze({ id: c.id, status: transition.to, version: c.version }),
    }),
    transition,
    review: Object.freeze({
      id: review.id,
      version: review.version,
      status: 'COMPLETED' as const,
      reviewerUserId: review.reviewerUserId,
      outcome: 'SAFETY_ESCALATION' as const,
      reviewerNotes: review.reviewerNotes,
      completedAt: input.completedAt,
      safetyGuidance: guidance,
    }),
  });
}
