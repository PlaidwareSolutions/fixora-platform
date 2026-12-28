import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';

import type {
  AnalysisRepository,
  DiagnosticCaseAggregate,
  DiagnosticCaseRepository,
  HumanReview,
  HumanReviewRepository,
} from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_IDEMPOTENCY_MISMATCH,
  DIAGNOSIS_RECORD_MISMATCH,
  DIAGNOSIS_REVIEW_NOT_FOUND,
} from '../../domain/errors/diagnosis-errors.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type { AnalysisOutcome, SafetyGuidanceRef } from '../../domain/value-objects/vocabulary.js';
import type { ApplicationRepository } from '../../infrastructure/repositories/application-repository.js';
import type { AnalysisFailureReason } from '../../domain/state-machines/analysis-input.js';
import {
  type CaseOperationResult,
  applyAnalysisFailure,
  applyAnalysisResult,
  cancelCase,
  closeCase,
  presentResult,
  startAnalysis,
  startMediaProcessing,
  submitCase,
} from '../../domain/state-machines/case-operations.js';
import { CASE_TRANSITION, type TransitionResult } from '../../domain/state-machines/metrics.js';
import type {
  CaseTransitionRecord,
  SafetyPolicyRef,
} from '../../domain/state-machines/operation-support.js';
import {
  type ReviewOperationResult,
  completeHumanReview,
  startHumanReview,
  takeOverHumanReview,
} from '../../domain/state-machines/review-operations.js';
import {
  closeWithSafetyGuidance,
  concludeHeldCaseWithResult,
  routeHeldCaseToReview,
  safetyCheckRefused,
  safetyHoldOf,
  stickySafety,
} from '../../domain/state-machines/safety-operations.js';
import { type DiagnosisSettings, assertSettings } from '../../domain/state-machines/settings.js';
import type { CaseOperation } from '../../domain/state-machines/transitions.js';

/**
 * Runs one FIX-DIAG-003 operation inside the caller's transaction (decisions D-12 to D-14): records
 * `(caseId, operationId)` once, loads the case, refuses a stale version, applies the pure
 * operation, then saves the review (when the operation has one) and the case, each by
 * compare-and-set. A thrown refusal rolls the caller's unit of work back, so nothing is written
 * and the operation id is not kept. A repeat of a committed operation id for the same operation
 * returns the case as it now is, with `replayed: true`, and applies nothing; the same id for a
 * different operation is `DIAGNOSIS_IDEMPOTENCY_MISMATCH` (only the operation name is stored, not
 * the payload).
 *
 * CONTRACT FOR FIX-DIAG-002: the service records the operation id before it applies the operation, so
 * a caller that catches a refusal from `run` MUST roll its transaction back (let the unit of work
 * throw). Committing after a caught refusal would keep an operation id that changed nothing, and a
 * retry of it would replay a transition that never happened. Entering `REVIEW_REQUIRED` creates the
 * `REQUESTED` review in the same transaction (returned as `review`). The pure operations are
 * service-only: nothing else loads the history their guards read. The service opens no transaction, writes no
 * audit row and publishes no event: FIX-DIAG-002 and FIX-DIAG-004 do.
 */

/** The operation and its inputs. Records the operation needs are named by id and loaded here. */
export type CaseCommand =
  | {
      readonly operation:
        | 'submitCase'
        | 'startMediaProcessing'
        | 'startAnalysis'
        | 'presentResult'
        | 'closeCase'
        | 'cancelCase';
    }
  | {
      readonly operation: 'applyAnalysisResult';
      readonly analysisId: string;
      readonly safetyPolicy: SafetyPolicyRef | null;
    }
  | { readonly operation: 'applyAnalysisFailure'; readonly reason: AnalysisFailureReason }
  | {
      readonly operation: 'startHumanReview';
      readonly reviewId: string;
      readonly reviewerUserId: string;
    }
  | {
      /** A-57: an independent reviewer takes the place of a named one who is not. */
      readonly operation: 'takeOverHumanReview';
      readonly reviewId: string;
      readonly reviewerUserId: string;
      readonly replacedUserId: string;
    }
  | {
      readonly operation: 'completeHumanReview';
      readonly reviewId: string;
      readonly outcome: AnalysisOutcome;
      readonly notes: string | null;
      readonly completedAt: Date;
    }
  | {
      /** FIX-DIAG-005 A-13: a held case reaches a reviewer. The service reads the facts. */
      readonly operation: 'routeHeldCaseToReview';
    }
  | {
      /** FIX-DIAG-005 A-12: the named reviewer's safety close. */
      readonly operation: 'closeWithSafetyGuidance';
      readonly reviewId: string;
      readonly actorUserId: string;
      readonly guidance: SafetyGuidanceRef;
      readonly completedAt: Date;
    }
  | {
      /** FIX-DIAG-007 A-20: the named reviewer's own result for a case held for a person. */
      readonly operation: 'concludeHeldCaseWithResult';
      readonly reviewId: string;
      readonly actorUserId: string;
      readonly notes: string | null;
      readonly completedAt: Date;
    };

