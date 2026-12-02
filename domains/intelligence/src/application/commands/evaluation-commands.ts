import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { EvaluationRecordView } from '../../domain/aggregates/dto.js';
import type { CodedStage, LaterStage, PredictionStage } from '../../domain/aggregates/model.js';
import { INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED } from '../../domain/errors/intelligence-application-errors.js';
import { INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND } from '../../domain/errors/intelligence-errors.js';
import { stageRecordFor } from '../../domain/state-machines/invariant-rules.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import type { EvaluationStage } from '../../domain/value-objects/vocabulary.js';
import { type IntelligenceRuntime, observed } from './runtime.js';

/**
 * `RecordModelEvaluation` (FIX-INT-002 plan D-6; specification section 7; invariant 5; OD-W9-14,
 * decided A in founder round 27: consenting homeowners only, no video or audio). A system command,
 * with no route: FIX-INT-004's `EvaluateModels` consumer calls it with each stage of the evaluation
 * loop (Day-4 section 19.1) as its canonical event arrives. Every write first reads the person's
 * "AI training and evaluation use" consent live, at evaluation time (the OD-W9-14 placeholder's
 * stricter reading): only `GRANTED` writes, `NOT_GRANTED` and anything unverified (no reader
 * composed, a throw, another answer) are `INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED` and write
 * nothing. No composition binds the reader yet, so no evaluation record can be created on main. The
 * prediction opens the record (idempotent per prediction event); each later stage passes
 * FIX-INT-003's `stageRecordFor` (stages never merged) and is written once. Structured fields only:
 * the shapes hold codes, ids, a confidence and instants, never media or text.
 */
export type RecordModelEvaluationInput =
  | {
      readonly stage: 'AI_PREDICTION';
      readonly diagnosticCaseId: string;
      readonly subjectUserId: string;
      readonly prediction: PredictionStage;
      /** The new evaluation's id; a fresh uuid otherwise. */
      readonly evaluationId?: string;
    }
  | {
      readonly stage: Exclude<EvaluationStage, 'AI_PREDICTION'>;
      readonly evaluationId: string;
      readonly value: CodedStage;
    };

export interface EvaluationCommandResult {
  readonly outcome: 'created' | 'changed' | 'unchanged';
  readonly aggregateId: string;
  readonly data: EvaluationRecordView;
}

const LATER: Readonly<Record<Exclude<EvaluationStage, 'AI_PREDICTION'>, LaterStage>> =
  Object.freeze({
    HUMAN_REVIEW: 'humanReview',
    TECHNICIAN_CONFIRMATION: 'technicianConfirmation',
    FINAL_OUTCOME: 'finalOutcome',
  });

/** OD-W9-14: the consent read live; anything but `GRANTED` refuses, before any write. */
async function requireConsent(runtime: IntelligenceRuntime, subjectUserId: string): Promise<Date> {
  const refuse = (reason: 'NOT_GRANTED' | 'UNVERIFIED') =>
    new AppError(INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED, { details: { reason } });
  if (runtime.evaluationConsent === undefined) throw refuse('UNVERIFIED');
  let answer: unknown;
  try {
    answer = await runtime.evaluationConsent(subjectUserId);
  } catch {
    throw refuse('UNVERIFIED');
  }
  if (answer === 'NOT_GRANTED') throw refuse('NOT_GRANTED');
  if (answer !== 'GRANTED') throw refuse('UNVERIFIED');
  return runtime.clock();
}

export async function recordModelEvaluationCommand(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  input: RecordModelEvaluationInput,
): Promise<EvaluationCommandResult> {
  let evaluationId: string | undefined;
  return observed(
    runtime,
    'RecordModelEvaluation',
    { type: 'ModelEvaluation', id: () => evaluationId },
    async () => {
      if (!isRecord(input)) {
        throw new TypeError('RecordModelEvaluation: input must be an object');
      }
      if (input.stage === 'AI_PREDICTION') {
        if (!isUuid(input.subjectUserId)) {
          throw new TypeError('RecordModelEvaluation: subjectUserId must be a lowercase uuid');
        }
        const consentCheckedAt = await requireConsent(runtime, input.subjectUserId);
        const { evaluation, created } = await runtime.evaluations.recordPrediction(tx, {
          ...(input.evaluationId === undefined ? {} : { id: input.evaluationId }),
          diagnosticCaseId: input.diagnosticCaseId,
          subjectUserId: input.subjectUserId,
          consentCheckedAt,
          prediction: input.prediction,
        });
        evaluationId = evaluation.id;
        return Object.freeze({
          outcome: created ? ('created' as const) : ('unchanged' as const),
          aggregateId: evaluation.id,
          data: Object.freeze({ evaluation_id: evaluation.id, written: created }),
        });
      }
      if (!Object.hasOwn(LATER, input.stage)) {
        throw new TypeError('RecordModelEvaluation: stage must be an evaluation stage');
      }
      const stage = LATER[input.stage];
      if (!isUuid(input.evaluationId)) {
        throw new TypeError('RecordModelEvaluation: evaluationId must be a lowercase uuid');
      }
      const loaded = await runtime.evaluations.loadEvaluation(tx, input.evaluationId);
      if (loaded === undefined) throw new AppError(INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND);
      evaluationId = loaded.id;
      await requireConsent(runtime, loaded.subjectUserId);
      const value = stageRecordFor(loaded, stage, input.value);
      const { evaluation, recorded } = await runtime.evaluations.recordStage(
        tx,
        loaded.id,
        stage,
        value,
      );
      return Object.freeze({
        outcome: recorded ? ('changed' as const) : ('unchanged' as const),
        aggregateId: evaluation.id,
        data: Object.freeze({ evaluation_id: evaluation.id, written: recorded }),
      });
    },
  );
}
