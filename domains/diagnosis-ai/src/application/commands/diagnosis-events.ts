import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  AI_ANALYSIS_COMPLETED,
  AI_ANALYSIS_STARTED,
  DIAGNOSIS_PRODUCER,
  DIAGNOSTIC_CASE_AGGREGATE,
  DIAGNOSTIC_CASE_CREATED,
  DIAGNOSTIC_CASE_SAFETY_CLOSED,
  DIAGNOSTIC_CASE_SUBMITTED,
  DIAGNOSTIC_RESULT_READY,
  type DiagnosisEventIdentity,
  ESTIMATE_CREATED,
  HUMAN_REVIEW_COMPLETED,
  HUMAN_REVIEW_REQUESTED,
  MEDIA_PROCESSING_COMPLETED,
  MEDIA_UPLOADED,
  MEDIA_UPLOAD_AUTHORIZED,
  MORE_EVIDENCE_REQUESTED,
  PRELIMINARY_SCOPE_CREATED,
  SAFETY_ESCALATED,
} from '../../contracts/events.js';
import type {
  AIAnalysisAggregate,
  DiagnosticCase,
  EstimateVersion,
  HumanReview,
  MediaAsset,
  PreliminaryScope,
  Recommendation,
} from '../../domain/aggregates/model.js';
import type { CaseTransitionRecord } from '../../domain/state-machines/operation-support.js';
import type { AnalysisOutcome } from '../../domain/value-objects/vocabulary.js';
import type { SafetyCheck } from '../../infrastructure/repositories/application-repository.js';

/**
 * The outbox inputs of the fourteen Diagnosis & AI events (FIX-DIAG-004 Part A, decisions D-1 to
 * D-5), built from the aggregates as the repositories saved them. Pure: no clock, no I/O. The
 * outbox mints `event_id` and `recorded_at`, takes the correlation from the unit of work and
 * validates the whole envelope against the registered schema before any statement (FIX-EVT-002).
 * Payloads carry identifiers, closed statuses and counts: never an intake answer, a transcript, a
 * review note, an object key, a link, the code of a finding, hypothesis or recommendation, or
 * scope or estimate content. Version references are record ids, never a provider key.
 */

/** Who acted (ADR-0012 R2 to R5): a user by internal id, or the registered AI worker. */
export interface EventActor {
  readonly type: 'user' | 'system';
  readonly id: string;
}

/** What every builder needs besides the saved records. */
export interface EventContext {
  readonly actor: EventActor;
  /** The server instant of the state change: the saved row's own timestamp (D-5). */
  readonly occurredAt: Date;
}

function envelope(
  context: EventContext,
  identity: DiagnosisEventIdentity,
  saved: DiagnosticCase,
  payload: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: DIAGNOSIS_PRODUCER,
    aggregate_type: DIAGNOSTIC_CASE_AGGREGATE,
    aggregate_id: saved.id,
    occurred_at: context.occurredAt,
    actor_type: context.actor.type,
    actor_id: context.actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({
      diagnostic_case_id: saved.id,
      case_version: saved.version,
      ...payload,
    }),
  });
}

const iso = (value: Date | null, what: string): string => {
  if (value === null) throw new TypeError(`${what}: the instant is not set`);
  return value.toISOString();
};

function requireStatus(saved: DiagnosticCase, identity: DiagnosisEventIdentity, status: string) {
  if (saved.status !== status) {
    throw new TypeError(`${identity.constant}: the case is ${saved.status}, not ${status}`);
  }
}

function uploadClass(asset: MediaAsset, identity: DiagnosisEventIdentity): 'original' | 'audio' {
  const klass = asset.objectKey.split('/')[2];
  if (klass !== 'original' && klass !== 'audio') {
    throw new TypeError(`${identity.constant}: an upload is an original or audio object`);
  }
  return klass;
}

export function diagnosticCaseCreatedEvent(
  context: EventContext,
  saved: DiagnosticCase,
): OutboxEventInput {
  requireStatus(saved, DIAGNOSTIC_CASE_CREATED, 'DRAFT');
  return envelope(context, DIAGNOSTIC_CASE_CREATED, saved, {
    property_id: saved.propertyId,
    household_id: saved.householdId,
    created_by_user_id: saved.userId,
    equipment_id: saved.equipmentId,
    status: 'DRAFT',
  });
}

export function diagnosticCaseSubmittedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  facts: {
    readonly verifiedMediaCount: number;
    readonly check: SafetyCheck;
    readonly propertyContextVersion: number;
  },
): OutboxEventInput {
  requireStatus(saved, DIAGNOSTIC_CASE_SUBMITTED, 'SUBMITTED');
  return envelope(context, DIAGNOSTIC_CASE_SUBMITTED, saved, {
    property_id: saved.propertyId,
    status: 'SUBMITTED',
    verified_media_count: facts.verifiedMediaCount,
    safety_check_id: facts.check.id,
    safety_check_outcome: facts.check.outcome,
    safety_policy_decision_id: facts.check.decisionId,
    property_context_version: facts.propertyContextVersion,
  });
}

export function mediaUploadAuthorizedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  asset: MediaAsset,
  expiresAt: Date,
): OutboxEventInput {
  return envelope(context, MEDIA_UPLOAD_AUTHORIZED, saved, {
    media_asset_id: asset.id,
    object_class: uploadClass(asset, MEDIA_UPLOAD_AUTHORIZED),
    content_type: asset.contentType,
    size_bytes: asset.sizeBytes,
    expires_at: expiresAt.toISOString(),
  });
}

export function mediaUploadedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  asset: MediaAsset,
): OutboxEventInput {
  if (asset.processingStatus !== 'UPLOADED') {
    throw new TypeError('MEDIA_UPLOADED: the asset is not UPLOADED');
  }
  return envelope(context, MEDIA_UPLOADED, saved, {
    media_asset_id: asset.id,
    object_class: uploadClass(asset, MEDIA_UPLOADED),
    content_type: asset.contentType,
    size_bytes: asset.sizeBytes,
    processing_status: 'UPLOADED',
    verified_at: iso(asset.verifiedAt, 'MEDIA_UPLOADED'),
  });
}

/** Registered here; its call site is the media job of FIX-DIAG-006 (plan D-2). */
export function mediaProcessingCompletedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  asset: MediaAsset,
  failureCode: string | null,
): OutboxEventInput {
  if (!['PROCESSED', 'FAILED', 'REJECTED'].includes(asset.processingStatus)) {
    throw new TypeError('MEDIA_PROCESSING_COMPLETED: the asset has no final processing status');
  }
  return envelope(context, MEDIA_PROCESSING_COMPLETED, saved, {
    media_asset_id: asset.id,
    object_class: asset.objectKey.split('/')[2],
    processing_status: asset.processingStatus,
    failure_code: failureCode,
  });
}

export function aiAnalysisStartedEvent(
  context: EventContext,
  saved: DiagnosticCase,
): OutboxEventInput {
  requireStatus(saved, AI_ANALYSIS_STARTED, 'ANALYZING');
  return envelope(context, AI_ANALYSIS_STARTED, saved, {
    property_id: saved.propertyId,
    status: 'ANALYZING',
  });
}

export function aiAnalysisCompletedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  recorded: AIAnalysisAggregate,
): OutboxEventInput {
  const { analysis } = recorded;
  return envelope(context, AI_ANALYSIS_COMPLETED, saved, {
    analysis_id: analysis.id,
    outcome: analysis.outcome,
    case_status: saved.status,
    model_version_id: analysis.modelVersionId,
    prompt_version_id: analysis.promptVersionId,
    rule_version_id: analysis.ruleVersionId,
    property_context_version: analysis.propertyContextVersion,
    hypothesis_count: recorded.hypotheses.length,
    safety_finding_ids: recorded.safetyFindings.map((finding) => finding.id),
  });
}

export function moreEvidenceRequestedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  source: {
    readonly requestedBy: 'AI_ANALYSIS' | 'HUMAN_REVIEW';
    readonly analysisId: string | null;
    readonly reviewId: string | null;
  },
): OutboxEventInput {
  requireStatus(saved, MORE_EVIDENCE_REQUESTED, 'DRAFT');
  return envelope(context, MORE_EVIDENCE_REQUESTED, saved, {
    status: 'DRAFT',
    requested_by: source.requestedBy,
    analysis_id: source.analysisId,
    review_id: source.reviewId,
  });
}

