/**
 * The registered Diagnosis & AI payloads, version 1 (FIX-DIAG-004 Part A, decisions D-1 to D-4). The
 * machine-readable contracts are `contracts/events/diagnosis-ai/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Payloads are facts, not rows (Canonical Event Catalog sections 10 and
 * 14): identifiers, closed statuses and counts, never an intake answer, a transcript, a review note,
 * an object key, a signed link, media, the code of a finding, hypothesis or recommendation, or the
 * content of a scope or an estimate. Version references are record ids, never a provider key.
 */

/** Diagnosis specification section 5: the case statuses the events name. */
export type DiagnosisCaseStatusV1 =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'MEDIA_PROCESSING'
  | 'ANALYZING'
  | 'REVIEW_REQUIRED'
  | 'REVIEWING'
  | 'PRELIMINARY_RESULT_READY'
  | 'CUSTOMER_DECISION'
  | 'CLOSED'
  | 'CANCELLED';

/** Specification section 5, "Analysis outcome"; a review's outcome uses the same set. */
export type DiagnosisOutcomeV1 =
  | 'RESULT_READY'
  | 'MORE_EVIDENCE_REQUIRED'
  | 'HUMAN_REVIEW_REQUIRED'
  | 'SAFETY_ESCALATION'
  | 'UNSUPPORTED';

export type DiagnosisFailureReasonV1 = 'TIMEOUT' | 'PROVIDER_ERROR' | 'MALFORMED_OUTPUT';

export type DiagnosisFallbackReasonV1 =
  | 'SAFETY_ESCALATION_RECORDED'
  | 'SAFETY_FINDING_PRESENT'
  | 'NO_ACTIVE_SAFETY_POLICY'
  | 'SAFETY_POLICY_BLOCKS_RESULT'
  | 'EVIDENCE_RETURN_NOT_ALLOWED';

/** Every Diagnosis event names its case and the case version it left behind. */
interface CaseEventPayloadV1 {
  readonly diagnostic_case_id: string;
  /** The saved case version (Constitution section 6.10: per-aggregate ordering). */
  readonly case_version: number;
}

export interface DiagnosticCaseCreatedPayloadV1 extends CaseEventPayloadV1 {
  readonly property_id: string;
  readonly household_id: string | null;
  readonly created_by_user_id: string;
  readonly equipment_id: string | null;
  readonly status: 'DRAFT';
}

export interface DiagnosticCaseSubmittedPayloadV1 extends CaseEventPayloadV1 {
  readonly property_id: string;
  readonly status: 'SUBMITTED';
  readonly verified_media_count: number;
  readonly safety_check_id: string;
  readonly safety_check_outcome: 'allow' | 'deny' | 'review';
  readonly safety_policy_decision_id: string | null;
  readonly property_context_version: number;
}

export interface MediaUploadAuthorizedPayloadV1 extends CaseEventPayloadV1 {
  readonly media_asset_id: string;
  readonly object_class: 'original' | 'audio';
  readonly content_type: string;
  readonly size_bytes: number;
  readonly expires_at: string;
}

export interface MediaUploadedPayloadV1 extends CaseEventPayloadV1 {
  readonly media_asset_id: string;
  readonly object_class: 'original' | 'audio';
  readonly content_type: string;
  readonly size_bytes: number;
  readonly processing_status: 'UPLOADED';
  readonly verified_at: string;
}

export interface MediaProcessingCompletedPayloadV1 extends CaseEventPayloadV1 {
  readonly media_asset_id: string;
  readonly object_class: 'original' | 'audio' | 'frames' | 'processed';
  readonly processing_status: 'PROCESSED' | 'FAILED' | 'REJECTED';
  readonly failure_code: string | null;
}

export interface AiAnalysisStartedPayloadV1 extends CaseEventPayloadV1 {
  readonly property_id: string;
  readonly status: 'ANALYZING';
}

export interface AiAnalysisCompletedPayloadV1 extends CaseEventPayloadV1 {
  readonly analysis_id: string;
  readonly outcome: DiagnosisOutcomeV1;
  readonly case_status: 'PRELIMINARY_RESULT_READY' | 'DRAFT' | 'REVIEW_REQUIRED';
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
  readonly property_context_version: number;
  readonly hypothesis_count: number;
  readonly safety_finding_ids: readonly string[];
}

