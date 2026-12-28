import { AppError } from '@fixora/platform-errors';

import type {
  AIAnalysisAggregate,
  DiagnosticCase,
  HumanReview,
  MediaAsset,
} from '../aggregates/model.js';
import {
  DIAGNOSIS_ACTOR_NOT_PERMITTED,
  DIAGNOSIS_CASE_HELD,
  DIAGNOSIS_CASE_NOT_HELD,
  DIAGNOSIS_INVALID_STATE_TRANSITION,
  DIAGNOSIS_NOT_HELD_FOR_PERSON,
  DIAGNOSIS_NOT_SAFETY_CASE,
  DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT,
  DIAGNOSIS_REVIEW_COMPLETED,
  DIAGNOSIS_SAFETY_ESCALATION_ACTIVE,
  DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED,
} from '../errors/diagnosis-errors.js';
import { isDate, isText, isUuid } from '../value-objects/checks.js';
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
 * - `routeHeldCaseToReview` moves a held case from `MEDIA_PROCESSING`, or an unpublished result of a
 *   case whose check does not allow one (G-HO-004-1), to `REVIEW_REQUIRED`. It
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
  /**
   * The stored outcome. Absent (a caller that has only the two fields above) it is read as `review`
   * when no policy was active and as `deny` otherwise, the stricter reading.
   */
  readonly outcome?: 'allow' | 'deny' | 'review';
}

/**
 * The refusal of the safety check, the single definition (plan D-2): a stored check that does not
 * allow a result, or none at all. This is the rule `StartAnalysis` applies; absent fails closed.
 */
export const safetyCheckRefused = (check: SafetyCheckFacts | undefined): boolean =>
  check?.allowsResult !== true;

/**
 * The two kinds of safety hold (amendments A-20 and A-25; founder decision of round 4, decision 2,
 * extended by round 5, decision 2). `HELD_FOR_PERSON`: the latest stored check exists, did not allow a
 * result and has the outcome `review`, whether or not a policy was active (no policy stores a
 * `review`; so does a policy that asks for review). `REFUSED`: a `deny`, and an absent check (fail
 * closed). A check that allows is `NONE`. Neither hold sends the case to AI analysis.
 */
export type SafetyHold = 'NONE' | 'HELD_FOR_PERSON' | 'REFUSED';

export function safetyHoldOf(check: SafetyCheckFacts | undefined): SafetyHold {
  if (check === undefined) return 'REFUSED';
  if (check.allowsResult) return 'NONE';
  const outcome = check.outcome ?? (check.policyName === null ? 'review' : 'deny');
  return outcome === 'review' ? 'HELD_FOR_PERSON' : 'REFUSED';
}

/**
 * The evidence floor of a written result (A-27, founder round 5 decision 4): how many uploaded
 * assets are usable (verified, processed, active) and how many uploads are still in progress. A
 * failed or rejected upload is neither: it does not block good evidence beside it.
 */
export function evidenceFloor(assets: readonly MediaAsset[]): {
  readonly usable: number;
  readonly inProgress: number;
} {
  const uploaded = assets.filter((a) => a.sourceAssetId === null);
  return Object.freeze({
    usable: uploaded.filter(
      (a) =>
        a.processingStatus === 'PROCESSED' &&
        a.verifiedAt !== null &&
        a.deletionStatus === 'ACTIVE',
    ).length,
    inProgress: uploaded.filter(
      (a) =>
        a.processingStatus === 'PENDING_UPLOAD' ||
        a.processingStatus === 'UPLOADED' ||
        a.processingStatus === 'PROCESSING',
    ).length,
  });
}

const isFailed = (a: MediaAsset): boolean =>
  a.processingStatus === 'FAILED' ||
  (a.processingStatus === 'REJECTED' && a.processingFailureCode !== null);

/** The kind an upload replaces another of: its object class (from the key) and media family. */
const mediaFamily = (a: MediaAsset): string =>
  `${/\/(original|audio)\//.exec(a.objectKey)?.[1] ?? 'unknown'}:${a.contentType.split('/')[0] ?? ''}`;

