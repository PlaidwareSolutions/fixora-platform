import type { Transaction } from '@fixora/platform-database';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  AIAnalysisAggregate,
  HumanReview,
  PreliminaryScope,
} from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_CASE_NOT_EDITABLE,
  DIAGNOSIS_DIY_OUTCOME_REFUSED,
  DIAGNOSIS_ESTIMATE_FIGURE_REFUSED,
  DIAGNOSIS_IDEMPOTENCY_MISMATCH,
  DIAGNOSIS_INVALID_STATE_TRANSITION,
  DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED,
  DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED,
  DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED,
} from '../../domain/errors/diagnosis-errors.js';
import { isOnApprovedCodeList } from '../../domain/state-machines/settings.js';
import { guardEstimateVersionInput } from '../../domain/state-machines/estimate-guard.js';
import {
  ANALYSIS_FAILURE_REASONS,
  type AnalysisFailureReason,
} from '../../domain/state-machines/analysis-input.js';
import { readAnalysisSubmission } from '../../domain/value-objects/analysis-submission.js';
import { isCode, isConfidence } from '../../domain/value-objects/checks.js';
import {
  contentIsDiy,
  holdsNoFigures,
  recommendationCodeViolation,
} from '../../domain/value-objects/figures-guard.js';
import type { AnalysisOutcome } from '../../domain/value-objects/vocabulary.js';
import type {
  AnalysisRecordedResponse,
  CaseTransitionResponse,
  EstimateVersionResponse,
} from '../queries/dto.js';
import {
  aiAnalysisCompletedEvent,
  aiAnalysisStartedEvent,
  diagnosticResultReadyEvent,
  estimateCreatedEvent,
  humanReviewRequestedEvent,
  moreEvidenceRequestedEvent,
  preliminaryScopeCreatedEvent,
  safetyEscalatedEvent,
} from './diagnosis-events.js';
import {
  type DiagnosisRuntime,
  assertAiWorker,
  auditActor,
  eventContext,
  observed,
  publish,
  requestInvalid,
} from './runtime.js';
import { checkVersion, loadCaseOrNotFound } from './case-commands.js';
import type { CommandResult, WorkerCommandBase } from './command-types.js';

export interface PlainTransitionInput extends WorkerCommandBase {
  readonly caseId: string;
  readonly expectedVersion: number;
}

async function plainTransition(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  name: string,
  operation: 'startMediaProcessing' | 'startAnalysis',
  input: PlainTransitionInput,
): Promise<CommandResult<CaseTransitionResponse>> {
  const worker = assertAiWorker(runtime, name, input.actor);
  return observed(runtime, name, input.caseId, async () => {
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    await checkVersion(runtime, tx, aggregate, input.expectedVersion, input.operationId);
    if (operation === 'startAnalysis' && aggregate.case.status === 'MEDIA_PROCESSING') {
      // Invariant 3 in code, not in a comment: media never reaches an analysis (and so never an AI
      // vendor) unless the stored submit-time safety check allows it. A case held here waits; how a
      // held case reaches a reviewer is OD-W2-04 (amendment A-7).
      const check = await runtime.app.findLatestSafetyCheck(tx, aggregate.case.id);
      if (check?.allowsResult !== true) {
        throw new AppError(DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED);
      }
    }
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: input.expectedVersion,
      command: { operation },
    });
    if (operation === 'startAnalysis' && !done.replayed) {
      await publish(runtime, tx, [
        aiAnalysisStartedEvent(
          eventContext(worker, done.aggregate.case.updatedAt),
          done.aggregate.case,
        ),
      ]);
    }
    return {
      outcome: 'changed',
      aggregateId: aggregate.case.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        status: done.aggregate.case.status,
        version: done.aggregate.case.version,
        review_id: done.review?.id ?? null,
      },
    };
  });
}

/** `StartMediaProcessing` (extra, internal; proposed amendment A-6). */
export const startMediaProcessing = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: PlainTransitionInput,
) => plainTransition(runtime, tx, 'StartMediaProcessing', 'startMediaProcessing', input);

/** `StartAnalysis`. The provider call is a job's (FIX-DIAG-004), never this handler's. */
export const startAnalysis = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: PlainTransitionInput,
) => plainTransition(runtime, tx, 'StartAnalysis', 'startAnalysis', input);

export type AnalysisInput =
  | { readonly kind: 'output'; readonly output: unknown }
  | { readonly kind: 'failure'; readonly reason: AnalysisFailureReason };

