import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import type {
  EvaluationLink,
  EvaluationLinkKind,
  ModelEvaluation,
} from '../../domain/aggregates/model.js';
import {
  INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND,
  INTELLIGENCE_WRITE_CONFLICT,
} from '../../domain/errors/intelligence-errors.js';
import { isCode } from '../../domain/value-objects/checks.js';
import type { EvaluationStage } from '../../domain/value-objects/vocabulary.js';
import {
  consentRefusalOf,
  recordModelEvaluationCommand,
  requireEvaluationConsent,
} from './evaluation-commands.js';
import { fieldsOf, optionalUuidOf, sourceOf, uuidOf } from './event-fields.js';
import { deletePersonRecords, totalOf } from './person-records.js';
import { type IntelligenceRuntime, systemActorOf } from './runtime.js';

/**
 * `EvaluateModels` and the consent withdrawal (FIX-INT-004 plan D-7 to D-12; specification section
 * 16; invariant 5; OD-W9-14, decided A in founder round 27). Seven consumers build the evaluation
 * record of a consented case from the canonical events of its loop, one stage per event, never
 * merged; an eighth deletes a person's records when the consent is withdrawn.
 *
 * - `intelligence.evaluation-case-created` (`DIAGNOSTIC_CASE_CREATED`): the case's person is
 *   `created_by_user_id`. Their consent is read live and the case link is written **only when it is
 *   granted** (D-8): nothing about a person who did not consent is stored.
 * - `intelligence.evaluation-prediction` (`AI_ANALYSIS_COMPLETED`): the prediction stage of a
 *   linked case (D-7): the outcome and the model, prompt and rule version record ids. The
 *   evaluation's id is random (never derived from another domain's id: review M-2), and an
 *   `ANALYSIS` link remembers which prediction event the analysis is.
 * - `intelligence.evaluation-human-review` (`HUMAN_REVIEW_COMPLETED`): the review stage of the
 *   evaluation its `analysis_id` names, found through the `ANALYSIS` link; a review of no analysis
 *   has no prediction to attach to, and a review dated before its prediction is skipped.
 * - `intelligence.evaluation-service-requested` (`SERVICE_REQUESTED`) and
 *   `intelligence.evaluation-work-order-created` (`WORK_ORDER_CREATED`): the chain links (D-9), each
 *   only when the parent link exists and the consent is still granted; a service request made by
 *   someone other than the case's person is not linked (their consent was never read).
 * - `intelligence.evaluation-technician-finding` (`TECHNICIAN_FINDING_RECORDED`) and
 *   `intelligence.evaluation-service-outcome` (`SERVICE_OUTCOME_RECORDED`): the technician and
 *   final-outcome stages, attached to the case's newest prediction not later than the event. A
 *   correction (`supersedes_*` set) is skipped: a stage is written once.
 * - `intelligence.consent-withdrawn` (`CONSENT_WITHDRAWN`, consent type `ai_training_evaluation`,
 *   any scope) deletes the person's records (D-12), audited with counts and the event, never the
 *   person.
 *
 * **Duplicates and order (D-11).** The platform marker, plus each write's own key (a link per kind
 * and reference, an evaluation per prediction event, a stage once). An event whose predecessor (a
 * link, a prediction) is absent is skipped and writes nothing: the predecessor may never come,
 * because the person did not consent. A stage that arrives before its prediction is therefore lost,
 * never misattributed; each such skip is logged by consumer and reason, with no id. A consent that cannot be verified (a throw, another answer) is rethrown, so
 * the runner retries and nothing is written meanwhile; `NOT_GRANTED` and a person with an erasure
 * tombstone are skipped. Every write is `RecordModelEvaluation`'s or follows
 * `requireEvaluationConsent`: the person's transaction lock, then the live read (D-12).
 *
 * No log line, audit row or error carries the person's id or the case id.
 */