export interface TransitionRequest {
  readonly caseId: string;
  /** Stable per external attempt (specification section 13). */
  readonly operationId: string;
  /** The case version the caller read; a different current version is `VERSION_CONFLICT`. */
  readonly expectedVersion: number;
  readonly command: CaseCommand;
}

export interface TransitionOutcome {
  readonly replayed: boolean;
  readonly aggregate: DiagnosticCaseAggregate;
  /** Absent on a replay: the prior record is not stored, the current aggregate is the result. */
  readonly transition: CaseTransitionRecord | undefined;
  readonly review: HumanReview | undefined;
}

export interface TransitionServiceDeps {
  readonly cases: DiagnosticCaseRepository;
  readonly analyses: AnalysisRepository;
  readonly reviews: HumanReviewRepository;
  readonly settings: DiagnosisSettings;
  /** Reads the latest stored safety check: a refused case is held (FIX-DIAG-005 A-13). */
  readonly safetyChecks: Pick<ApplicationRepository, 'findLatestSafetyCheck'>;
  readonly telemetry?: Telemetry;
  /** The time a created review is requested; defaults to the system clock. */
  readonly clock?: () => Date;
}

export interface TransitionService {
  run(tx: Transaction, request: TransitionRequest): Promise<TransitionOutcome>;
}

const commandName = (operation: CaseOperation): string =>
  `${operation.charAt(0).toUpperCase()}${operation.slice(1)}`;