export function safetyEscalatedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  recorded: AIAnalysisAggregate,
  check: SafetyCheck | undefined,
): OutboxEventInput {
  const { analysis } = recorded;
  if (analysis.outcome !== 'SAFETY_ESCALATION') {
    throw new TypeError('SAFETY_ESCALATED: the analysis outcome is not SAFETY_ESCALATION');
  }
  requireStatus(saved, SAFETY_ESCALATED, 'REVIEW_REQUIRED');
  return envelope(context, SAFETY_ESCALATED, saved, {
    analysis_id: analysis.id,
    case_status: 'REVIEW_REQUIRED',
    model_version_id: analysis.modelVersionId,
    prompt_version_id: analysis.promptVersionId,
    rule_version_id: analysis.ruleVersionId,
    safety_finding_ids: recorded.safetyFindings.map((finding) => finding.id),
    safety_check_id: check?.id ?? null,
  });
}

export function humanReviewRequestedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  review: HumanReview,
  transition: CaseTransitionRecord,
  analysisOutcome: AnalysisOutcome | null,
): OutboxEventInput {
  requireStatus(saved, HUMAN_REVIEW_REQUESTED, 'REVIEW_REQUIRED');
  return envelope(context, HUMAN_REVIEW_REQUESTED, saved, {
    review_id: review.id,
    analysis_id: review.aiAnalysisId,
    status: 'REVIEW_REQUIRED',
    analysis_outcome: analysisOutcome,
    failure_reason: transition.failureReason,
    fallback_reasons: [...transition.fallbackReasons],
  });
}

export function humanReviewCompletedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  review: HumanReview,
): OutboxEventInput {
  if (review.status !== 'COMPLETED' || review.outcome === null || review.reviewerUserId === null) {
    throw new TypeError('HUMAN_REVIEW_COMPLETED: the review is not completed');
  }
  return envelope(context, HUMAN_REVIEW_COMPLETED, saved, {
    review_id: review.id,
    analysis_id: review.aiAnalysisId,
    reviewer_user_id: review.reviewerUserId,
    outcome: review.outcome,
    case_status: saved.status,
  });
}

export function diagnosticResultReadyEvent(
  context: EventContext,
  saved: DiagnosticCase,
  recommendation: Recommendation,
): OutboxEventInput {
  requireStatus(saved, DIAGNOSTIC_RESULT_READY, 'CUSTOMER_DECISION');
  return envelope(context, DIAGNOSTIC_RESULT_READY, saved, {
    status: 'CUSTOMER_DECISION',
    recommendation_id: recommendation.id,
    source_type: recommendation.sourceType,
    analysis_id: recommendation.aiAnalysisId,
    review_id: recommendation.humanReviewId,
    finality: 'NON_FINAL',
  });
}

export function preliminaryScopeCreatedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  scope: PreliminaryScope,
): OutboxEventInput {
  return envelope(context, PRELIMINARY_SCOPE_CREATED, saved, {
    preliminary_scope_id: scope.id,
    scope_version: scope.scopeVersion,
    recommendation_id: scope.recommendationId,
    finality: 'NON_FINAL',
  });
}

export function estimateCreatedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  version: EstimateVersion,
): OutboxEventInput {
  return envelope(context, ESTIMATE_CREATED, saved, {
    estimate_id: version.estimateId,
    estimate_version_id: version.id,
    version_number: version.versionNumber,
    preliminary_scope_id: version.preliminaryScopeId,
    finality: 'NON_FINAL',
  });
}

/**
 * The named reviewer's safety close (FIX-DIAG-005, amendment A-12): the case is `CLOSED` and no
 * result follows. The guidance is a reference (id and version), never text; no note is carried.
 */
export function diagnosticCaseSafetyClosedEvent(
  context: EventContext,
  saved: DiagnosticCase,
  review: HumanReview,
  transition: CaseTransitionRecord,
): OutboxEventInput {
  requireStatus(saved, DIAGNOSTIC_CASE_SAFETY_CLOSED, 'CLOSED');
  if (
    review.status !== 'COMPLETED' ||
    review.reviewerUserId === null ||
    transition.closureBasis === null ||
    transition.guidance === null
  ) {
    throw new TypeError('DIAGNOSTIC_CASE_SAFETY_CLOSED: the review is not a safety close');
  }
  return envelope(context, DIAGNOSTIC_CASE_SAFETY_CLOSED, saved, {
    review_id: review.id,
    reviewer_user_id: review.reviewerUserId,
    guidance_id: transition.guidance.id,
    guidance_version: transition.guidance.version,
    closure_basis: transition.closureBasis,
    case_status: 'CLOSED',
  });
}
