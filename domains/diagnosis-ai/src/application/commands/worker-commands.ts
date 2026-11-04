import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { AIAnalysisAggregate, HumanReview } from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_CASE_NOT_EDITABLE,
  DIAGNOSIS_ESTIMATE_FIGURE_REFUSED,
  DIAGNOSIS_INVALID_STATE_TRANSITION,
} from '../../domain/errors/diagnosis-errors.js';
import { guardEstimateVersionInput } from '../../domain/state-machines/estimate-guard.js';
import {
  ANALYSIS_FAILURE_REASONS,
  type AnalysisFailureReason,
} from '../../domain/state-machines/analysis-input.js';
import { readAnalysisSubmission } from '../../domain/value-objects/analysis-submission.js';
import { isCode, isConfidence } from '../../domain/value-objects/checks.js';
import { holdsNoFigures } from '../../domain/value-objects/figures-guard.js';
import type { AnalysisOutcome } from '../../domain/value-objects/vocabulary.js';
import type {
  AnalysisRecordedResponse,
  CaseTransitionResponse,
  EstimateVersionResponse,
} from '../queries/dto.js';
import {
  type DiagnosisRuntime,
  assertAiWorker,
  auditActor,
  observed,
  requestInvalid,
} from './runtime.js';
import { expectVersion, loadCaseOrNotFound } from './case-commands.js';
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
  assertAiWorker(runtime, name, input.actor);
  return observed(runtime, name, input.caseId, async () => {
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    expectVersion(aggregate, input.expectedVersion);
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: input.expectedVersion,
      command: { operation },
    });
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
  auditAction: string | undefined,
): Promise<CommandResult<AnalysisRecordedResponse>> {
  const worker = assertAiWorker(runtime, name, input.actor);
  return observed(runtime, name, input.caseId, async () => {
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    expectVersion(aggregate, input.expectedVersion);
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
      return respond(
        done.aggregate.case.status,
        done.aggregate.case.version,
        accepted,
        null,
        done.review?.id ?? null,
      );
    };

    if (input.analysis.kind === 'failure') {
      if (!ANALYSIS_FAILURE_REASONS.includes(input.analysis.reason)) {
        throw requestInvalid(['analysis']);
      }
      return reject(input.analysis.reason, false);
    }
    const stored = await runtime.cases.getOperationCommand(
      tx,
      aggregate.case.id,
      input.operationId,
    );
    const submission = readAnalysisSubmission(input.analysis.output);
    if (submission === undefined || (forced !== undefined && submission.outcome !== forced)) {
      if (forced !== undefined && submission !== undefined) throw requestInvalid(['outcome']);
      // Replaying a committed analysis must not turn into a rejection
      if (stored === commandName) return replay();
      return reject('MALFORMED_OUTPUT', false);
    }
    if (stored === commandName) return replay();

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
    if (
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
    if (auditAction !== undefined) {
      await runtime.audit(tx, {
        actor: auditActor(worker),
        action: auditAction,
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: { status: done.aggregate.case.status, version: done.aggregate.case.version },
      });
    }
    return respond(
      done.aggregate.case.status,
      done.aggregate.case.version,
      true,
      recorded.analysis.id,
      done.review?.id ?? null,
    );

    async function replay(): Promise<CommandResult<AnalysisRecordedResponse>> {
      // the operation id was committed earlier: the service returns the case as it now is
      const done = await runtime.transitions.run(tx, {
        caseId: aggregate.case.id,
        operationId: input.operationId,
        expectedVersion: input.expectedVersion,
        command: {
          operation: 'applyAnalysisResult',
          analysisId: aggregate.case.id,
          safetyPolicy: null,
        },
      });
      const analyses = await runtime.analyses.listAnalyses(tx, aggregate.case.id);
      return respond(
        done.aggregate.case.status,
        done.aggregate.case.version,
        true,
        analyses.at(-1)?.analysis.id ?? null,
        null,
      );
    }
  });
}

const APPLY = 'ApplyAnalysisResult';

/** `RecordAIAnalysis`: only a validated structured result; anything else is routed to review (D-14). */
export const recordAIAnalysis = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordAnalysisInput,
) => recordAndApply(runtime, tx, 'RecordAIAnalysis', APPLY, undefined, input, undefined);

/** `EscalateSafety`: an analysis with outcome `SAFETY_ESCALATION` (OD-W2-04 keeps other triggers out). */
export const escalateSafety = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordAnalysisInput,
) =>
  recordAndApply(
    runtime,
    tx,
    'EscalateSafety',
    APPLY,
    'SAFETY_ESCALATION',
    input,
    'diagnostic-case.escalate-safety',
  );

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
  return recordAndApply(
    runtime,
    tx,
    'RequestHumanReview',
    APPLY,
    'HUMAN_REVIEW_REQUIRED',
    input,
    undefined,
  );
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
    const confidence = input.confidence ?? null;
    if (confidence !== null && !isConfidence(confidence)) throw requestInvalid(['confidence']);
    const hasScope = input.scopeContent !== undefined;
    if (hasScope && !holdsNoFigures(input.scopeContent)) {
      throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    }
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    expectVersion(aggregate, input.expectedVersion);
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
        await runtime.results.addPreliminaryScope(tx, {
          diagnosticCaseId: aggregate.case.id,
          scopeVersion: scopes.reduce((max, s) => Math.max(max, s.scopeVersion), 0) + 1,
          recommendationId: recommendation.id,
          content: input.scopeContent,
        });
      }
      await runtime.audit(tx, {
        actor: auditActor(worker),
        action: 'diagnostic-result.publish',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: { status: done.aggregate.case.status, version: done.aggregate.case.version },
      });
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
  /** Present only so the finality guard can refuse it (invariant 5). */
  readonly finality?: unknown;
}

/** `CreateEstimateVersion`: appends a non-final, figure-free estimate version (OD-W2-06). */
export async function createEstimateVersion(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: EstimateInput,
): Promise<CommandResult<EstimateVersionResponse>> {
  assertAiWorker(runtime, 'CreateEstimateVersion', input.actor);
  return observed(runtime, 'CreateEstimateVersion', input.caseId, async () => {
    guardEstimateVersionInput(input.finality === undefined ? {} : { finality: input.finality });
    if (!holdsNoFigures(input.content)) throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    if (!['PRELIMINARY_RESULT_READY', 'CUSTOMER_DECISION'].includes(aggregate.case.status)) {
      throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    }
    const estimate =
      (await runtime.results.findEstimate(tx, aggregate.case.id)) ??
      (await runtime.results.createEstimate(tx, { diagnosticCaseId: aggregate.case.id }));
    const versions = await runtime.results.listEstimateVersions(tx, estimate.id);
    const scopes = await runtime.results.listPreliminaryScopes(tx, aggregate.case.id);
    const appended = await runtime.results.appendEstimateVersion(tx, {
      estimateId: estimate.id,
      versionNumber: versions.reduce((max, v) => Math.max(max, v.versionNumber), 0) + 1,
      preliminaryScopeId: scopes.at(-1)?.id ?? null,
      content: input.content,
    });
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