export interface RecordAnalysisInput extends PlainTransitionInput {
  readonly analysis: AnalysisInput;
}

type Forced = AnalysisOutcome | undefined;

async function recordAndApply(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  name: string,
  commandName: string,
  forced: Forced,
  input: RecordAnalysisInput,
): Promise<CommandResult<AnalysisRecordedResponse>> {
  const worker = assertAiWorker(runtime, name, input.actor);
  return observed(runtime, name, input.caseId, async () => {
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    const respond = (
      status: string,
      version: number,
      accepted: boolean,
      analysisId: string | null,
      reviewId: string | null,
    ): CommandResult<AnalysisRecordedResponse> => ({
      outcome: 'changed',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        accepted,
        code: accepted ? null : ('DIAGNOSIS_ANALYSIS_REJECTED' as const),
        diagnostic_case_id: aggregate.case.id,
        status,
        version,
        analysis_id: analysisId,
        review_id: reviewId,
      }),
    });
    const reject = async (reason: AnalysisFailureReason, accepted: boolean) => {
      const done = await runtime.transitions.run(tx, {
        caseId: aggregate.case.id,
        operationId: input.operationId,
        expectedVersion: input.expectedVersion,
        command: { operation: 'applyAnalysisFailure', reason },
      });
      if (!done.replayed && done.review !== undefined && done.transition !== undefined) {
        await publish(runtime, tx, [
          humanReviewRequestedEvent(
            eventContext(worker, done.aggregate.case.updatedAt),
            done.aggregate.case,
            done.review,
            done.transition,
            null,
          ),
        ]);
      }
      return respond(
        done.aggregate.case.status,
        done.aggregate.case.version,
        accepted,
        null,
        done.review?.id ?? null,
      );
    };

    // F2: an operation id that is already committed is a retry. It is replayed before any
    // pre-check, so the version the first run bumped does not turn the retry into a 409.
    const stored = await runtime.cases.getOperationCommand(
      tx,
      aggregate.case.id,
      input.operationId,
    );
    if (stored === commandName) return replay();
    if (stored !== undefined) return reject('MALFORMED_OUTPUT', false); // the service refuses: another operation
    await checkVersion(runtime, tx, aggregate, input.expectedVersion, input.operationId);

    if (input.analysis.kind === 'failure') {
      if (!ANALYSIS_FAILURE_REASONS.includes(input.analysis.reason)) {
        throw requestInvalid(['analysis']);
      }
      return reject(input.analysis.reason, false);
    }
    const submission = readAnalysisSubmission(input.analysis.output);
    if (submission === undefined || (forced !== undefined && submission.outcome !== forced)) {
      if (forced !== undefined && submission !== undefined) throw requestInvalid(['outcome']);
      return reject('MALFORMED_OUTPUT', false);
    }

    const [model, prompt, rule, opening] = await Promise.all([
      runtime.versions.getModelVersion(tx, submission.modelVersionId),
      runtime.versions.getPromptVersion(tx, submission.promptVersionId),
      runtime.versions.getRuleVersion(tx, submission.ruleVersionId),
      runtime.app.findOpeningVersion(tx, aggregate.case.id),
    ]);
    let findingRulesOk = true;
    for (const finding of submission.safetyFindings) {
      if (
        finding.ruleVersionId !== null &&
        (await runtime.versions.getRuleVersion(tx, finding.ruleVersionId)) === undefined
      ) {
        findingRulesOk = false;
      }
    }
    // F8: an input reference of kind media_asset names an asset of this case, never another case's
    const caseAssets = new Set(aggregate.mediaAssets.map((a) => a.id));
    const referencesOk = submission.inputReferences.every(
      (ref) => ref.kind !== 'media_asset' || caseAssets.has(ref.id),
    );
    if (
      !referencesOk ||
      model === undefined ||
      prompt === undefined ||
      rule === undefined ||
      model.providerKey !== submission.providerKey ||
      !findingRulesOk ||
      (opening !== undefined && submission.propertyContextVersion < opening)
    ) {
      return reject('MALFORMED_OUTPUT', false);
    }
    if (aggregate.case.status !== 'ANALYZING') {
      throw new AppError(DIAGNOSIS_INVALID_STATE_TRANSITION, {
        details: { from: aggregate.case.status, operation: 'applyAnalysisResult' },
      });
    }
    const recorded = await runtime.analyses.recordAnalysis(tx, {
      diagnosticCaseId: aggregate.case.id,
      providerKey: submission.providerKey,
      modelVersionId: submission.modelVersionId,
      promptVersionId: submission.promptVersionId,
      ruleVersionId: submission.ruleVersionId,
      inputReferences: submission.inputReferences,
      propertyContextVersion: submission.propertyContextVersion,
      outcome: submission.outcome,
      confidence: submission.confidence,
      recordedAt: runtime.clock(),
      hypotheses: submission.hypotheses,
      safetyFindings: submission.safetyFindings,
    });
    const check = await runtime.app.findLatestSafetyCheck(tx, aggregate.case.id);
    const safetyPolicy =
      check?.policyName === undefined || check.policyName === null || check.policyVersion === null
        ? null
        : {
            policyName: check.policyName,
            policyVersion: check.policyVersion,
            allowsResult: check.allowsResult,
          };
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: input.expectedVersion,
      command: {
        operation: 'applyAnalysisResult',
        analysisId: recorded.analysis.id,
        safetyPolicy,
      },
    });
    // two runs of one operation can both pass the pre-check: the loser rolls back, so its analysis
    // row and its events are never written, and a retry replays the winner
    if (done.replayed) throw new AppError(DIAGNOSIS_IDEMPOTENCY_MISMATCH);
    // F7: the escalation is audited by what was recorded, whichever command recorded it
    if (submission.outcome === 'SAFETY_ESCALATION') {
      await runtime.audit(tx, {
        actor: auditActor(worker),
        action: 'diagnostic-case.escalate-safety',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: { status: done.aggregate.case.status, version: done.aggregate.case.version },
      });
    }
    // FIX-DIAG-004 D-1: one analysis, then (when the transition did them) the escalation, the return
    // to capture and the review request, in this order, each from the saved records
    const context = eventContext(worker, done.aggregate.case.updatedAt);
    const saved = done.aggregate.case;
    const events = [aiAnalysisCompletedEvent(context, saved, recorded)];
    if (submission.outcome === 'SAFETY_ESCALATION') {
      events.push(safetyEscalatedEvent(context, saved, recorded, check));
    }
    if (saved.status === 'DRAFT') {
      events.push(
        moreEvidenceRequestedEvent(context, saved, {
          requestedBy: 'AI_ANALYSIS',
          analysisId: recorded.analysis.id,
          reviewId: null,
        }),
      );
    }
    if (done.review !== undefined && done.transition !== undefined) {
      events.push(
        humanReviewRequestedEvent(context, saved, done.review, done.transition, submission.outcome),
      );
    }
    await publish(runtime, tx, events);
    return respond(
      done.aggregate.case.status,
      done.aggregate.case.version,
      true,
      recorded.analysis.id,
      done.review?.id ?? null,
    );

    async function replay(): Promise<CommandResult<AnalysisRecordedResponse>> {
      // The operation id was committed earlier: the service returns the case as it now is, applying
      // nothing. The analysis id handed to it is the case's newest real one (it is not read on a replay).
      const analyses = await runtime.analyses.listAnalyses(tx, aggregate.case.id);
      const latest = analyses.at(-1)?.analysis.id;
      if (latest === undefined) return reject('MALFORMED_OUTPUT', false);
      const done = await runtime.transitions.run(tx, {
        caseId: aggregate.case.id,
        operationId: input.operationId,
        expectedVersion: input.expectedVersion,
        command: { operation: 'applyAnalysisResult', analysisId: latest, safetyPolicy: null },
      });
      return respond(done.aggregate.case.status, done.aggregate.case.version, true, latest, null);
    }
  });
}