/**
 * A media asset that failed or was rejected by validation and was **not replaced** (A-13, A-21). An
 * abandoned upload carries no failure code and is no failure. A failed asset is replaced when an
 * asset of the same kind (the same object class and media family) is `PROCESSED` and was verified
 * strictly later; a missing timestamp fails closed (not replaced), and an in-flight replacement does
 * not count, a deleted or deletion-pending object does not count, so a bad upload followed by a good
 * one does not hold a case for good.
 */
export function mediaFailed(assets: readonly MediaAsset[]): boolean {
  const uploaded = assets.filter((a) => a.sourceAssetId === null);
  return uploaded.some(
    (failed) =>
      isFailed(failed) &&
      !uploaded.some(
        (other) =>
          other.id !== failed.id &&
          mediaFamily(other) === mediaFamily(failed) &&
          other.processingStatus === 'PROCESSED' &&
          other.deletionStatus === 'ACTIVE' &&
          other.verifiedAt !== null &&
          failed.verifiedAt !== null &&
          other.verifiedAt.getTime() > failed.verifiedAt.getTime(),
      ),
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
  // NOTE (FIX-DIAG-007 review): a case held for a person (no active policy, A-20) is `REFUSED` here
  // too, because this reads `safetyCheckRefused`, which is true for any check that did not allow. A
  // future cancel command therefore cannot cancel it either; that is the safe reading and changes
  // only if a decision says a household may cancel a case a person has not yet concluded.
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
  // a result that waits to be published is held by its safety check alone, not by a bad upload
  const failed = c.status === 'MEDIA_PROCESSING' && mediaFailed(input.assets);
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

export interface ConcludeHeldInput {
  /** The acting user. A system actor never reaches here: the command accepts only a user. */
  readonly actorUserId: string;
  /** CONFIDENTIAL; kept on the review, never copied into the record. */
  readonly notes: string | null;
  readonly completedAt: Date;
  readonly analyses: readonly AIAnalysisAggregate[];
  /** The latest stored safety check, or `undefined` when none was stored. */
  readonly check: SafetyCheckFacts | undefined;
  /** The case's media assets, for the evidence floor (A-27). */
  readonly assets: readonly MediaAsset[];
}

/**
 * A-20, A-25, A-27. The named reviewer concludes a case held for a person (no active policy) with a result they
 * write. `REVIEWING` to `PRELIMINARY_RESULT_READY`; the review `IN_PROGRESS` to `COMPLETED` with
 * outcome `RESULT_READY`. It stores and changes no check, and does not send the case to AI analysis.
 * A recorded escalation is refused first (A-15); a refused check is `DIAGNOSIS_CASE_HELD`; a case
 * whose check allowed is not held for a person and uses `completeHumanReview`.
 */
export function concludeHeldCaseWithResult(
  c: DiagnosticCase,
  review: HumanReview,
  input: ConcludeHeldInput,
): ReviewOperationResult {
  const operation = 'concludeHeldCaseWithResult';
  assertCase(c, operation);
  assertReview(review, operation);
  if (!isUuid(input.actorUserId) || review.reviewerUserId !== input.actorUserId) {
    throw new AppError(DIAGNOSIS_ACTOR_NOT_PERMITTED);
  }
  requireLegalOperation(c, operation);
  if (review.diagnosticCaseId !== c.id) throw recordMismatch();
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
  if (escalationRecorded(input.analyses)) throw new AppError(DIAGNOSIS_SAFETY_ESCALATION_ACTIVE);
  const hold = safetyHoldOf(input.check);
  if (hold === 'REFUSED') throw new AppError(DIAGNOSIS_CASE_HELD);
  if (hold === 'NONE') throw new AppError(DIAGNOSIS_NOT_HELD_FOR_PERSON);
  // A-27: a written result needs evidence to stand on and no upload still arriving
  const floor = evidenceFloor(input.assets);
  if (floor.inProgress > 0) {
    throw new AppError(DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT, {
      details: { reason: 'UPLOAD_IN_PROGRESS' },
    });
  }
  if (floor.usable === 0) {
    throw new AppError(DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT, {
      details: { reason: 'NO_USABLE_MEDIA' },
    });
  }
  const transition = transitionRecord(c, operation, 'PRELIMINARY_RESULT_READY', {
    reviewId: review.id,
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
      outcome: 'RESULT_READY' as const,
      reviewerNotes: input.notes ?? review.reviewerNotes,
      completedAt: input.completedAt,
    }),
  });
}
