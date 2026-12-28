import type { JsonValue, QueryRow } from '@fixora/platform-database';

import type {
  AIAnalysis,
  AIHypothesis,
  DiagnosticCase,
  Estimate,
  EstimateVersion,
  HumanReview,
  InputReference,
  IntakeAnswer,
  MediaAsset,
  PreliminaryScope,
  Recommendation,
  SafetyFinding,
  Transcript,
} from '../../domain/aggregates/model.js';
import type {
  AnalysisOutcome,
  CaseStatus,
  FindingSource,
  MediaDeletionStatus,
  MediaProcessingStatus,
  MediaRetentionPolicy,
  RecommendationSource,
  ReviewStatus,
  TranscriptSource,
} from '../../domain/value-objects/vocabulary.js';
import type { SafetyAnswerValue } from '../../domain/value-objects/safety-answers.js';
import { toNumber } from './sql.js';

/** Row shapes of the `diagnosis` tables and their mappers; the only place a column name meets a domain field. */

export interface CaseRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly household_id: string | null;
  readonly property_id: string;
  readonly equipment_id: string | null;
  readonly status: CaseStatus;
  readonly status_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}
export const CASE_COLUMNS =
  'id, user_id, household_id, property_id, equipment_id, status, status_changed_at, version, created_at, updated_at';
export const toCase = (row: CaseRow): DiagnosticCase =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    householdId: row.household_id,
    propertyId: row.property_id,
    equipmentId: row.equipment_id,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

export interface AnswerRow extends QueryRow {
  readonly question_key: string;
  readonly answer: JsonValue;
  readonly answered_at: Date;
  readonly question_set_id: string | null;
  readonly question_set_version: number | null;
  readonly earlier_answers: SafetyAnswerValue[] | null;
}
export const toAnswer = (row: AnswerRow): IntakeAnswer =>
  Object.freeze({
    questionKey: row.question_key,
    answer: row.answer,
    answeredAt: row.answered_at,
    ...(row.question_set_id === null || row.question_set_version === null
      ? {}
      : { questionSet: { id: row.question_set_id, version: row.question_set_version } }),
    ...(row.earlier_answers === null ? {} : { earlier: Object.freeze([...row.earlier_answers]) }),
  });

export interface MediaRow extends QueryRow {
  readonly id: string;
  readonly owner_entity_id: string;
  readonly bucket: string;
  readonly object_key: string;
  readonly content_type: string;
  readonly size_bytes: string | number;
  readonly checksum: string | null;
  readonly retention_policy: MediaRetentionPolicy;
  readonly deletion_status: MediaDeletionStatus;
  readonly uploaded_by: string;
  readonly uploaded_at: Date | null;
  readonly verified_at: Date | null;
  readonly processing_status: MediaProcessingStatus;
  readonly source_asset_id: string | null;
  readonly processing_failure_code: string | null;
}
export const MEDIA_COLUMNS =
  'id, owner_entity_id, bucket, object_key, content_type, size_bytes, checksum, retention_policy, deletion_status, uploaded_by, uploaded_at, verified_at, processing_status, source_asset_id, processing_failure_code';
export const toMedia = (row: MediaRow): MediaAsset =>
  Object.freeze({
    id: row.id,
    ownerDomain: 'diagnosis-ai',
    ownerEntityType: 'DiagnosticCase',
    ownerEntityId: row.owner_entity_id,
    bucket: row.bucket,
    objectKey: row.object_key,
    contentType: row.content_type,
    sizeBytes: Number(row.size_bytes),
    checksum: row.checksum,
    classification: 'RESTRICTED',
    retentionPolicy: row.retention_policy,
    deletionStatus: row.deletion_status,
    uploadedBy: row.uploaded_by,
    uploadedAt: row.uploaded_at,
    verifiedAt: row.verified_at,
    processingStatus: row.processing_status,
    sourceAssetId: row.source_asset_id,
    processingFailureCode: row.processing_failure_code,
  });

export interface TranscriptRow extends QueryRow {
  readonly id: string;
  readonly media_asset_id: string;
  readonly revision: number;
  readonly transcript_text: string;
  readonly source_type: TranscriptSource;
  readonly model_version_id: string | null;
  readonly confidence: string | number | null;
  readonly recorded_at: Date;
}
export const TRANSCRIPT_COLUMNS =
  'id, media_asset_id, revision, transcript_text, source_type, model_version_id, confidence, recorded_at';
export const toTranscript = (row: TranscriptRow): Transcript =>
  Object.freeze({
    id: row.id,
    mediaAssetId: row.media_asset_id,
    revision: row.revision,
    text: row.transcript_text,
    sourceType: row.source_type,
    modelVersionId: row.model_version_id,
    confidence: toNumber(row.confidence),
    recordedAt: row.recorded_at,
  });

export interface AnalysisRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly provider_key: string;
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
  readonly input_references: readonly InputReference[];
  readonly property_context_version: number;
  readonly outcome: AnalysisOutcome;
  readonly confidence: string | number | null;
  readonly recorded_at: Date;
}
export const ANALYSIS_COLUMNS =
  'id, diagnostic_case_id, provider_key, model_version_id, prompt_version_id, rule_version_id, input_references, property_context_version, outcome, confidence, recorded_at';