const APPLY = 'ApplyAnalysisResult';

/** `RecordAIAnalysis`: only a validated structured result; anything else is routed to review (D-14). */
export const recordAIAnalysis = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordAnalysisInput,
) => recordAndApply(runtime, tx, 'RecordAIAnalysis', APPLY, undefined, input);

/** `EscalateSafety`: an analysis with outcome `SAFETY_ESCALATION` (OD-W2-04 keeps other triggers out). */
export const escalateSafety = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordAnalysisInput,
) => recordAndApply(runtime, tx, 'EscalateSafety', APPLY, 'SAFETY_ESCALATION', input);

/** `RequestHumanReview`: an analysis with outcome `HUMAN_REVIEW_REQUIRED`, or the open review of a case already waiting. */
export async function requestHumanReview(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordAnalysisInput,
): Promise<CommandResult<AnalysisRecordedResponse>> {
  assertAiWorker(runtime, 'RequestHumanReview', input.actor);
  const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
  if (aggregate.case.status === 'REVIEW_REQUIRED') {
    const open: HumanReview | undefined = await runtime.reviews.findOpenReview(
      tx,
      aggregate.case.id,
    );
    return {
      outcome: 'unchanged',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        accepted: true,
        code: null,
        diagnostic_case_id: aggregate.case.id,
        status: aggregate.case.status,
        version: aggregate.case.version,
        analysis_id: open?.aiAnalysisId ?? null,
        review_id: open?.id ?? null,
      }),
    };
  }
  return recordAndApply(runtime, tx, 'RequestHumanReview', APPLY, 'HUMAN_REVIEW_REQUIRED', input);
}

