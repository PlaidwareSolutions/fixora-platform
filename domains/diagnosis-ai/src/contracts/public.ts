/**
 * @fixora/domain-diagnosis-ai - the cross-domain facade (`contracts/public.ts`, entry `.`).
 *
 * FIX-DIAG-001 decision D-20: identifiers, the closed vocabularies and the response DTOs, as types
 * and constants only. No repository, row, SQL, `Transaction` or persistence type is exported (AC-8);
 * the contract test holds the runtime export list. The commands and queries arrive with FIX-DIAG-002.
 */
export {
  ANALYSIS_OUTCOMES,
  CASE_STATUSES,
  MEDIA_DELETION_STATUSES,
  MEDIA_OBJECT_CLASSES,
  MEDIA_PROCESSING_STATUSES,
  MEDIA_RETENTION_POLICIES,
  REVIEW_STATUSES,
} from '../domain/value-objects/vocabulary.js';
export type {
  AnalysisOutcome,
  CaseStatus,
  MediaDeletionStatus,
  MediaObjectClass,
  MediaProcessingStatus,
  MediaRetentionPolicy,
  ReviewStatus,
} from '../domain/value-objects/vocabulary.js';
export type {
  AIAnalysisDto,
  DiagnosticCaseDto,
  HumanReviewDto,
  MediaAssetDto,
} from '../domain/aggregates/dto.js';

/** Opaque identifiers: the domain's records are referred to by uuid strings. */
export type DiagnosticCaseId = string;
export type MediaAssetId = string;
export type AIAnalysisId = string;
export type HumanReviewId = string;