export const toAnalysis = (row: AnalysisRow): AIAnalysis =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    providerKey: row.provider_key,
    modelVersionId: row.model_version_id,
    promptVersionId: row.prompt_version_id,
    ruleVersionId: row.rule_version_id,
    inputReferences: Object.freeze(
      row.input_references.map((r) => Object.freeze({ kind: r.kind, id: r.id })),
    ),
    propertyContextVersion: row.property_context_version,
    outcome: row.outcome,
    sourceType: 'AI_INFERRED',
    confidence: toNumber(row.confidence),
    recordedAt: row.recorded_at,
  });

export interface HypothesisRow extends QueryRow {
  readonly id: string;
  readonly rank: number;
  readonly hypothesis_code: string;
  readonly confidence: string | number | null;
  readonly recorded_at: Date;
}
export const toHypothesis = (row: HypothesisRow): AIHypothesis =>
  Object.freeze({
    id: row.id,
    rank: row.rank,
    hypothesisCode: row.hypothesis_code,
    sourceType: 'AI_INFERRED',
    confidence: toNumber(row.confidence),
    recordedAt: row.recorded_at,
  });

export interface FindingRow extends QueryRow {
  readonly id: string;
  readonly finding_code: string;
  readonly source_type: FindingSource;
  readonly rule_version_id: string | null;
  readonly confidence: string | number | null;
  readonly recorded_at: Date;
}
export const toFinding = (row: FindingRow): SafetyFinding =>
  Object.freeze({
    id: row.id,
    findingCode: row.finding_code,
    sourceType: row.source_type,
    ruleVersionId: row.rule_version_id,
    confidence: toNumber(row.confidence),
    recordedAt: row.recorded_at,
  });

export interface ReviewRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly ai_analysis_id: string | null;
  readonly status: ReviewStatus;
  readonly reviewer_user_id: string | null;
  readonly outcome: AnalysisOutcome | null;
  readonly reviewer_notes: string | null;
  readonly safety_guidance_id: string | null;
  readonly safety_guidance_version: number | null;
  readonly requested_at: Date;
  readonly completed_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}
export const REVIEW_COLUMNS =
  'id, diagnostic_case_id, ai_analysis_id, status, reviewer_user_id, outcome, reviewer_notes, safety_guidance_id, safety_guidance_version, requested_at, completed_at, version, created_at, updated_at';
export const toReview = (row: ReviewRow): HumanReview =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    aiAnalysisId: row.ai_analysis_id,
    status: row.status,
    reviewerUserId: row.reviewer_user_id,
    outcome: row.outcome,
    reviewerNotes: row.reviewer_notes,
    safetyGuidance:
      row.safety_guidance_id === null || row.safety_guidance_version === null
        ? null
        : Object.freeze({ id: row.safety_guidance_id, version: row.safety_guidance_version }),
    sourceType: 'HUMAN_REVIEWED',
    requestedAt: row.requested_at,
    completedAt: row.completed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

export interface RecommendationRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly ai_analysis_id: string | null;
  readonly human_review_id: string | null;
  readonly recommendation_code: string;
  readonly source_type: RecommendationSource;
  readonly confidence: string | number | null;
  readonly recorded_at: Date;
  readonly trade_code: string | null;
}
export const RECOMMENDATION_COLUMNS =
  'id, diagnostic_case_id, ai_analysis_id, human_review_id, recommendation_code, source_type, confidence, recorded_at, trade_code';
export const toRecommendation = (row: RecommendationRow): Recommendation =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    aiAnalysisId: row.ai_analysis_id,
    humanReviewId: row.human_review_id,
    recommendationCode: row.recommendation_code,
    sourceType: row.source_type,
    confidence: toNumber(row.confidence),
    recordedAt: row.recorded_at,
    tradeCode: row.trade_code,
  });

export interface ScopeRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly scope_version: number;
  readonly recommendation_id: string | null;
  readonly content: JsonValue;
  readonly created_at: Date;
}
export const SCOPE_COLUMNS =
  'id, diagnostic_case_id, scope_version, recommendation_id, content, created_at';
export const toScope = (row: ScopeRow): PreliminaryScope =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    scopeVersion: row.scope_version,
    recommendationId: row.recommendation_id,
    content: row.content,
    finality: 'NON_FINAL',
    createdAt: row.created_at,
  });

export interface EstimateRow extends QueryRow {
  readonly id: string;
  readonly diagnostic_case_id: string;
  readonly created_at: Date;
}
export const ESTIMATE_COLUMNS = 'id, diagnostic_case_id, created_at';
export const toEstimate = (row: EstimateRow): Estimate =>
  Object.freeze({
    id: row.id,
    diagnosticCaseId: row.diagnostic_case_id,
    createdAt: row.created_at,
  });

export interface EstimateVersionRow extends QueryRow {
  readonly id: string;
  readonly estimate_id: string;
  readonly diagnostic_case_id: string;
  readonly version_number: number;
  readonly preliminary_scope_id: string | null;
  readonly content: JsonValue;
  readonly created_at: Date;
}
export const ESTIMATE_VERSION_COLUMNS =
  'id, estimate_id, diagnostic_case_id, version_number, preliminary_scope_id, content, created_at';
export const toEstimateVersion = (row: EstimateVersionRow): EstimateVersion =>
  Object.freeze({
    id: row.id,
    estimateId: row.estimate_id,
    diagnosticCaseId: row.diagnostic_case_id,
    versionNumber: row.version_number,
    preliminaryScopeId: row.preliminary_scope_id,
    content: row.content,
    finality: 'NON_FINAL',
    createdAt: row.created_at,
  });
