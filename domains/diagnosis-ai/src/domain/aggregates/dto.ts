import type {
  AIAnalysis,
  DiagnosticCase,
  HumanReview,
  MediaAsset,
} from './model.js';
import type {
  AnalysisOutcome,
  CaseStatus,
  MediaProcessingStatus,
  ReviewStatus,
} from '../value-objects/vocabulary.js';

/**
 * The DTOs of the public contract (FIX-DIAG-001 decision D-20): identifiers, closed-vocabulary
 * values, versions and ISO timestamps. A DTO never carries a bucket, an object key, a checksum, a
 * transcript, an answer, reviewer notes or a user identifier: those are CONFIDENTIAL or RESTRICTED
 * (Data Architecture section 9) and reach a caller only through a purpose-built query of
 * FIX-DIAG-002 after authorization.
 */

export interface DiagnosticCaseDto {
  readonly id: string;
  readonly propertyId: string;
  readonly equipmentId: string | null;
  readonly status: CaseStatus;
  readonly version: number;
  readonly createdAt: string;
}

export interface MediaAssetDto {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly processingStatus: MediaProcessingStatus;
  readonly verified: boolean;
}

export interface AIAnalysisDto {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly outcome: AnalysisOutcome;
  readonly providerKey: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  readonly propertyContextVersion: number;
  readonly recordedAt: string;
}

export interface HumanReviewDto {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly status: ReviewStatus;
  readonly outcome: AnalysisOutcome | null;
  readonly version: number;
  readonly requestedAt: string;
}

export const toDiagnosticCaseDto = (value: DiagnosticCase): DiagnosticCaseDto =>
  Object.freeze({
    id: value.id,
    propertyId: value.propertyId,
    equipmentId: value.equipmentId,
    status: value.status,
    version: value.version,
    createdAt: value.createdAt.toISOString(),
  });

export const toMediaAssetDto = (value: MediaAsset): MediaAssetDto =>
  Object.freeze({
    id: value.id,
    diagnosticCaseId: value.ownerEntityId,
    contentType: value.contentType,
    sizeBytes: value.sizeBytes,
    processingStatus: value.processingStatus,
    verified: value.verifiedAt !== null,
  });

export const toAIAnalysisDto = (value: AIAnalysis): AIAnalysisDto =>
  Object.freeze({
    id: value.id,
    diagnosticCaseId: value.diagnosticCaseId,
    outcome: value.outcome,
    providerKey: value.providerKey,
    modelVersionId: value.modelVersionId,
    promptVersionId: value.promptVersionId,
    ruleVersionId: value.ruleVersionId,
    propertyContextVersion: value.propertyContextVersion,
    recordedAt: value.recordedAt.toISOString(),
  });

export const toHumanReviewDto = (value: HumanReview): HumanReviewDto =>
  Object.freeze({
    id: value.id,
    diagnosticCaseId: value.diagnosticCaseId,
    status: value.status,
    outcome: value.outcome,
    version: value.version,
    requestedAt: value.requestedAt.toISOString(),
  });