export interface MoreEvidenceRequestedPayloadV1 extends CaseEventPayloadV1 {
  readonly status: 'DRAFT';
  readonly requested_by: 'AI_ANALYSIS' | 'HUMAN_REVIEW';
  readonly analysis_id: string | null;
  readonly review_id: string | null;
}

export interface SafetyEscalatedPayloadV1 extends CaseEventPayloadV1 {
  readonly analysis_id: string;
  readonly case_status: 'REVIEW_REQUIRED';
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
  readonly safety_finding_ids: readonly string[];
  readonly safety_check_id: string | null;
}

export interface HumanReviewRequestedPayloadV1 extends CaseEventPayloadV1 {
  readonly review_id: string;
  readonly analysis_id: string | null;
  readonly status: 'REVIEW_REQUIRED';
  readonly analysis_outcome: DiagnosisOutcomeV1 | null;
  readonly failure_reason: DiagnosisFailureReasonV1 | null;
  readonly fallback_reasons: readonly DiagnosisFallbackReasonV1[];
}

export interface HumanReviewCompletedPayloadV1 extends CaseEventPayloadV1 {
  readonly review_id: string;
  readonly analysis_id: string | null;
  readonly reviewer_user_id: string;
  readonly outcome: DiagnosisOutcomeV1;
  readonly case_status: 'PRELIMINARY_RESULT_READY' | 'DRAFT';
}

export interface DiagnosticCaseSafetyClosedPayloadV1 extends CaseEventPayloadV1 {
  readonly review_id: string;
  readonly reviewer_user_id: string;
  readonly guidance_id: string;
  readonly guidance_version: number;
  readonly closure_basis: 'SAFETY_ESCALATION_RECORDED' | 'SAFETY_CHECK_NOT_ALLOWED';
  readonly case_status: 'CLOSED';
}

export interface DiagnosticResultReadyPayloadV1 extends CaseEventPayloadV1 {
  readonly status: 'CUSTOMER_DECISION';
  readonly recommendation_id: string;
  readonly source_type: 'AI_INFERRED' | 'HUMAN_REVIEWED';
  readonly analysis_id: string | null;
  readonly review_id: string | null;
  readonly finality: 'NON_FINAL';
}

export interface PreliminaryScopeCreatedPayloadV1 extends CaseEventPayloadV1 {
  readonly preliminary_scope_id: string;
  readonly scope_version: number;
  readonly recommendation_id: string | null;
  readonly finality: 'NON_FINAL';
}

export interface EstimateCreatedPayloadV1 extends CaseEventPayloadV1 {
  readonly estimate_id: string;
  readonly estimate_version_id: string;
  readonly version_number: number;
  readonly preliminary_scope_id: string | null;
  readonly finality: 'NON_FINAL';
}

/** `ADR-0017` deletion scope of a Diagnosis deletion intent. */
export type DiagnosisDeletionScopeV1 = 'MEDIA_ASSET' | 'PERSONAL_DATA';
export type DiagnosisDeletionReasonV1 = 'RETENTION_EXPIRY' | 'ACCOUNT_DELETION';

/** `DIAGNOSIS_MEDIA_DELETION_REQUESTED` (FIX-DIAG-008): ADR-0017 phase 1, nothing deleted yet. */
export interface DiagnosisMediaDeletionRequestedPayloadV1 {
  readonly intent_id: string;
  readonly generation: number;
  readonly user_id: string;
  readonly scope: DiagnosisDeletionScopeV1;
  readonly reason: DiagnosisDeletionReasonV1;
  readonly requested_at: string;
}

/** `DIAGNOSIS_MEDIA_DELETED` (FIX-DIAG-008): ADR-0017 phase 3 completed. */
export interface DiagnosisMediaDeletedPayloadV1 {
  readonly intent_id: string;
  readonly generation: number;
  readonly scope: DiagnosisDeletionScopeV1;
  readonly reason: DiagnosisDeletionReasonV1;
  readonly deleted_at: string;
}

/** `TRUST_RISK_DELETION_VETOED` and `TRUST_RISK_DELETION_REOPENED` (FIX-DIAG-008). */
export interface TrustRiskDeletionDecisionPayloadV1 {
  readonly intent_id: string;
  readonly generation: number;
  readonly source_domain: string;
  readonly decided_at: string;
}

/** `TRUST_RISK_DELETION_CLEARED` (FIX-DIAG-008): the authoritative late hold check passed. */
export interface TrustRiskDeletionClearedPayloadV1 extends TrustRiskDeletionDecisionPayloadV1 {
  readonly window_ends_at: string;
}
