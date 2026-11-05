import { AppError } from '@fixora/platform-errors';

import type { DiagnosticCase, HumanReview } from '../aggregates/model.js';
import {
  DIAGNOSIS_INVALID_STATE_TRANSITION,
  DIAGNOSIS_RECORD_MISMATCH,
} from '../errors/diagnosis-errors.js';
import { isRecord } from '../value-objects/checks.js';
import type { CaseStatus, SafetyGuidanceRef } from '../value-objects/vocabulary.js';
import type { AnalysisFailureReason } from './analysis-input.js';
import { type CaseOperation, isLegalCaseTransition, legalOperations } from './transitions.js';

/**
 * What the FIX-DIAG-003 operations share (plan D-12 to D-14): the transition record, the table
 * lookup that every operation passes through, and the closed fallback reasons. Pure and
 * synchronous: no clock is read and no id is generated; times and ids are inputs.
 */

/** Why an operation chose `REVIEW_REQUIRED` instead of the result it was asked for (G-2 to G-5). */
export const FALLBACK_REASONS = Object.freeze([
  'SAFETY_ESCALATION_RECORDED',
  'SAFETY_FINDING_PRESENT',
  'NO_ACTIVE_SAFETY_POLICY',
  'SAFETY_POLICY_BLOCKS_RESULT',
  'EVIDENCE_RETURN_NOT_ALLOWED',
] as const);
export type FallbackReason = (typeof FALLBACK_REASONS)[number];

/** Why `routeHeldCaseToReview` moved the case (amendment A-13): closed values, never free text. */
export const ROUTE_BASES = Object.freeze(['SAFETY_CHECK_NOT_ALLOWED', 'MEDIA_FAILED'] as const);
export type RouteBasis = (typeof ROUTE_BASES)[number];

/** What made the case safety-sticky when `closeWithSafetyGuidance` ended it (amendment A-12). */
export const CLOSURE_BASES = Object.freeze([
  'SAFETY_ESCALATION_RECORDED',
  'SAFETY_CHECK_NOT_ALLOWED',
] as const);
export type ClosureBasis = (typeof CLOSURE_BASES)[number];

/**
 * The safety policy decision FIX-DIAG-002 obtained (G-4, invariant 3). `allowsResult` is the
 * explicit mapping of that decision: `true` only when the policy permits a model result to reach
 * the customer; `false` for a deny, a review outcome or anything else. A `null` reference means no
 * active safety policy. Either `null` or `allowsResult: false` sends `RESULT_READY` to human review.
 * What each Trust & Risk decision maps to is FIX-DIAG-002's and OD-W2-04's; none is decided here.
 */
export interface SafetyPolicyRef {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly allowsResult: boolean;
}

/**
 * What an operation did, for the command layer's audit and FIX-DIAG-004's events, without a
 * reload: closed values and ids only, never an answer, a transcript, a note or a media key.
 * `versionRead` is the case version the operation read.
 */
export interface CaseTransitionRecord {
  readonly operation: CaseOperation;
  readonly caseId: string;
  readonly versionRead: number;
  readonly from: CaseStatus;
  readonly to: CaseStatus;
  /** Why the case went to review rather than the requested result; empty when it did not. */
  readonly fallbackReasons: readonly FallbackReason[];
  /** True when the case entered `REVIEW_REQUIRED`: the command layer creates the `REQUESTED` review. */
  readonly reviewRequested: boolean;
  /** `applyAnalysisFailure` only: why no result was produced. Retry belongs to the job layer. */
  readonly failureReason: AnalysisFailureReason | null;
  readonly analysisId: string | null;
  readonly reviewId: string | null;
  /** `cancelCase` only: the review left open, for the command layer to decide on. */
  readonly openReviewId: string | null;
  readonly safetyPolicy: SafetyPolicyRef | null;
  /** `routeHeldCaseToReview` only: why the case was held (A-13). Empty otherwise. */
  readonly routeBases: readonly RouteBasis[];
  /** `closeWithSafetyGuidance` only: why the case was safety-sticky (A-12). */
  readonly closureBasis: ClosureBasis | null;
  /** `closeWithSafetyGuidance` only: the approved guidance reference (a reference, never text). */
  readonly guidance: SafetyGuidanceRef | null;
}

export function assertCase(value: DiagnosticCase, operation: string): void {
  if (!isRecord(value) || typeof value.id !== 'string' || !Number.isSafeInteger(value.version)) {
    throw new TypeError(`${operation}: case must be a DiagnosticCase`);
  }
}

/** Refuses a pair the table does not hold; the first check of every operation. */
export function requireLegalOperation(c: DiagnosticCase, operation: CaseOperation): void {
  if (!legalOperations(c.status).includes(operation)) {
    throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
      details: { from: c.status, operation },
    });
  }
}

/** Builds the record after proving the move is a table row (the code can never leave the table). */
export function transitionRecord(
  c: DiagnosticCase,
  operation: CaseOperation,
  to: CaseStatus,
  extra: Partial<
    Pick<
      CaseTransitionRecord,
      | 'fallbackReasons'
      | 'failureReason'
      | 'analysisId'
      | 'reviewId'
      | 'openReviewId'
      | 'safetyPolicy'
      | 'routeBases'
      | 'closureBasis'
      | 'guidance'
    >
  > = {},
): CaseTransitionRecord {
  if (!isLegalCaseTransition(c.status, operation, to)) {
    throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
      details: { from: c.status, operation },
    });
  }
  return Object.freeze({
    operation,
    caseId: c.id,
    versionRead: c.version,
    from: c.status,
    to,
    fallbackReasons: Object.freeze([...(extra.fallbackReasons ?? [])]),
    reviewRequested: to === 'REVIEW_REQUIRED',
    failureReason: extra.failureReason ?? null,
    analysisId: extra.analysisId ?? null,
    reviewId: extra.reviewId ?? null,
    openReviewId: extra.openReviewId ?? null,
    safetyPolicy: extra.safetyPolicy ?? null,
    routeBases: Object.freeze([...(extra.routeBases ?? [])]),
    closureBasis: extra.closureBasis ?? null,
    guidance: extra.guidance ?? null,
  });
}

export const recordMismatch = (): AppError => new AppError(DIAGNOSIS_RECORD_MISMATCH);

export function assertReview(value: HumanReview, operation: string): void {
  if (!isRecord(value) || typeof value.id !== 'string' || !Number.isSafeInteger(value.version)) {
    throw new TypeError(`${operation}: review must be a HumanReview`);
  }
}
