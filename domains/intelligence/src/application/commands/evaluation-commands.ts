import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import type { EvaluationRecordView } from '../../domain/aggregates/dto.js';
import type { CodedStage, LaterStage, PredictionStage } from '../../domain/aggregates/model.js';
import { INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED } from '../../domain/errors/intelligence-application-errors.js';
import { INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND } from '../../domain/errors/intelligence-errors.js';
import { stageRecordFor } from '../../domain/state-machines/invariant-rules.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import type { EvaluationStage } from '../../domain/value-objects/vocabulary.js';
import { modelEvaluationRecordedEvent } from './intelligence-events.js';
import { type IntelligenceRuntime, type SystemActor, observed, requireOutbox } from './runtime.js';

/**
 * `RecordModelEvaluation` (FIX-INT-002 plan D-6; specification section 7; invariant 5; OD-W9-14,
 * decided A in founder round 27: consenting homeowners only, no video or audio). A system command,
 * with no route: FIX-INT-004's `EvaluateModels` consumer calls it with each stage of the evaluation
 * loop (Day-4 section 19.1) as its canonical event arrives. Every write first reads the person's
 * "AI training and evaluation use" consent live, at evaluation time (the OD-W9-14 placeholder's
 * stricter reading): only `GRANTED` writes, `NOT_GRANTED` and anything unverified (no reader
 * composed, a throw, another answer) are `INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED` and write
 * nothing. Only `fixora-worker` binds the reader and the outbox (FIX-INT-004 D-15). Each stage written
 * is announced once by `MODEL_EVALUATION_RECORDED`, in the same transaction. The
 * prediction opens the record (idempotent per prediction event); each later stage passes
 * FIX-INT-003's `stageRecordFor` (stages never merged) and is written once. Structured fields only:
 * the shapes hold codes, ids, a confidence and instants, never media or text.
 */
export type RecordModelEvaluationInput =
  | {
      /** The registered system actor of the consumer (FIX-INT-004 D-16); the event's actor. */
      readonly actor: SystemActor;
      readonly stage: 'AI_PREDICTION';
      readonly diagnosticCaseId: string;
      readonly subjectUserId: string;
      readonly prediction: PredictionStage;
      /** The new evaluation's id; a fresh uuid otherwise. */
      readonly evaluationId?: string;
    }
  | {
      readonly actor: SystemActor;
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

export type ConsentRefusal = 'NOT_GRANTED' | 'UNVERIFIED' | 'ERASURE_REQUESTED';

const refuse = (reason: ConsentRefusal): AppError =>
  new AppError(INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED, { details: { reason } });

/** The closed reason of a consent refusal, or `undefined` for any other error. */
export function consentRefusalOf(error: unknown): ConsentRefusal | undefined {
  if (!isAppError(error) || error.code !== INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED.code) {
    return undefined;
  }
  const reason = (error.details as { reason?: unknown } | undefined)?.reason;
  return reason === 'NOT_GRANTED' || reason === 'ERASURE_REQUESTED' ? reason : 'UNVERIFIED';
}

/**
 * OD-W9-14 and FIX-INT-004 D-12, D-13: what every writer of a person-linked row does first. It
 * takes the transaction lock on the person (so the write cannot land after a withdrawal's or an
 * erasure's deletion), refuses a person with an erasure tombstone (`ERASURE_REQUESTED`), then reads
 * the consent live: only `GRANTED` passes; `NOT_GRANTED` and anything unverified (no reader, a
 * throw, another answer) refuse, before any write. Returns the instant of the read.
 */
export async function requireEvaluationConsent(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  subjectUserId: string,
): Promise<Date> {
  if (runtime.evaluationConsent === undefined) throw refuse('UNVERIFIED');
  await runtime.links.lockSubject(tx, subjectUserId);
  if (await runtime.erasures.hasErasureIntent(tx, subjectUserId)) {
    throw refuse('ERASURE_REQUESTED');
  }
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

/** The registered system actor a consumer passes; never a body field. */
function systemActor(value: unknown): SystemActor {
  if (isRecord(value) && value.type === 'system' && isUuid(value.actorId)) {
    return Object.freeze({ type: 'system', actorId: value.actorId });
  }
  throw new TypeError("RecordModelEvaluation: actor must be { type: 'system', actorId }");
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
      const actor = systemActor(input.actor);
      // a composition without a consent reader refuses as unverified, as it always did; one with a
      // reader and no outbox is a composition fault, found before any write
      if (runtime.evaluationConsent === undefined) throw refuse('UNVERIFIED');
      const outbox = requireOutbox(runtime, 'RecordModelEvaluation');
      if (input.stage === 'AI_PREDICTION') {
        if (!isUuid(input.subjectUserId)) {
          throw new TypeError('RecordModelEvaluation: subjectUserId must be a lowercase uuid');
        }
        const consentCheckedAt = await requireEvaluationConsent(runtime, tx, input.subjectUserId);
        const { evaluation, created } = await runtime.evaluations.recordPrediction(tx, {
          ...(input.evaluationId === undefined ? {} : { id: input.evaluationId }),
          diagnosticCaseId: input.diagnosticCaseId,
          subjectUserId: input.subjectUserId,
          consentCheckedAt,
          prediction: input.prediction,
        });
        evaluationId = evaluation.id;
        if (created) {
          await outbox.append(tx, modelEvaluationRecordedEvent(actor, evaluation, 'AI_PREDICTION'));
        }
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
      const read = await runtime.evaluations.loadEvaluation(tx, input.evaluationId);
      if (read === undefined) throw new AppError(INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND);
      evaluationId = read.id;
      await requireEvaluationConsent(runtime, tx, read.subjectUserId);
      // read again under the person's lock: a withdrawal may have deleted it meanwhile (D-12)
      const loaded = await runtime.evaluations.loadEvaluation(tx, read.id);
      if (loaded === undefined) throw new AppError(INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND);
      const value = stageRecordFor(loaded, stage, input.value);
      const { evaluation, recorded } = await runtime.evaluations.recordStage(
        tx,
        loaded.id,
        stage,
        value,
      );
      if (recorded) {
        await outbox.append(tx, modelEvaluationRecordedEvent(actor, evaluation, input.stage));
      }
      return Object.freeze({
        outcome: recorded ? ('changed' as const) : ('unchanged' as const),
        aggregateId: evaluation.id,
        data: Object.freeze({ evaluation_id: evaluation.id, written: recorded }),
      });
    },
  );
}