export function createTransitionService(deps: TransitionServiceDeps): TransitionService {
  assertSettings(deps.settings, 'createTransitionService');
  const clock = deps.clock ?? ((): Date => new Date());
  const counter = (deps.telemetry ?? NOOP_TELEMETRY).counter(CASE_TRANSITION);

  function count(operation: string, from: string, to: string, result: TransitionResult): void {
    try {
      counter.add(1, { operation, from, to, result });
    } catch {
      // telemetry never fails the work it observes
    }
  }

  async function loadReview(tx: Transaction, reviewId: string): Promise<HumanReview> {
    if (!isUuid(reviewId)) throw new TypeError('run: reviewId must be a lowercase uuid');
    const review = await deps.reviews.loadReview(tx, reviewId);
    if (review === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
    return review;
  }

  async function latestCheck(tx: Transaction, caseId: string) {
    const check = await deps.safetyChecks.findLatestSafetyCheck(tx, caseId);
    return check === undefined
      ? undefined
      : { allowsResult: check.allowsResult, policyName: check.policyName, outcome: check.outcome };
  }

  async function apply(
    tx: Transaction,
    aggregate: DiagnosticCaseAggregate,
    command: CaseCommand,
  ): Promise<CaseOperationResult | ReviewOperationResult> {
    const c = aggregate.case;
    const { settings } = deps;
    switch (command.operation) {
      case 'submitCase':
        return submitCase(c);
      case 'startMediaProcessing':
        return startMediaProcessing(c);
      case 'startAnalysis':
        return startAnalysis(c);
      case 'presentResult':
        return presentResult(c);
      case 'closeCase':
        return closeCase(c);
      case 'cancelCase': {
        // A-15: a safety-sticky case is not cancelled; only the named reviewer's close ends it
        const analyses = await deps.analyses.listAnalyses(tx, c.id);
        return cancelCase(
          c,
          await deps.reviews.findOpenReview(tx, c.id),
          stickySafety(c, analyses, await latestCheck(tx, c.id)),
        );
      }
      case 'routeHeldCaseToReview':
        return routeHeldCaseToReview(c, {
          check: await latestCheck(tx, c.id),
          assets: aggregate.mediaAssets,
        });
      case 'closeWithSafetyGuidance': {
        const review = await loadReview(tx, command.reviewId);
        return closeWithSafetyGuidance(c, review, {
          actorUserId: command.actorUserId,
          guidance: command.guidance,
          completedAt: command.completedAt,
          analyses: await deps.analyses.listAnalyses(tx, c.id),
          checkRefused: safetyCheckRefused(await latestCheck(tx, c.id)),
          settings,
        });
      }
      case 'concludeHeldCaseWithResult': {
        const review = await loadReview(tx, command.reviewId);
        return concludeHeldCaseWithResult(c, review, {
          actorUserId: command.actorUserId,
          notes: command.notes,
          completedAt: command.completedAt,
          analyses: await deps.analyses.listAnalyses(tx, c.id),
          check: await latestCheck(tx, c.id),
          assets: aggregate.mediaAssets,
        });
      }
      case 'applyAnalysisFailure':
        return applyAnalysisFailure(c, command.reason);
      case 'applyAnalysisResult': {
        if (!isUuid(command.analysisId)) throw new TypeError('run: analysisId must be a uuid');
        const analysis = await deps.analyses.loadAnalysis(tx, command.analysisId);
        if (analysis === undefined) throw new AppError(DIAGNOSIS_RECORD_MISMATCH);
        const analyses = await deps.analyses.listAnalyses(tx, c.id);
        const reviews = await deps.reviews.listReviewsForCase(tx, c.id);
        return applyAnalysisResult(c, {
          analysis,
          history: { analyses, reviews },
          safetyPolicy: command.safetyPolicy,
          settings,
        });
      }
      case 'startHumanReview':
        return startHumanReview(c, await loadReview(tx, command.reviewId), command.reviewerUserId);
      case 'takeOverHumanReview':
        return takeOverHumanReview(c, await loadReview(tx, command.reviewId), command);
      case 'completeHumanReview': {
        const review = await loadReview(tx, command.reviewId);
        const analyses = await deps.analyses.listAnalyses(tx, c.id);
        const reviews = await deps.reviews.listReviewsForCase(tx, c.id);
        return completeHumanReview(c, review, {
          outcome: command.outcome,
          notes: command.notes,
          completedAt: command.completedAt,
          history: { analyses, reviews },
          settings,
          hold: safetyHoldOf(await latestCheck(tx, c.id)),
        });
      }
    }
  }

  return Object.freeze({
    async run(tx: Transaction, request: TransitionRequest): Promise<TransitionOutcome> {
      const operation = request.command.operation;
      let from = 'none';
      try {
        if (!isUuid(request.caseId) || !isUuid(request.operationId)) {
          throw new TypeError('run: caseId and operationId must be lowercase uuids');
        }
        if (!Number.isSafeInteger(request.expectedVersion) || request.expectedVersion < 1) {
          throw new TypeError('run: expectedVersion must be a positive integer');
        }
        const recorded = await deps.cases.recordOperation(
          tx,
          request.caseId,
          request.operationId,
          commandName(operation),
        );
        const current = await deps.cases.loadCase(tx, request.caseId);
        if (current === undefined) throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
        from = current.case.status;
        if (!recorded.recorded) {
          // Review fix 2: an operation id replays only the operation it recorded.
          const stored = await deps.cases.getOperationCommand(
            tx,
            request.caseId,
            request.operationId,
          );
          if (stored !== commandName(operation)) throw new AppError(DIAGNOSIS_IDEMPOTENCY_MISMATCH);
          count(operation, from, from, 'replayed');
          return Object.freeze({
            replayed: true,
            aggregate: current,
            transition: undefined,
            review: undefined,
          });
        }
        if (current.case.version !== request.expectedVersion) {
          throw new AppError(VERSION_CONFLICT, {
            details: { current_version: current.case.version },
          });
        }
        const done = await apply(tx, current, request.command);
        let review: HumanReview | undefined;
        if ('review' in done) review = await deps.reviews.saveReview(tx, done.review);
        else if (done.transition.reviewRequested) {
          // Review fix 6: entering REVIEW_REQUIRED creates the REQUESTED review in the same
          // transaction, so a case never waits for a review nobody asked for. An open review
          // (there should be none) is kept rather than duplicated.
          review =
            (await deps.reviews.findOpenReview(tx, request.caseId)) ??
            (await deps.reviews.createReview(tx, {
              diagnosticCaseId: request.caseId,
              aiAnalysisId: done.transition.analysisId,
              requestedAt: clock(),
            }));
        }
        const aggregate = await deps.cases.saveCase(tx, done.state);
        count(operation, done.transition.from, done.transition.to, 'applied');
        return Object.freeze({ replayed: false, aggregate, transition: done.transition, review });
      } catch (error) {
        if (isAppError(error) && !error.retryable) count(operation, from, 'none', 'refused');
        throw error;
      }
    },
  });
}
