import { AppError } from '@fixora/platform-errors';

import {
  DIAGNOSIS_ANALYSIS_STALE,
  DIAGNOSIS_CASE_HELD,
  DIAGNOSIS_SAFETY_ESCALATION_ACTIVE,
} from '../errors/diagnosis-errors.js';
import type {
  AIAnalysisAggregate,
  DiagnosticCase,
  DiagnosticCaseState,
  HumanReview,
} from '../aggregates/model.js';
import { isUuid } from '../value-objects/checks.js';
import { type AnalysisOutcome, isAnalysisOutcome } from '../value-objects/vocabulary.js';
import { type AnalysisFailureReason, isAnalysisFailureReason } from './analysis-input.js';
import {
  type CaseTransitionRecord,
  type FallbackReason,
  type SafetyPolicyRef,
  assertCase,
  recordMismatch,
  requireLegalOperation,
  transitionRecord,
} from './operation-support.js';
import { type DiagnosisSettings, assertSettings, evidenceReturnAllowed } from './settings.js';

/**
 * SERVICE-ONLY. These operations trust the history their caller reads (the earlier analyses and
 * reviews of the case, and the case itself). They are pure and unit-tested, but only
 * `application/commands/transition-service.ts` loads that history from the repositories inside the
 * transaction; `contracts/public.ts` exports none of them. Do not import them from a command,
 * controller or job: go through the service (FIX-DIAG-003 review fix 4).
 *
 * The `DiagnosticCase` operations of FIX-DIAG-003 (plan section 2). Each is a pure function of the
 * loaded case and its input: it returns the next `DiagnosticCaseState` (the case version it read,
 * for the compare-and-set save) and a transition record, or throws a stable `AppError` and has
 * written nothing. No controller or job sets a status: this is the only code that picks a target.
 * The review-bound operations (`startHumanReview`, `completeHumanReview`) are in
 * `review-operations.ts`.
 */

export interface CaseOperationResult {
  readonly state: DiagnosticCaseState;
  readonly transition: CaseTransitionRecord;
}

/** The earlier records of the case that guards G-3 and G-5 read, newest or oldest in any order. */
export interface CaseHistory {
  readonly analyses: readonly AIAnalysisAggregate[];
  readonly reviews: readonly HumanReview[];
}

function result(c: DiagnosticCase, transition: CaseTransitionRecord): CaseOperationResult {
  return Object.freeze({
    state: Object.freeze({
      case: Object.freeze({ id: c.id, status: transition.to, version: c.version }),
    }),
    transition,
  });
}

function simple(
  c: DiagnosticCase,
  operation:
    'submitCase' | 'startMediaProcessing' | 'startAnalysis' | 'presentResult' | 'closeCase',
  to: DiagnosticCase['status'],
): CaseOperationResult {
  assertCase(c, operation);
  requireLegalOperation(c, operation);
  return result(c, transitionRecord(c, operation, to));
}

/** G-0: no completeness rule here (OD-W2-02 limits and intake validation are FIX-DIAG-002's). */
export const submitCase = (c: DiagnosticCase): CaseOperationResult =>
  simple(c, 'submitCase', 'SUBMITTED');

export const startMediaProcessing = (c: DiagnosticCase): CaseOperationResult =>
  simple(c, 'startMediaProcessing', 'MEDIA_PROCESSING');

/** Exclusive: the save compares the case version, so of two concurrent calls one wins. */
export const startAnalysis = (c: DiagnosticCase): CaseOperationResult =>
  simple(c, 'startAnalysis', 'ANALYZING');

export const presentResult = (c: DiagnosticCase): CaseOperationResult =>
  simple(c, 'presentResult', 'CUSTOMER_DECISION');

export const closeCase = (c: DiagnosticCase): CaseOperationResult =>
  simple(c, 'closeCase', 'CLOSED');

/**
 * Cancels from any non-terminal state unless the case is safety-sticky (A-15). `openReview` is the case's review that is not `COMPLETED`,
 * if any: it stays open and is named in the record for the command layer (decision D-8).
 */
export function cancelCase(
  c: DiagnosticCase,
  openReview?: Pick<HumanReview, 'id' | 'status'>,
  sticky: 'ESCALATION' | 'REFUSED' | null = null,
): CaseOperationResult {
  assertCase(c, 'cancelCase');
  requireLegalOperation(c, 'cancelCase');
  // FIX-DIAG-005 A-15: a safety-sticky case is ended only by the named reviewer's close, so a
  // cancel (which would hide it from its reviewer) is refused. The service computes `sticky`.
  if (sticky === 'ESCALATION') throw new AppError(DIAGNOSIS_SAFETY_ESCALATION_ACTIVE);
  if (sticky === 'REFUSED') throw new AppError(DIAGNOSIS_CASE_HELD);
  const open = openReview !== undefined && openReview.status !== 'COMPLETED' ? openReview.id : null;
  return result(c, transitionRecord(c, 'cancelCase', 'CANCELLED', { openReviewId: open }));
}

/** G-3: a safety escalation recorded by any analysis in `analyses`. */
export const escalationRecorded = (analyses: readonly AIAnalysisAggregate[]): boolean =>
  analyses.some((a) => a.analysis.outcome === 'SAFETY_ESCALATION');