export interface PublishInput extends PlainTransitionInput {
  readonly recommendationCode: string;
  readonly confidence?: number | null;
  readonly scopeContent?: unknown;
}

/** `PublishPreliminaryResult`: the recommendation and scope, then the case moves to the customer's decision. */
export async function publishPreliminaryResult(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: PublishInput,
): Promise<CommandResult<CaseTransitionResponse>> {
  const worker = assertAiWorker(runtime, 'PublishPreliminaryResult', input.actor);
  return observed(runtime, 'PublishPreliminaryResult', input.caseId, async () => {
    if (!isCode(input.recommendationCode)) throw requestInvalid(['recommendation_code']);
    // review B1, B2: the worker's code is held to the same two rules as the reviewer's
    const codeProblem = recommendationCodeViolation(input.recommendationCode);
    if (codeProblem === 'diy') throw new AppError(DIAGNOSIS_DIY_OUTCOME_REFUSED);
    if (codeProblem === 'figure') throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    // FIX-VS-002 Part 2 (H-Result): an AI result reaches a household only under a code on the
    // governed list, in EVERY environment (unlike the reviewer's gate, which binds only where
    // `release` is true: a person writes that result, a model does not). An absent or empty list
    // approves nothing, so no composition publishes an AI result until a list is supplied. The
    // refusal is the same stable code for every unapproved code and is decided before any read.
    if (!isOnApprovedCodeList(runtime.approvedRecommendationCodes, input.recommendationCode)) {
      throw new AppError(DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED);
    }
    const confidence = input.confidence ?? null;
    if (confidence !== null && !isConfidence(confidence)) throw requestInvalid(['confidence']);
    const hasScope = input.scopeContent !== undefined;
    // A-30 on the worker path too (A-51): a release composition accepts no scope content, whoever writes it
    if (hasScope && runtime.release) throw new AppError(DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED);
    if (hasScope && contentIsDiy(input.scopeContent)) {
      throw new AppError(DIAGNOSIS_DIY_OUTCOME_REFUSED);
    }
    if (hasScope && !holdsNoFigures(input.scopeContent)) {
      throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    }
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    await checkVersion(runtime, tx, aggregate, input.expectedVersion, input.operationId);
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: input.expectedVersion,
      command: { operation: 'presentResult' },
    });
    if (!done.replayed) {
      const analyses = await runtime.analyses.listAnalyses(tx, aggregate.case.id);
      const reviews = await runtime.reviews.listReviewsForCase(tx, aggregate.case.id);
      const latestAnalysis: AIAnalysisAggregate | undefined = analyses.at(-1);
      const humanResult = [...reviews]
        .filter((r) => r.status === 'COMPLETED' && r.outcome === 'RESULT_READY')
        .sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0))
        .at(-1);
      const human =
        humanResult !== undefined &&
        (latestAnalysis === undefined ||
          (humanResult.completedAt?.getTime() ?? 0) >=
            latestAnalysis.analysis.recordedAt.getTime());
      // G-HO-004-1: only a person may publish a result for a case its safety check does not allow
      if (!human) {
        const check = await runtime.app.findLatestSafetyCheck(tx, aggregate.case.id);
        if (check?.allowsResult !== true) throw new AppError(DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED);
      }
      let scopeCreated: PreliminaryScope | undefined;
      const recommendation = await runtime.results.addRecommendation(tx, {
        diagnosticCaseId: aggregate.case.id,
        recommendationCode: input.recommendationCode,
        sourceType: human ? 'HUMAN_REVIEWED' : 'AI_INFERRED',
        aiAnalysisId: human ? null : (latestAnalysis?.analysis.id ?? null),
        humanReviewId: human ? humanResult.id : null,
        confidence,
        recordedAt: runtime.clock(),
      });
      if (hasScope) {
        const scopes = await runtime.results.listPreliminaryScopes(tx, aggregate.case.id);
        const scope = await runtime.results.addPreliminaryScope(tx, {
          diagnosticCaseId: aggregate.case.id,
          scopeVersion: scopes.reduce((max, s) => Math.max(max, s.scopeVersion), 0) + 1,
          recommendationId: recommendation.id,
          content: input.scopeContent,
        });
        scopeCreated = scope;
      }
      await runtime.audit(tx, {
        actor: auditActor(worker),
        action: 'diagnostic-result.publish',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: { status: done.aggregate.case.status, version: done.aggregate.case.version },
      });
      const context = eventContext(worker, done.aggregate.case.updatedAt);
      await publish(runtime, tx, [
        diagnosticResultReadyEvent(context, done.aggregate.case, recommendation),
        ...(scopeCreated === undefined
          ? []
          : [preliminaryScopeCreatedEvent(context, done.aggregate.case, scopeCreated)]),
      ]);
    }
    return {
      outcome: 'changed',
      aggregateId: aggregate.case.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        status: done.aggregate.case.status,
        version: done.aggregate.case.version,
        review_id: null,
      },
    };
  });
}

