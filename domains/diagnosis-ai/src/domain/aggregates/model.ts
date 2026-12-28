import type { SafetyAnswerRule, SafetyAnswerValue } from '../value-objects/safety-answers.js';
import type { JsonValue, Transaction } from '@fixora/platform-database';

import type {
  AnalysisOutcome,
  CaseStatus,
  FindingSource,
  MediaDeletionStatus,
  MediaObjectClass,
  MediaProcessingStatus,
  MediaRetentionPolicy,
  RecommendationSource,
  ReviewStatus,
  SafetyGuidanceRef,
  TranscriptSource,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Diagnosis & AI (FIX-DIAG-001 decisions D-3, D-4, D-19).
 * Domain-private: `contracts/public.ts` exports identifiers and DTO types only. Every repository
 * method takes the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The
 * repositories write no audit row and no event: commands do (FIX-DIAG-002, FIX-DIAG-004).
 */

// the case aggregate ----------------------------------------------------------------------------

export interface DiagnosticCase {
  readonly id: string;
  /** Customer & Identity ids, by reference only (Data Architecture section 10). */
  readonly userId: string;
  readonly householdId: string | null;
  /** Home Intelligence ids, by reference only. */
  readonly propertyId: string;
  readonly equipmentId: string | null;
  readonly status: CaseStatus;
  readonly statusChangedAt: Date;
  /** The optimistic-concurrency version; a save compares it and bumps it. */
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** CONFIDENTIAL. One current answer per question; the answer is JSON the intake requirement shapes. */
export interface IntakeAnswer {
  readonly questionKey: string;
  readonly answer: JsonValue;
  readonly answeredAt: Date;
  /** The question set the answer was given under; absent for one recorded before migration `0163`. */
  readonly questionSet?: { readonly id: string; readonly version: number };
  /** What it was before a change in a case already sent; the repository keeps it (G-HO-004-1). */
  readonly earlier?: readonly SafetyAnswerValue[];
}

/** The Data Architecture section 17 metadata of one private object; no bytes and no link (D-12). */
export interface MediaAsset {
  readonly id: string;
  /** Always `diagnosis-ai` and `DiagnosticCase`; the case id is `owner_entity_id`. */
  readonly ownerDomain: 'diagnosis-ai';
  readonly ownerEntityType: 'DiagnosticCase';
  readonly ownerEntityId: string;
  readonly bucket: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksum: string | null;
  readonly classification: 'RESTRICTED';
  readonly retentionPolicy: MediaRetentionPolicy;
  readonly deletionStatus: MediaDeletionStatus;
  readonly uploadedBy: string;
  readonly uploadedAt: Date | null;
  /** Null until the server verified the upload (Constitution section 23). */
  readonly verifiedAt: Date | null;
  readonly processingStatus: MediaProcessingStatus;
  /** The asset an extracted frame or audio object was made from; null for an uploaded object (FIX-DIAG-006 D-6). */
  readonly sourceAssetId: string | null;
  /** The closed reason of a `REJECTED` or `FAILED` asset (FIX-DIAG-006 D-5); null otherwise. */
  readonly processingFailureCode: string | null;
}

/** CONFIDENTIAL personal data (D-2). */
export interface Transcript {
  readonly id: string;
  readonly mediaAssetId: string;
  /** 1 is the first transcript of the asset (the AI original); a human correction is a later revision. */
  readonly revision: number;
  readonly text: string;
  readonly sourceType: TranscriptSource;
  readonly modelVersionId: string | null;
  readonly confidence: number | null;
  readonly recordedAt: Date;
}

export interface DiagnosticCaseAggregate {
  readonly case: DiagnosticCase;
  readonly intakeAnswers: readonly IntakeAnswer[];
  readonly mediaAssets: readonly MediaAsset[];
  readonly transcripts: readonly Transcript[];
}

export interface NewDiagnosticCase {
  readonly id?: string;
  readonly userId: string;
  readonly householdId?: string | null;
  readonly propertyId: string;
  readonly equipmentId?: string | null;
}

/** A new media asset: the object key is derived from the case, the class and the asset id. */
export interface NewMediaAsset {
  readonly id: string;
  readonly objectClass: MediaObjectClass;
  readonly bucket: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksum?: string | null;
  readonly retentionPolicy: MediaRetentionPolicy;
  readonly uploadedBy: string;
  /**
   * An object the media jobs made from another asset (FIX-DIAG-006): it is stored already uploaded,
   * verified and `PROCESSED`, and names its source. Absent for an object a person uploads.
   */
  readonly derivedFrom?: string;
}

/**
 * The next state of a case. `case.version` is the version the caller loaded; the save compares it
 * and a stale one is `VERSION_CONFLICT`. `intakeAnswers`, `mediaAssets` and `transcripts` name the
 * rows to write: a new one is inserted, a stored one gets its mutable columns, and a stored row not
 * named is left as it is (a save removes nothing).
 */
export interface DiagnosticCaseState {
  readonly case: Pick<DiagnosticCase, 'id' | 'status' | 'version'>;
  readonly intakeAnswers?: readonly IntakeAnswer[];
  readonly mediaAssets?: readonly MediaAssetChange[];
  readonly transcripts?: readonly Transcript[];
}

export type MediaAssetChange =
  | { readonly kind: 'new'; readonly asset: NewMediaAsset }
  | {
      readonly kind: 'update';
      readonly id: string;
      readonly changes: Partial<
        Pick<
          MediaAsset,
          | 'checksum'
          | 'sizeBytes'
          | 'retentionPolicy'
          | 'deletionStatus'
          | 'processingStatus'
          | 'uploadedAt'
          | 'verifiedAt'
          | 'processingFailureCode'
        >
      >;
    };

export interface DiagnosticCaseRepository {
  /** Creates a `DRAFT` case at version 1. */
  createCase(tx: Transaction, input: NewDiagnosticCase): Promise<DiagnosticCaseAggregate>;
  loadCase(tx: Transaction, id: string): Promise<DiagnosticCaseAggregate | undefined>;
  /** Compare-and-set on the version; throws `VERSION_CONFLICT` and writes nothing when stale. */
  saveCase(tx: Transaction, next: DiagnosticCaseState): Promise<DiagnosticCaseAggregate>;
  /** Cases in `status`, oldest first (the status/time index), at most `limit`. */
  listCasesByStatus(
    tx: Transaction,
    status: CaseStatus,
    limit: number,
  ): Promise<readonly DiagnosticCase[]>;
  /** The cases of a property that are neither `CLOSED` nor `CANCELLED`, newest first (FIX-HO-006, A-33). */
  listOpenCasesForProperty(
    tx: Transaction,
    propertyId: string,
    limit: number,
  ): Promise<readonly DiagnosticCase[]>;
  /**
   * Records `(caseId, operationId)` once (decision D-14). `recorded: false` means an earlier run of
   * the same operation committed, so the command returns its prior result.
   */
  recordOperation(
    tx: Transaction,
    caseId: string,
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  /** The command name stored for `(caseId, operationId)`, or `undefined` (FIX-DIAG-003 replay check). */
  getOperationCommand(
    tx: Transaction,
    caseId: string,
    operationId: string,
  ): Promise<string | undefined>;
}

// version records -------------------------------------------------------------------------------

export interface ModelVersion {
  readonly id: string;
  readonly providerKey: string;
  readonly modelKey: string;
  readonly versionLabel: string;
  readonly createdAt: Date;
}

export interface PromptVersion {
  readonly id: string;
  readonly promptKey: string;
  readonly versionNumber: number;
  readonly contentChecksum: string;
  readonly createdAt: Date;
}

export interface RuleVersion {
  readonly id: string;
  readonly ruleKey: string;
  readonly versionNumber: number;
  readonly contentChecksum: string;
  readonly createdAt: Date;
}

/** Register returns the stored record: an identical registration is idempotent. There is no update. */
export interface VersionRecordRepository {
  registerModelVersion(
    tx: Transaction,
    input: Pick<ModelVersion, 'providerKey' | 'modelKey' | 'versionLabel'>,
  ): Promise<ModelVersion>;
  registerPromptVersion(
    tx: Transaction,
    input: Pick<PromptVersion, 'promptKey' | 'versionNumber' | 'contentChecksum'>,
  ): Promise<PromptVersion>;
  registerRuleVersion(
    tx: Transaction,
    input: Pick<RuleVersion, 'ruleKey' | 'versionNumber' | 'contentChecksum'>,
  ): Promise<RuleVersion>;
  getModelVersion(tx: Transaction, id: string): Promise<ModelVersion | undefined>;
  getPromptVersion(tx: Transaction, id: string): Promise<PromptVersion | undefined>;
  getRuleVersion(tx: Transaction, id: string): Promise<RuleVersion | undefined>;
}

// the analysis aggregate ------------------------------------------------------------------------

export interface InputReference {
  /** A closed label of the kind of input (for example `media_asset`, `intake_answer`). */
  readonly kind: string;
  readonly id: string;
}

export interface AIHypothesis {
  readonly id: string;
  readonly rank: number;
  readonly hypothesisCode: string;
  readonly sourceType: 'AI_INFERRED';
  readonly confidence: number | null;
  readonly recordedAt: Date;
}

/** CONFIDENTIAL. */
export interface SafetyFinding {
  readonly id: string;
  readonly findingCode: string;
  readonly sourceType: FindingSource;
  readonly ruleVersionId: string | null;
  readonly confidence: number | null;
  readonly recordedAt: Date;
}

/** Invariant 2: provider, the three versions, the inputs and the property-context version are all required. */
export interface AIAnalysis {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly providerKey: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  readonly inputReferences: readonly InputReference[];
  readonly propertyContextVersion: number;
  readonly outcome: AnalysisOutcome;
  readonly sourceType: 'AI_INFERRED';
  readonly confidence: number | null;
  readonly recordedAt: Date;
}

export interface AIAnalysisAggregate {
  readonly analysis: AIAnalysis;
  readonly hypotheses: readonly AIHypothesis[];
  readonly safetyFindings: readonly SafetyFinding[];
}

export interface NewAIAnalysis {
  readonly id?: string;
  readonly diagnosticCaseId: string;
  readonly providerKey: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  readonly inputReferences: readonly InputReference[];
  readonly propertyContextVersion: number;
  readonly outcome: AnalysisOutcome;
  readonly confidence?: number | null;
  readonly recordedAt: Date;
  readonly hypotheses?: readonly {
    readonly rank: number;
    readonly hypothesisCode: string;
    readonly confidence?: number | null;
  }[];
  readonly safetyFindings?: readonly {
    readonly findingCode: string;
    readonly sourceType: FindingSource;
    readonly ruleVersionId?: string | null;
    readonly confidence?: number | null;
  }[];
}

/** Append-only: no update method exists (invariant 1 keeps the analysis apart from any review). */
export interface AnalysisRepository {
  recordAnalysis(tx: Transaction, input: NewAIAnalysis): Promise<AIAnalysisAggregate>;
  loadAnalysis(tx: Transaction, id: string): Promise<AIAnalysisAggregate | undefined>;
  /** The case's analyses, oldest first. */
  listAnalyses(tx: Transaction, diagnosticCaseId: string): Promise<readonly AIAnalysisAggregate[]>;
}

// human review ----------------------------------------------------------------------------------

export interface HumanReview {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly aiAnalysisId: string | null;
  readonly status: ReviewStatus;
  readonly reviewerUserId: string | null;
  readonly outcome: AnalysisOutcome | null;
  /** CONFIDENTIAL. */
  readonly reviewerNotes: string | null;
  /** The approved safety guidance the case was closed with (FIX-DIAG-005); a reference, never text. */
  readonly safetyGuidance: SafetyGuidanceRef | null;
  readonly sourceType: 'HUMAN_REVIEWED';
  readonly requestedAt: Date;
  readonly completedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewHumanReview {
  readonly id?: string;
  readonly diagnosticCaseId: string;
  readonly aiAnalysisId?: string | null;
  readonly requestedAt: Date;
}

export interface HumanReviewState {
  readonly id: string;
  readonly version: number;
  readonly status: ReviewStatus;
  readonly reviewerUserId: string | null;
  readonly outcome: AnalysisOutcome | null;
  readonly reviewerNotes: string | null;
  readonly completedAt: Date | null;
  /** Set only by the safety close; absent means unchanged-null. */
  readonly safetyGuidance?: SafetyGuidanceRef | null;
}

export interface HumanReviewRepository {
  /** Creates a `REQUESTED` review at version 1; at most one review per case is open. */
  createReview(tx: Transaction, input: NewHumanReview): Promise<HumanReview>;
  loadReview(tx: Transaction, id: string): Promise<HumanReview | undefined>;
  /**
   * Compare-and-set on the version; throws `VERSION_CONFLICT` and writes nothing when stale. A
   * `COMPLETED` review is final: saving over one throws `DIAGNOSIS_REVIEW_COMPLETED` (FIX-DIAG-003 D-10).
   */
  saveReview(tx: Transaction, next: HumanReviewState): Promise<HumanReview>;
  findOpenReview(tx: Transaction, diagnosticCaseId: string): Promise<HumanReview | undefined>;
  /** Every review of the case, oldest request first (FIX-DIAG-003 reads them for its guards). */
  listReviewsForCase(tx: Transaction, diagnosticCaseId: string): Promise<readonly HumanReview[]>;
  /**
   * Reviews in `status`, oldest request first, at most `limit`. With `safetyFirst` the cases whose
   * safety answers need a person come before the others, also before the limit (G-HO-004-1).
   */
  listReviewsByStatus(
    tx: Transaction,
    status: ReviewStatus,
    limit: number,
    safetyFirst?: SafetyAnswerRule,
  ): Promise<readonly HumanReview[]>;
}

// results ---------------------------------------------------------------------------------------

export interface Recommendation {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly aiAnalysisId: string | null;
  readonly humanReviewId: string | null;
  readonly recommendationCode: string;
  readonly sourceType: RecommendationSource;
  readonly confidence: number | null;
  readonly recordedAt: Date;
  /**
   * The bookable trade the named reviewer gave the result (FIX-DIAG-010, A-52): an opaque code of
   * Marketplace Supply's trades, or `null` when the result names none (no booking). Only a
   * `HUMAN_REVIEWED` row may carry one; it never changes once recorded.
   */
  readonly tradeCode: string | null;
}

export interface NewRecommendation {
  readonly id?: string;
  readonly diagnosticCaseId: string;
  /** Exactly one of the two, matching `sourceType` (`AI_INFERRED` or `HUMAN_REVIEWED`). */
  readonly aiAnalysisId?: string | null;
  readonly humanReviewId?: string | null;
  readonly recommendationCode: string;
  readonly sourceType: RecommendationSource;
  readonly confidence?: number | null;
  readonly recordedAt: Date;
  /** FIX-DIAG-010: a reviewer's trade, `HUMAN_REVIEWED` only; absent or `null` names none. */
  readonly tradeCode?: string | null;
}

/** Non-final by construction (invariant 5). */
export interface PreliminaryScope {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly scopeVersion: number;
  readonly recommendationId: string | null;
  readonly content: JsonValue;
  readonly finality: 'NON_FINAL';
  readonly createdAt: Date;
}

export interface NewPreliminaryScope {
  readonly id?: string;
  readonly diagnosticCaseId: string;
  readonly scopeVersion: number;
  readonly recommendationId?: string | null;
  readonly content: Readonly<Record<string, JsonValue>>;
}

export interface Estimate {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly createdAt: Date;
}

export interface EstimateVersion {
  readonly id: string;
  readonly estimateId: string;
  readonly diagnosticCaseId: string;
  readonly versionNumber: number;
  readonly preliminaryScopeId: string | null;
  readonly content: JsonValue;
  readonly finality: 'NON_FINAL';
  readonly createdAt: Date;
}

export interface NewEstimateVersion {
  readonly id?: string;
  readonly estimateId: string;
  readonly versionNumber: number;
  readonly preliminaryScopeId?: string | null;
  readonly content: Readonly<Record<string, JsonValue>>;
}

/** Recommendations, scopes and estimates; scopes and estimate versions are append-only. */
export interface ResultRepository {
  addRecommendation(tx: Transaction, input: NewRecommendation): Promise<Recommendation>;
  listRecommendations(
    tx: Transaction,
    diagnosticCaseId: string,
  ): Promise<readonly Recommendation[]>;
  addPreliminaryScope(tx: Transaction, input: NewPreliminaryScope): Promise<PreliminaryScope>;
  listPreliminaryScopes(
    tx: Transaction,
    diagnosticCaseId: string,
  ): Promise<readonly PreliminaryScope[]>;
  createEstimate(
    tx: Transaction,
    input: { readonly id?: string; readonly diagnosticCaseId: string },
  ): Promise<Estimate>;
  findEstimate(tx: Transaction, diagnosticCaseId: string): Promise<Estimate | undefined>;
  appendEstimateVersion(tx: Transaction, input: NewEstimateVersion): Promise<EstimateVersion>;
  listEstimateVersions(tx: Transaction, estimateId: string): Promise<readonly EstimateVersion[]>;
}