/** G-5: returns to capture so far: earlier `MORE_EVIDENCE_REQUIRED` analyses and completed reviews. */
export function evidenceReturns(
  analyses: readonly AIAnalysisAggregate[],
  reviews: readonly HumanReview[],
): number {
  return (
    analyses.filter((a) => a.analysis.outcome === 'MORE_EVIDENCE_REQUIRED').length +
    reviews.filter((r) => r.status === 'COMPLETED' && r.outcome === 'MORE_EVIDENCE_REQUIRED').length
  );
}

export interface ApplyAnalysisResultInput {
  /** The recorded, validated analysis (the repository enforces invariant 2). */
  readonly analysis: AIAnalysisAggregate;
  readonly history: CaseHistory;
  /** G-4: the active safety policy FIX-DIAG-002 obtained, or `null` when there is none. */
  readonly safetyPolicy: SafetyPolicyRef | null;
  readonly settings: DiagnosisSettings;
}

/**
 * The outcome-to-next-state rule (plan section 2): each outcome leads to exactly one next state for
 * the inputs given, and a guard that fails sends the case to `REVIEW_REQUIRED`, never to a result.
 */
export function applyAnalysisResult(
  c: DiagnosticCase,
  input: ApplyAnalysisResultInput,
): CaseOperationResult {
  const operation = 'applyAnalysisResult';
  assertCase(c, operation);
  requireLegalOperation(c, operation);
  const { analysis, history, safetyPolicy, settings } = input;
  assertSettings(settings, operation);
  if (
    analysis.analysis.diagnosticCaseId !== c.id ||
    !isAnalysisOutcome(analysis.analysis.outcome) ||
    !isUuid(analysis.analysis.id)
  ) {
    throw recordMismatch();
  }
  // Review fix 1: bind the result to the current run. The analysis must be the newest of the case
  // (the history is oldest first) and must have been recorded after the case entered ANALYZING, so
  // a stale analysis of an earlier run cannot be applied again.
  const newest = history.analyses[history.analyses.length - 1];
  if (
    newest?.analysis.id !== analysis.analysis.id ||
    analysis.analysis.recordedAt.getTime() < c.statusChangedAt.getTime()
  ) {
    throw new AppError(DIAGNOSIS_ANALYSIS_STALE);
  }
  const outcome: AnalysisOutcome = analysis.analysis.outcome;
  const earlier = history.analyses.filter((a) => a.analysis.id !== analysis.analysis.id);
  const base = { analysisId: analysis.analysis.id, safetyPolicy };

  if (outcome === 'RESULT_READY') {
    const reasons: FallbackReason[] = [];
    if (escalationRecorded(earlier)) reasons.push('SAFETY_ESCALATION_RECORDED');
    if (analysis.safetyFindings.length > 0) reasons.push('SAFETY_FINDING_PRESENT');
    if (safetyPolicy === null) reasons.push('NO_ACTIVE_SAFETY_POLICY');
    else if (!safetyPolicy.allowsResult) reasons.push('SAFETY_POLICY_BLOCKS_RESULT');
    return reasons.length === 0
      ? result(c, transitionRecord(c, operation, 'PRELIMINARY_RESULT_READY', base))
      : result(
          c,
          transitionRecord(c, operation, 'REVIEW_REQUIRED', { ...base, fallbackReasons: reasons }),
        );
  }
  if (outcome === 'MORE_EVIDENCE_REQUIRED') {
    // Review fix 1: an escalated case never goes back to capture on a model's word.
    if (escalationRecorded(earlier)) {
      return result(
        c,
        transitionRecord(c, operation, 'REVIEW_REQUIRED', {
          ...base,
          fallbackReasons: ['SAFETY_ESCALATION_RECORDED'],
        }),
      );
    }
    // G-HO-004-1: a refusing check wins over the model here as well: a person reads the case first
    if (safetyPolicy !== null && !safetyPolicy.allowsResult) {
      return result(
        c,
        transitionRecord(c, operation, 'REVIEW_REQUIRED', {
          ...base,
          fallbackReasons: ['SAFETY_POLICY_BLOCKS_RESULT'],
        }),
      );
    }
    return evidenceReturnAllowed(evidenceReturns(earlier, history.reviews), settings)
      ? result(c, transitionRecord(c, operation, 'DRAFT', base))
      : result(
          c,
          transitionRecord(c, operation, 'REVIEW_REQUIRED', {
            ...base,
            fallbackReasons: ['EVIDENCE_RETURN_NOT_ALLOWED'],
          }),
        );
  }
  // HUMAN_REVIEW_REQUIRED, SAFETY_ESCALATION and UNSUPPORTED: one next state, review (decision D-6).
  return result(c, transitionRecord(c, operation, 'REVIEW_REQUIRED', base));
}

/**
 * A timeout, a provider error or output the classifier rejected (invariant 4, decision D-2): no
 * analysis is recorded and no result is produced; the case goes to human review.
 */
export function applyAnalysisFailure(
  c: DiagnosticCase,
  reason: AnalysisFailureReason,
): CaseOperationResult {
  const operation = 'applyAnalysisFailure';
  assertCase(c, operation);
  requireLegalOperation(c, operation);
  if (!isAnalysisFailureReason(reason)) {
    throw new TypeError(`${operation}: reason must be a known failure reason`);
  }
  return result(c, transitionRecord(c, operation, 'REVIEW_REQUIRED', { failureReason: reason }));
}
