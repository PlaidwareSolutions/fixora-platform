import type {
  ModelEvaluationRecordedPayloadV1,
  ProjectionRebuiltPayloadV1,
} from '@fixora/event-types';
import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  INTELLIGENCE_EVENT_AGGREGATES,
  INTELLIGENCE_PRODUCER,
  type IntelligenceEventIdentity,
  MODEL_EVALUATION_RECORDED,
  PROJECTION_REBUILT,
} from '../../contracts/events.js';
import type { EventProjection, ModelEvaluation } from '../../domain/aggregates/model.js';
import { SERVABLE_PROJECTION_STATE } from '../../domain/state-machines/transitions.js';
import type { EvaluationStage } from '../../domain/value-objects/vocabulary.js';
import type { SystemActor } from './runtime.js';

/**
 * The outbox inputs of the two Intelligence events (FIX-INT-004 plan section 4), built from the
 * rows as the repositories saved them, inside the transaction of the write. Pure builders (no
 * clock, no I/O): the outbox mints `event_id` and `recorded_at`, takes the correlation (and, inside
 * a consumer, the causation) from the unit of work and validates the envelope against the
 * registered schema before any statement (FIX-EVT-002). A failing append is never caught, so the
 * write rolls back with it. A payload names an Intelligence record and Diagnosis & AI's version
 * record ids: never the person, the diagnostic case, a source event or the code of a stage
 * (`FORBIDDEN_PAYLOAD_KEYS`). A builder refuses a row that does not show the fact its event
 * announces (a `TypeError`).
 */

/** Keys no Intelligence payload may hold (sections 15 and 18; FIX-INT-002 review M-1). */
export const FORBIDDEN_PAYLOAD_KEYS: readonly string[] = Object.freeze([
  'subject_user_id',
  'user_id',
  'diagnostic_case_id',
  'source_event_id',
  'code',
  'outcome',
  'classification',
  'confidence',
]);

function refuse(identity: IntelligenceEventIdentity, what: string): never {
  throw new TypeError(`${identity.constant}: ${what}`);
}

function envelope(
  actor: SystemActor,
  identity: IntelligenceEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  occurredAt: Date,
  payload: object,
): OutboxEventInput {
  if (Object.keys(payload).some((key) => FORBIDDEN_PAYLOAD_KEYS.includes(key))) {
    refuse(identity, 'the payload names a forbidden field');
  }
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: INTELLIGENCE_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: occurredAt,
    actor_type: actor.type,
    actor_id: actor.actorId,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({ ...payload }),
  });
}

const STAGE_FIELD = Object.freeze({
  HUMAN_REVIEW: 'humanReview',
  TECHNICIAN_CONFIRMATION: 'technicianConfirmation',
  FINAL_OUTCOME: 'finalOutcome',
} as const);

/**
 * One stage of one evaluation was written. `recordedAt` is the instant of the write (the
 * evaluation's `updatedAt` as saved), never the instant of the stage's source event.
 */
export function modelEvaluationRecordedEvent(
  actor: SystemActor,
  evaluation: ModelEvaluation,
  stage: EvaluationStage,
): OutboxEventInput {
  if (stage !== 'AI_PREDICTION') {
    if (!Object.hasOwn(STAGE_FIELD, stage)) refuse(MODEL_EVALUATION_RECORDED, 'unknown stage');
    if (evaluation[STAGE_FIELD[stage]] === null) {
      refuse(MODEL_EVALUATION_RECORDED, 'the evaluation does not hold the stage');
    }
  }
  const payload: ModelEvaluationRecordedPayloadV1 = {
    model_evaluation_id: evaluation.id,
    stage,
    model_version_id: evaluation.prediction.modelVersionId,
    prompt_version_id: evaluation.prediction.promptVersionId,
    rule_version_id: evaluation.prediction.ruleVersionId,
    recorded_at: evaluation.updatedAt.toISOString(),
  };
  return envelope(
    actor,
    MODEL_EVALUATION_RECORDED,
    { type: INTELLIGENCE_EVENT_AGGREGATES.evaluation, id: evaluation.id },
    evaluation.updatedAt,
    payload,
  );
}

/** A rebuild completed: the projection is `CURRENT` again (invariant 6). */
export function projectionRebuiltEvent(
  actor: SystemActor,
  projection: EventProjection,
): OutboxEventInput {
  if (projection.state !== SERVABLE_PROJECTION_STATE) {
    refuse(PROJECTION_REBUILT, 'the projection is not CURRENT');
  }
  const payload: ProjectionRebuiltPayloadV1 = {
    event_projection_id: projection.id,
    projection_key: projection.projectionKey,
    rebuilt_at: projection.stateChangedAt.toISOString(),
  };
  return envelope(
    actor,
    PROJECTION_REBUILT,
    { type: INTELLIGENCE_EVENT_AGGREGATES.projection, id: projection.id },
    projection.stateChangedAt,
    payload,
  );
}