export const EVALUATION_CONSUMERS = Object.freeze({
  caseCreated: 'intelligence.evaluation-case-created',
  prediction: 'intelligence.evaluation-prediction',
  humanReview: 'intelligence.evaluation-human-review',
  serviceRequested: 'intelligence.evaluation-service-requested',
  workOrderCreated: 'intelligence.evaluation-work-order-created',
  technicianFinding: 'intelligence.evaluation-technician-finding',
  serviceOutcome: 'intelligence.evaluation-service-outcome',
} as const);

export const CONSENT_WITHDRAWN_CONSUMER = 'intelligence.consent-withdrawn';

/** Customer & Identity's consent type of AI training and evaluation use (OD-W9-14). */
export const AI_TRAINING_EVALUATION = 'ai_training_evaluation';

/** Diagnosis & AI's five closed outcomes: the code of the prediction and of the review (D-10). */
export const DIAGNOSIS_OUTCOMES: readonly string[] = Object.freeze([
  'RESULT_READY',
  'MORE_EVIDENCE_REQUIRED',
  'HUMAN_REVIEW_REQUIRED',
  'SAFETY_ESCALATION',
  'UNSUPPORTED',
]);

/** The only value the technician finding's contract has: that a confirmed finding exists (D-10). */
export const TECHNICIAN_CONFIRMED = 'TECHNICIAN_CONFIRMED';

/**
 * A delivery that ends with no write because what it follows is absent (D-11): counted in the log
 * by consumer and reason, never with an id, so a lost stage is visible to an operator.
 */
function skipped(
  runtime: IntelligenceRuntime,
  consumer: string,
  reason: 'predecessor_absent' | 'not_the_subject' | 'before_prediction' | 'already_evaluated',
): ConsumerEffect {
  try {
    runtime.logger.info('intelligence evaluation event skipped', { consumer, reason });
  } catch {
    // telemetry never fails a delivery
  }
  return 'skipped';
}

function outcomeOf(payload: Readonly<Record<string, unknown>>, consumer: string): string {
  const outcome = payload.outcome;
  if (typeof outcome !== 'string' || !DIAGNOSIS_OUTCOMES.includes(outcome)) {
    throw new TypeError(`${consumer}: outcome is not one of the closed outcomes`);
  }
  return outcome;
}

/**
 * A refusal that means "this person's case is not evaluated" ends the delivery with no write; an
 * unverified consent, and anything else, is rethrown for the runner to retry (D-11).
 */
async function unlessNotAllowed(work: () => Promise<ConsumerEffect>): Promise<ConsumerEffect> {
  try {
    return await work();
  } catch (error) {
    const refusal = consentRefusalOf(error);
    if (refusal === 'NOT_GRANTED' || refusal === 'ERASURE_REQUESTED') return 'skipped';
    throw error;
  }
}

/** A link written after the live consent read, with its audit row (the link's id, never the person). */
async function recordLink(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  name: string,
  input: {
    readonly linkKind: EvaluationLinkKind;
    readonly referenceId: string;
    readonly diagnosticCaseId: string;
    readonly subjectUserId: string;
    readonly sourceEventId: string;
  },
): Promise<ConsumerEffect> {
  return unlessNotAllowed(async () => {
    const consentCheckedAt = await requireEvaluationConsent(runtime, tx, input.subjectUserId);
    const { link, created } = await runtime.links.recordLink(tx, { ...input, consentCheckedAt });
    if (!created) return 'skipped';
    await runtime.audit(tx, {
      actor: { type: 'system', id: systemActorOf(runtime, name).actorId },
      action: 'intelligence.evaluation.link-recorded',
      resource: { type: 'evaluation_link', id: link.id },
      after: { link_kind: link.linkKind },
    });
    return 'applied';
  });
}

async function onCaseCreated(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = EVALUATION_CONSUMERS.caseCreated;
  const payload = fieldsOf(event, name, ['diagnostic_case_id', 'created_by_user_id']);
  const caseId = uuidOf(payload, 'diagnostic_case_id', name);
  return recordLink(runtime, tx, name, {
    linkKind: 'DIAGNOSTIC_CASE',
    referenceId: caseId,
    diagnosticCaseId: caseId,
    subjectUserId: uuidOf(payload, 'created_by_user_id', name),
    sourceEventId: sourceOf(event, name).eventId,
  });
}