export interface EstimateInput extends WorkerCommandBase {
  readonly caseId: string;
  readonly content: unknown;
  /**
   * The highest estimate version number the caller read (0 when there is none): a stale value is
   * `VERSION_CONFLICT`, so two callers cannot both append "the next" version (F13).
   */
  readonly expectedEstimateVersion: number;
  /** Present only so the finality guard can refuse it (invariant 5). */
  readonly finality?: unknown;
}

/** `CreateEstimateVersion`: appends a non-final, figure-free estimate version (OD-W2-06). */
export async function createEstimateVersion(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: EstimateInput,
): Promise<CommandResult<EstimateVersionResponse>> {
  const worker = assertAiWorker(runtime, 'CreateEstimateVersion', input.actor);
  return observed(runtime, 'CreateEstimateVersion', input.caseId, async () => {
    guardEstimateVersionInput(input.finality === undefined ? {} : { finality: input.finality });
    if (!holdsNoFigures(input.content)) throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    if (!['PRELIMINARY_RESULT_READY', 'CUSTOMER_DECISION'].includes(aggregate.case.status)) {
      throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    }
    if (!Number.isSafeInteger(input.expectedEstimateVersion) || input.expectedEstimateVersion < 0) {
      throw requestInvalid(['expected_estimate_version']);
    }
    // F13: the operation id makes a retry safe; a retry returns the version the first run appended
    const recorded = await runtime.cases.recordOperation(
      tx,
      aggregate.case.id,
      input.operationId,
      'CreateEstimateVersion',
    );
    const existing = await runtime.results.findEstimate(tx, aggregate.case.id);
    if (!recorded.recorded) {
      const name = await runtime.cases.getOperationCommand(
        tx,
        aggregate.case.id,
        input.operationId,
      );
      if (name !== 'CreateEstimateVersion' || existing === undefined) {
        throw new AppError(DIAGNOSIS_IDEMPOTENCY_MISMATCH);
      }
      const prior = await runtime.results.listEstimateVersions(tx, existing.id);
      const at = prior.at(-1);
      return {
        outcome: 'unchanged',
        aggregateId: aggregate.case.id,
        data: {
          diagnostic_case_id: aggregate.case.id,
          estimate_id: existing.id,
          version_number: at?.versionNumber ?? 0,
          finality: 'NON_FINAL',
        },
      };
    }
    const estimate =
      existing ??
      (await runtime.results.createEstimate(tx, { diagnosticCaseId: aggregate.case.id }));
    const versions = await runtime.results.listEstimateVersions(tx, estimate.id);
    const current = versions.reduce((max, v) => Math.max(max, v.versionNumber), 0);
    if (current !== input.expectedEstimateVersion) {
      throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
    }
    const scopes = await runtime.results.listPreliminaryScopes(tx, aggregate.case.id);
    const appended = await runtime.results.appendEstimateVersion(tx, {
      estimateId: estimate.id,
      versionNumber: versions.reduce((max, v) => Math.max(max, v.versionNumber), 0) + 1,
      preliminaryScopeId: scopes.at(-1)?.id ?? null,
      content: input.content,
    });
    await publish(runtime, tx, [
      estimateCreatedEvent(eventContext(worker, appended.createdAt), aggregate.case, appended),
    ]);
    return {
      outcome: 'created',
      aggregateId: aggregate.case.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        estimate_id: estimate.id,
        version_number: appended.versionNumber,
        finality: 'NON_FINAL',
      },
    };
  });
}