/** A chain link (D-9): written only when the parent link exists. */
async function chainLink(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
  name: string,
  parent: { readonly kind: EvaluationLinkKind; readonly field: string },
  child: { readonly kind: EvaluationLinkKind; readonly field: string },
  /** The payload field naming who acted, when the event has one. */
  actorField?: string,
): Promise<ConsumerEffect> {
  const payload = fieldsOf(event, name, [
    parent.field,
    child.field,
    ...(actorField === undefined ? [] : [actorField]),
  ]);
  const parentLink = await runtime.links.findLink(
    tx,
    parent.kind,
    uuidOf(payload, parent.field, name),
  );
  if (parentLink === undefined) return skipped(runtime, name, 'predecessor_absent');
  // only the case's own person consented: a request another person made for the case is theirs
  if (actorField !== undefined && uuidOf(payload, actorField, name) !== parentLink.subjectUserId) {
    return skipped(runtime, name, 'not_the_subject');
  }
  return recordLink(runtime, tx, name, {
    linkKind: child.kind,
    referenceId: uuidOf(payload, child.field, name),
    diagnosticCaseId: parentLink.diagnosticCaseId,
    subjectUserId: parentLink.subjectUserId,
    sourceEventId: sourceOf(event, name).eventId,
  });
}

const onServiceRequested = (
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> =>
  chainLink(
    runtime,
    tx,
    event,
    EVALUATION_CONSUMERS.serviceRequested,
    { kind: 'DIAGNOSTIC_CASE', field: 'diagnostic_case_id' },
    { kind: 'SERVICE_REQUEST', field: 'service_request_id' },
    'requester_user_id',
  );

const onWorkOrderCreated = (
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> =>
  chainLink(
    runtime,
    tx,
    event,
    EVALUATION_CONSUMERS.workOrderCreated,
    { kind: 'SERVICE_REQUEST', field: 'service_request_id' },
    { kind: 'WORK_ORDER', field: 'work_order_id' },
  );

async function onPrediction(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = EVALUATION_CONSUMERS.prediction;
  const payload = fieldsOf(event, name, [
    'diagnostic_case_id',
    'analysis_id',
    'outcome',
    'model_version_id',
    'prompt_version_id',
    'rule_version_id',
  ]);
  const source = sourceOf(event, name);
  const outcome = outcomeOf(payload, name);
  const link = await runtime.links.findLink(
    tx,
    'DIAGNOSTIC_CASE',
    uuidOf(payload, 'diagnostic_case_id', name),
  );
  if (link === undefined) return skipped(runtime, name, 'predecessor_absent');
  const analysisId = uuidOf(payload, 'analysis_id', name);
  // an analysis is evaluated once (D-11): a second event naming it writes nothing
  const known = await runtime.links.findLink(tx, 'ANALYSIS', analysisId);
  if (known !== undefined && known.sourceEventId !== source.eventId) {
    return skipped(runtime, name, 'already_evaluated');
  }
  return unlessNotAllowed(async () => {
    const answer = await recordModelEvaluationCommand(runtime, tx, {
      actor: systemActorOf(runtime, name),
      stage: 'AI_PREDICTION',
      diagnosticCaseId: link.diagnosticCaseId,
      subjectUserId: link.subjectUserId,
      prediction: {
        outcome,
        // no canonical event carries a classification or a confidence (D-7)
        classification: null,
        confidence: null,
        modelVersionId: optionalUuidOf(payload, 'model_version_id', name),
        promptVersionId: optionalUuidOf(payload, 'prompt_version_id', name),
        ruleVersionId: optionalUuidOf(payload, 'rule_version_id', name),
        sourceEventId: source.eventId,
        at: source.occurredAt,
      },
    });
    // which prediction event the analysis is, so a review naming the analysis finds its evaluation;
    // written in the command's transaction, after its consent read under the person's lock
    await runtime.links.recordLink(tx, {
      linkKind: 'ANALYSIS',
      referenceId: analysisId,
      diagnosticCaseId: link.diagnosticCaseId,
      subjectUserId: link.subjectUserId,
      sourceEventId: source.eventId,
      consentCheckedAt: runtime.clock(),
    });
    return answer.outcome === 'created' ? 'applied' : 'skipped';
  });
}

/**
 * One later stage of one evaluation. An evaluation deleted meanwhile (a withdrawal) and a stage
 * already recorded from another event (write-once: invariant 5) end the delivery with no write.
 */
async function recordStage(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  name: string,
  evaluationId: string,
  stage: Exclude<EvaluationStage, 'AI_PREDICTION'>,
  value: { readonly code: string; readonly sourceEventId: string; readonly at: Date },
): Promise<ConsumerEffect> {
  return unlessNotAllowed(async () => {
    try {
      const answer = await recordModelEvaluationCommand(runtime, tx, {
        actor: systemActorOf(runtime, name),
        stage,
        evaluationId,
        value,
      });
      return answer.outcome === 'changed' ? 'applied' : 'skipped';
    } catch (error) {
      if (
        isAppError(error) &&
        (error.code === INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND.code ||
          error.code === INTELLIGENCE_WRITE_CONFLICT.code)
      ) {
        return 'skipped';
      }
      throw error;
    }
  });
}

async function onHumanReview(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = EVALUATION_CONSUMERS.humanReview;
  const payload = fieldsOf(event, name, ['analysis_id', 'outcome']);
  const source = sourceOf(event, name);
  const code = outcomeOf(payload, name);
  const analysisId = optionalUuidOf(payload, 'analysis_id', name);
  // a review of no analysis has no AI prediction to be compared with
  if (analysisId === null) return 'skipped';
  const link = await runtime.links.findLink(tx, 'ANALYSIS', analysisId);
  if (link === undefined) return skipped(runtime, name, 'predecessor_absent');
  const evaluation = (
    await runtime.evaluations.listEvaluationsOfCase(tx, link.diagnosticCaseId)
  ).find((e) => e.prediction.sourceEventId === link.sourceEventId);
  if (evaluation === undefined) return skipped(runtime, name, 'predecessor_absent');
  // a review cannot precede the prediction it reviews (producer clocks may disagree): not stored
  if (source.occurredAt.getTime() < evaluation.prediction.at.getTime()) {
    return skipped(runtime, name, 'before_prediction');
  }
  return recordStage(runtime, tx, name, evaluation.id, 'HUMAN_REVIEW', {
    code,
    sourceEventId: source.eventId,
    at: source.occurredAt,
  });
}

/** The case's newest prediction not later than the instant (D-9), or `undefined`. */
function predictionBefore(
  evaluations: readonly ModelEvaluation[],
  at: Date,
): ModelEvaluation | undefined {
  return evaluations
    .filter((e) => e.prediction.at.getTime() <= at.getTime())
    .sort(
      (a, b) => b.prediction.at.getTime() - a.prediction.at.getTime() || (a.id < b.id ? 1 : -1),
    )[0];
}

/** A stage a work order's event carries: found through the work order's link. */
async function workOrderStage(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
  name: string,
  stage: 'TECHNICIAN_CONFIRMATION' | 'FINAL_OUTCOME',
  supersedes: string,
  codeOf: (payload: Readonly<Record<string, unknown>>) => string,
): Promise<ConsumerEffect> {
  const payload = fieldsOf(event, name, ['work_order_id', supersedes]);
  const source = sourceOf(event, name);
  const code = codeOf(payload);
  // a correction of an earlier record: the stage is written once (D-9)
  if (payload[supersedes] !== null) return 'skipped';
  const link: EvaluationLink | undefined = await runtime.links.findLink(
    tx,
    'WORK_ORDER',
    uuidOf(payload, 'work_order_id', name),
  );
  if (link === undefined) return skipped(runtime, name, 'predecessor_absent');
  const evaluation = predictionBefore(
    await runtime.evaluations.listEvaluationsOfCase(tx, link.diagnosticCaseId),
    source.occurredAt,
  );
  if (evaluation === undefined) return skipped(runtime, name, 'predecessor_absent');
  return recordStage(runtime, tx, name, evaluation.id, stage, {
    code,
    sourceEventId: source.eventId,
    at: source.occurredAt,
  });
}

const onTechnicianFinding = (
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> => {
  const name = EVALUATION_CONSUMERS.technicianFinding;
  return workOrderStage(
    runtime,
    tx,
    event,
    name,
    'TECHNICIAN_CONFIRMATION',
    'supersedes_finding_id',
    (payload) => {
      if (payload.source_type !== TECHNICIAN_CONFIRMED) {
        throw new TypeError(`${name}: source_type is not the contract's value`);
      }
      return TECHNICIAN_CONFIRMED;
    },
  );
};

const onServiceOutcome = (
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> => {
  const name = EVALUATION_CONSUMERS.serviceOutcome;
  return workOrderStage(
    runtime,
    tx,
    event,
    name,
    'FINAL_OUTCOME',
    'supersedes_outcome_id',
    (payload) => {
      // Service Execution's governed outcome list; the registered schema is the closed shape
      if (!isCode(payload.outcome_code)) {
        throw new TypeError(`${name}: outcome_code is not a code`);
      }
      return payload.outcome_code;
    },
  );
};

/**
 * D-12 (OD-W9-14 placeholder: a withdrawal deletes). Any scope: the consent read `RecordModelEvaluation`
 * relies on is the account's, and a narrower withdrawal is still a withdrawal of this use.
 */
async function onConsentWithdrawn(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = CONSENT_WITHDRAWN_CONSUMER;
  const payload = fieldsOf(event, name, ['user_id', 'consent_type']);
  // another consent type (marketing, media capture, ...) is not Intelligence's
  if (payload.consent_type !== AI_TRAINING_EVALUATION) return 'skipped';
  const source = sourceOf(event, name);
  const counts = await deletePersonRecords(runtime, tx, uuidOf(payload, 'user_id', name), {
    assignments: false,
  });
  if (totalOf(counts) === 0) return 'skipped';
  await runtime.audit(tx, {
    actor: { type: 'system', id: systemActorOf(runtime, name).actorId },
    action: 'intelligence.evaluation.consent-withdrawn',
    resource: { type: 'canonical_event', id: source.eventId },
    after: {
      model_evaluations: counts.evaluations,
      evaluation_links: counts.links,
      analytics_facts: counts.facts,
      metric_value_sources: counts.valueSources,
    },
  });
  return 'applied';
}

type Handler = (
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
) => Promise<ConsumerEffect>;

export function consumerOf(
  runtime: IntelligenceRuntime,
  name: string,
  eventType: string,
  handle: Handler,
): EventConsumer {
  // an unregistered actor key fails the composition, not the first delivery
  systemActorOf(runtime, name);
  return defineEventConsumer({
    name,
    eventType,
    versions: [1],
    handle: (tx, event) => handle(runtime, tx, event),
  });
}

/** The seven `EvaluateModels` consumers and the withdrawal consumer. */
export function createEvaluationConsumers(runtime: IntelligenceRuntime): readonly EventConsumer[] {
  const c = EVALUATION_CONSUMERS;
  const t = CONSUMED_EVENT_TYPES;
  return Object.freeze([
    consumerOf(runtime, c.caseCreated, t.DIAGNOSTIC_CASE_CREATED, onCaseCreated),
    consumerOf(runtime, c.prediction, t.AI_ANALYSIS_COMPLETED, onPrediction),
    consumerOf(runtime, c.humanReview, t.HUMAN_REVIEW_COMPLETED, onHumanReview),
    consumerOf(runtime, c.serviceRequested, t.SERVICE_REQUESTED, onServiceRequested),
    consumerOf(runtime, c.workOrderCreated, t.WORK_ORDER_CREATED, onWorkOrderCreated),
    consumerOf(runtime, c.technicianFinding, t.TECHNICIAN_FINDING_RECORDED, onTechnicianFinding),
    consumerOf(runtime, c.serviceOutcome, t.SERVICE_OUTCOME_RECORDED, onServiceOutcome),
    consumerOf(runtime, CONSENT_WITHDRAWN_CONSUMER, t.CONSENT_WITHDRAWN, onConsentWithdrawn),
  ]);
}
