/**
 * @fixora/domain-diagnosis-ai/application - the composition-root entry (`./application`).
 *
 * FIX-DIAG-002 decision D-1, in the FIX-HOME-002 and FIX-RISK-005 pattern: the commands run in the
 * caller's request transaction (FIX-API-003 D2), so they cannot sit behind the cross-domain facade
 * of `public.ts`, which never accepts a `Transaction` (ADR-0011 T2). Imported only by the bootstraps
 * and route modules of `apps/*` (`ARCH_DOMAIN_APPLICATION_IMPORT`); a route module reaches one
 * domain's application entry at most (`ARCH_ROUTE_SINGLE_APPLICATION`). Commands take
 * `(tx, input)`; queries take their arguments and read on their own transaction. Authorisation
 * happens before, at the route's `access` declaration (ADR-0011 S5); the worker-driven commands
 * name the registered `diagnosis.ai-worker` system actor. Nothing here exports a repository.
 *
 * Events (FIX-DIAG-004 Part A): the commands append their canonical events through the required
 * outbox in the same transaction (plan D-1, D-8). The orchestrator should read the latest safety
 * check and skip the provider call when it is not `allow` (FIX-DIAG-002 D-7).
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { EventConsumer } from '@fixora/platform-idempotency';
import type { Outbox } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import {
  type CreateCaseInput,
  type CloseInput,
  type CheckSafetyInput,
  type RecordIntakeInput,
  type SubmitInput,
  closeDiagnosticCase,
  createDiagnosticCase,
  checkCaseSafety,
  recordIntakeAnswer,
  submitDiagnosticCase,
} from '../application/commands/case-commands.js';
import type { Command } from '../application/commands/command-types.js';
import { answeringRepository } from '../application/commands/safety-answers.js';
import {
  type AbandonMediaUploadInput,
  type ConfirmMediaUploadInput,
  type RequestMediaUploadInput,
  abandonMediaUpload,
  confirmMediaUpload,
  requestMediaUpload,
} from '../application/commands/media-commands.js';
import {
  type ReviewCommandInput,
  completeHumanReview,
  requestMoreEvidence,
  startHumanReview,
} from '../application/commands/review-commands.js';
import {
  type CompleteMediaProcessingInput,
  type MediaAdmissionResponse,
  type MediaCommandBase,
  type MediaDerivativesResponse,
  type MediaProcessingPlan,
  type MediaProcessingPlanInput,
  type RecordMediaDerivativesInput,
  type RecordTranscriptInput,
  type TranscriptRecordedResponse,
  beginMediaProcessing,
  completeMediaProcessing,
  getMediaProcessingPlan,
  recordMediaDerivatives,
  recordTranscript,
} from '../application/commands/media-processing-commands.js';
import {
  type CloseWithGuidanceCommandInput,
  type RouteHeldInput,
  closeWithSafetyGuidance,
  routeHeldCaseToReview,
} from '../application/commands/safety-commands.js';
import {
  type ConcludeHeldCommandInput,
  concludeHeldCaseWithResult,
} from '../application/commands/reviewer-result-commands.js';
import { createMediaUploadedConsumer } from '../application/commands/media-consumer.js';
import {
  type DecideAiRolloutInput,
  type ProposeAiRolloutInput,
  type RegisterVersionInput,
  type RegisteredVersionResponse,
  approveAiRollout,
  declineAiRollout,
  proposeAiRollout,
  registerModelVersion,
  registerPromptVersion,
  registerRuleVersion,
} from '../application/commands/ai-rollout-commands.js';
import type {
  AiRolloutResponse,
  ModelVersionResponse,
  PromptVersionResponse,
  RuleVersionResponse,
} from '../application/queries/ai-rollout-dto.js';
import {
  type ActiveAiRollout,
  type ActiveAiRolloutInput,
  type AiRolloutListResponse,
  type AiVersionListResponse,
  type ListAiRolloutsInput,
  getActiveAiRollout,
  listAiRollouts,
  listAiVersions,
} from '../application/queries/ai-rollout-queries.js';
import {
  AI_ROLLOUT_ENVIRONMENTS,
  type AiRolloutEnvironment,
} from '../domain/value-objects/ai-rollout.js';
import type { AiRolloutStaffGrants } from '../domain/aggregates/ai-rollout.js';
import { aiRolloutRepository } from '../infrastructure/repositories/ai-rollout-repository.js';
import {
  type RecordAiProviderCallInput,
  recordAiProviderCall,
} from '../application/commands/ai-cost-commands.js';
import {
  type AiCostInput,
  type AiCostResponse,
  getAiCost,
} from '../application/queries/ai-cost-queries.js';
import { aiProviderCallRepository } from '../infrastructure/repositories/ai-provider-call-repository.js';
import {
  type EquipmentLabelReadResponse,
  type ExtractEquipmentIdentityInput,
  type LabelReadingComposition,
  type ReadEquipmentLabelInput,
  assertLabelMayBeRead,
  readEquipmentLabel,
} from '../application/queries/read-equipment-label.js';
import { createTransitionService } from '../application/commands/transition-service.js';
import {
  type EstimateInput,
  type PlainTransitionInput,
  type PublishInput,
  type RecordAnalysisInput,
  createEstimateVersion,
  escalateSafety,
  publishPreliminaryResult,
  recordAIAnalysis,
  requestHumanReview,
  startAnalysis,
  startMediaProcessing,
} from '../application/commands/worker-commands.js';
import type {
  AnalysisRecordedResponse,
  CaseTransitionResponse,
  DiagnosticCaseResponse,
  EstimateVersionResponse,
  HumanReviewResponse,
  MediaAssetResponse,
  SubmittedResponse,
  CheckedSafetyResponse,
  UploadRequestResponse,
} from '../application/queries/dto.js';
import {
  type OrchestrationPlan,
  type OrchestrationPlanInput,
  getOrchestrationPlan,
  listHeldCases,
} from '../application/queries/orchestration-queries.js';
import {
  getAITrace,
  getAnalysisStatus,
  getCaptureRequirements,
  getDiagnosticCase,
  getDiagnosticEvidence,
  getIntakeQuestions,
  getPreliminaryResult,
  getSafetyAnswers,
  getTechnicianBriefMedia,
  getTechnicianDiagnosticBrief,
  CASE_STATE_AGE,
  listDiagnosticCases,
  listHumanReviewQueue,
  resolveCaseProperty,
  resolveReviewCase,
} from '../application/queries/diagnosis-queries.js';
import {
  DIAGNOSIS_COMMANDS_COUNTER,
  DIAGNOSIS_CONSENT_REFUSALS_COUNTER,
  DIAGNOSIS_MEDIA_VERIFICATIONS_COUNTER,
  DIAGNOSIS_PERMISSIONS,
  DIAGNOSIS_POLICY_OUTCOMES_COUNTER,
  type DiagnosisRuntime,
  type SystemActorsOverride,
  DOMAIN,
} from '../application/commands/runtime.js';
import { type MediaConsentPort, isMediaConsentPort } from '../application/ports/media-consent.js';
import {
  type PropertyAccessPort,
  isPropertyAccessPort,
} from '../application/ports/property-access.js';
import { type TradeCatalogPort, isTradeCatalogPort } from '../application/ports/trade-catalog.js';
import type { RetentionHoldPort } from '../application/ports/retention-hold.js';
import { type SafetyPolicyPort, isSafetyPolicyPort } from '../application/ports/safety-policy.js';
import {
  type DiagnosisGovernance,
  assertMediaLimits,
  assertReleaseMediaLimits,
  assertReleaseSettings,
  captureWordingOf,
  intakeQuestionsOf,
  governanceWithEvidenceReturns,
  governanceWithMediaLimits,
  mediaLimitsFromValues,
  isApprovedRecommendationCode,
  placeholderGovernance,
  resultWordingOf,
  statusWordingOf,
} from '../domain/state-machines/settings.js';
import {
  assertReleaseResultWording,
  assertResultWording,
} from '../domain/value-objects/result-wording.js';
import {
  assertReleaseStatusWording,
  assertStatusWording,
} from '../domain/value-objects/status-wording.js';
import {
  assertCaptureWording,
  assertReleaseCaptureWording,
} from '../domain/value-objects/capture-requirements.js';
import {
  assertIntakeQuestionSet,
  assertReleaseIntakeQuestions,
} from '../domain/value-objects/intake-questions.js';
import { diagnosticCaseRepository } from '../infrastructure/repositories/case-repository.js';
import { analysisRepository } from '../infrastructure/repositories/analysis-repository.js';
import { applicationRepository } from '../infrastructure/repositories/application-repository.js';
import { resultRepository } from '../infrastructure/repositories/result-repository.js';
import { humanReviewRepository } from '../infrastructure/repositories/review-repository.js';
import {
  versionRecordRepository,
  versionRegistrations,
} from '../infrastructure/repositories/version-repository.js';

export {
  DIAGNOSIS_AI_ROLLOUT_ERRORS,
  DIAGNOSIS_APPLICATION_ERRORS,
  DIAGNOSIS_ERRORS,
  DIAGNOSIS_LABEL_ERRORS,
  DIAGNOSIS_SAFETY_ERRORS,
  DIAGNOSIS_TRANSITION_ERRORS,
} from '../domain/errors/diagnosis-errors.js';
export {
  AI_ROLLOUT_DECIDE,
  AI_ROLLOUT_PROPOSE,
  AI_ROLLOUT_READ,
  AI_VERSION_REGISTER,
  DIAGNOSIS_PERMISSIONS,
  DIAGNOSTIC_CREATE,
  DIAGNOSTIC_EVIDENCE_READ,
  DIAGNOSTIC_MEDIA_UPLOAD,
  DIAGNOSTIC_READ,
  DIAGNOSTIC_REVIEW_COMPLETE,
  DIAGNOSTIC_REVIEW_READ,
  DIAGNOSTIC_SUBMIT,
  type DiagnosisPermission,
  type SystemActor,
  type SystemActorsOverride,
  type UserActor,
} from '../application/commands/runtime.js';
export type { CommandResult, PropertyContext } from '../application/commands/command-types.js';
export type * from '../application/queries/dto.js';
export {
  type MediaConsentPort,
  type MediaConsentView,
  type StaticMediaConsent,
  createStaticMediaConsent,
} from '../application/ports/media-consent.js';
// FIX-ENG-004 D-7: the case owner Engagement's DiagnosticCaseOwner port reads on the decision pool
export {
  type DiagnosisCaseOwnerReader,
  createDiagnosisCaseOwnerReader,
} from '../application/queries/case-owner.js';
// FIX-DIAG-010 review items 2, 3: the booking read the API composes on the decision pool
export {
  type BookingFacts,
  type DiagnosisBookingReader,
  createDiagnosisBookingReader,
} from '../application/queries/booking-facts.js';
export {
  type PropertyAccessPort,
  type StaticPropertyAccess,
  createStaticPropertyAccess,
} from '../application/ports/property-access.js';
export {
  type TradeCatalogPort,
  type StaticTradeCatalog,
  createStaticTradeCatalog,
} from '../application/ports/trade-catalog.js';
export {
  type SafetyPolicyDecision,
  type SafetyPolicyPort,
  type SafetyPolicyRequest,
  type StaticSafetyPolicy,
  createStaticSafetyPolicy,
} from '../application/ports/safety-policy.js';
export type { RetentionHoldPort } from '../application/ports/retention-hold.js';
export {
  REVIEWED_VERSIONS,
  type ReviewedVersions,
  registerReviewedVersions,
} from '../application/commands/versions.js';
export type {
  CaptureConsentType,
  CaptureGuidancePrompt,
  CaptureWording,
} from '../domain/value-objects/capture-requirements.js';
export {
  type RecommendationText,
  type ResultReleaseStatus,
  type ResultWording,
} from '../domain/value-objects/result-wording.js';
export {
  STATUS_STEPS,
  type StatusStep,
  type StatusStepWording,
  type StatusWording,
} from '../domain/value-objects/status-wording.js';
export type {
  IntakeAnswerType,
  IntakeOutcome,
  IntakeOutcomeNotice,
  IntakeQuestion,
  IntakeQuestionSet,
  IntakeSection,
} from '../domain/value-objects/intake-questions.js';
export {
  governanceWithEvidenceReturns,
  governanceWithMediaLimits,
  isApprovedRecommendationCode,
  mediaLimitsFromValues,
};
export type {
  MediaLimits,
  MediaLimitValues,
  DiagnosisGovernance,
  DiagnosisSettings,
  SafetyGuidanceRef,
} from '../domain/state-machines/settings.js';
export {
  contextSchema as safetyCheckContextSchema,
  safetyCheckPolicy,
} from '../policies/safety-check.js';
export { SAFETY_CHECK_POLICY_NAME } from '../policies/safety-check.js';
export { MEDIA_PURPOSES } from '../application/commands/media-commands.js';
export {
  type CompleteMediaProcessingInput,
  type DerivedOutput,
  type MediaAdmission,
  type MediaAdmissionResponse,
  type MediaCommandBase,
  type MediaCompletion,
  type MediaDerivativesResponse,
  type MediaProcessingPlan,
  type MediaProcessingPlanInput,
  type RecordMediaDerivativesInput,
  type RecordTranscriptInput,
  type TranscriptRecordedResponse,
} from '../application/commands/media-processing-commands.js';
export { MEDIA_UPLOADED_CONSUMER } from '../application/commands/runtime.js';
export { DIAGNOSIS_MEDIA_JOB_ERRORS } from '../domain/errors/diagnosis-errors.js';
export {
  type DerivedStep,
  derivedAssetId,
  mediaJobOperationId,
  transcriptId,
} from '../domain/value-objects/derived-media.js';
export { mediaObjectKey } from '../domain/value-objects/media-key.js';
export {
  MEDIA_FAILURE_CODES,
  MEDIA_JOB_STEPS,
  MEDIA_REJECTION_CODES,
  type MediaJobStep,
  type MediaRejectionCode,
} from '../domain/value-objects/vocabulary.js';
export { AI_WORKER_KEY } from '../application/commands/runtime.js';
// G-OPS-004-7: the AI worker's deliveries, named for the worker that finishes them and the sweep
export {
  AI_WORKER_DELIVERIES,
  type AiWorkerDelivery,
  CASE_DELIVERY,
  MEDIA_DELIVERY,
  MEDIA_ROUTER_JOB_TYPE,
  ORCHESTRATOR_JOB_TYPE,
  ORCHESTRATOR_ROUTER_JOB_TYPE,
  mediaJobType,
} from '../application/commands/ai-deliveries.js';

// FIX-DIAG-008 (ADR-0017): the Diagnosis side of the two-phase deletion protocol. Composable units,
// not switched on by any deployable: see the README ("Deletion and retention").
export {
  type DeletionDeps,
  type HardDeleteOptions,
  type HardDeleteRuntime,
  type HardDeleteSummary,
  applyClearance,
  applyVeto,
  recordAccountDeletionIntents,
  recordMediaConsentWithdrawal,
  recordRetentionIntents,
  reopenIntent,
  runHardDeletePass,
} from '../application/commands/deletion-operations.js';
export { createDeletionConsumers } from '../application/commands/deletion-consumers.js';
export { createDiagnosisRawMediaRetention } from '../application/commands/deletion-retention.js';
export {
  DIAGNOSIS_MEDIA_DELETED,
  DIAGNOSIS_MEDIA_DELETION_REQUESTED,
} from '../application/commands/deletion-events.js';
export {
  ANONYMISED_USER_ID,
  DIAGNOSIS_RAW_MEDIA_CLASS_ID,
  HARD_DELETE_ACTOR_KEY,
  USER_DELETION_DUE_CONSUMER,
} from '../domain/value-objects/deletion.js';
export type {
  OrchestrationPlan,
  OrchestrationPlanInput,
} from '../application/queries/orchestration-queries.js';
export { stepOperationId } from '../domain/value-objects/operation-ids.js';
export type { AnalysisFailureReason } from '../domain/state-machines/analysis-input.js';
export type { SafetyHold } from '../domain/state-machines/safety-operations.js';
// FIX-DIAG-011: the AI version registration and rollout record
export {
  AI_ROLLOUT_ENVIRONMENTS,
  type AiRolloutEnvironment,
} from '../domain/value-objects/ai-rollout.js';
export type { AiRolloutStaffGrants };
// FIX-DIAG-012: the AI provider cost record and its staff read
// FIX-DIAG-013: reading an equipment label (amendment A-55)
export {
  LABEL_PURPOSES,
  type LabelCallUsage,
  type LabelDayAllowance,
  type LabelPurpose,
  type LabelReaderPort,
} from '../application/ports/label-reader.js';
export {
  DIAGNOSIS_LABEL_READS_COUNTER,
  DIAGNOSIS_LABEL_READ_DURATION,
  LABEL_READ_AUDIT_ACTION,
} from '../application/queries/read-equipment-label.js';
export type { EquipmentLabelReadResponse, LabelReadingComposition, ReadEquipmentLabelInput };
import { isWholeAmount } from '../domain/value-objects/ai-cost.js';

export { AI_MONTHLY_COST_CEILING_MICRO_USD } from '../domain/value-objects/ai-cost.js';
export type { AiCostInput, AiCostResponse, RecordAiProviderCallInput };
export type {
  ActiveAiRollout,
  ActiveAiRolloutInput,
  AiRolloutListResponse,
  AiRolloutResponse,
  AiVersionListResponse,
  DecideAiRolloutInput,
  ListAiRolloutsInput,
  ModelVersionResponse,
  PromptVersionResponse,
  ProposeAiRolloutInput,
  RegisterVersionInput,
  RegisteredVersionResponse,
  RuleVersionResponse,
};
export type {
  CheckSafetyInput,
  CloseInput,
  CreateCaseInput,
  RecordIntakeInput,
  SubmitInput,
  AbandonMediaUploadInput,
  ConfirmMediaUploadInput,
  RequestMediaUploadInput,
  ReviewCommandInput,
  EstimateInput,
  PlainTransitionInput,
  PublishInput,
  RecordAnalysisInput,
  RouteHeldInput,
  CloseWithGuidanceCommandInput,
  ConcludeHeldCommandInput,
};

export interface DiagnosisApplicationOptions {
  /** The handle the queries read on, each in its own transaction. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /**
   * The transactional outbox the commands append their canonical events through
   * (`createOutbox({ contracts: loadEventContracts(...) })`). Required: an optional outbox would let
   * a composition drop events silently (FIX-DIAG-004 D-8).
   */
  readonly outbox: Outbox;
  /** Governed settings and media limits; the placeholders when omitted (not for release). */
  readonly governance?: DiagnosisGovernance;
  /**
   * True in a production composition: the placeholders are then refused at construction
   * (FIX-DIAG-003 D-24, OD-W2-02). The `apps/api` composition sets it from `APP_ENV`.
   */
  readonly release?: boolean;
  readonly consent?: MediaConsentPort;
  readonly safety?: SafetyPolicyPort;
  readonly retentionHold?: RetentionHoldPort;
  /**
   * FIX-DIAG-010: Supply's trades, read when a reviewer names a bookable trade (A-52). Absent, a
   * reviewer's trade is refused `DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE` (fail closed); a result without
   * a trade does not read it.
   */
  readonly tradeCatalog?: TradeCatalogPort;
  /**
   * The homes a reviewer may access, read by every command that starts or decides a review. Absent, each
   * of them is refused `AUTH_AUTHORIZER_UNAVAILABLE` (fail closed).
   */
  readonly propertyAccess?: PropertyAccessPort;
  readonly objectStore?: ObjectStore;
  /**
   * Whether a technician may be shown the homeowner's captured media (FIX-TECH-006, OD-W4-15).
   * Absent means no: the brief's media is `NOT_RELEASED` and no link is ever minted. Flipping it is a
   * decision's consequence, not a redesign.
   */
  readonly technicianMediaReleased?: boolean;
  /**
   * FIX-DIAG-011 (plan D-6): the environment this process serves (`APP_ENV`). The AI rollout
   * commands and reads act on this environment's record only; absent, they refuse to run.
   */
  readonly environment?: AiRolloutEnvironment;
  /**
   * FIX-DIAG-011 review M-1: the approver's and the proposer's staff grants, re-read and share-locked
   * at approval; the API binds it over Customer & Identity's `staffGrants`. Absent, an approval
   * refuses to run.
   */
  readonly rolloutStaffGrants?: AiRolloutStaffGrants;
  /**
   * FIX-DIAG-013 (A-55): the label reader and its limits. Absent (label reading is off), reading a
   * label answers `DIAGNOSIS_LABEL_READING_NOT_AVAILABLE` and the forms are typed.
   */
  readonly labelReading?: LabelReadingComposition;
  /** Test-only: an audit writer wrapping `recordAuditEvent`. */
  readonly audit?: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  /** Test-only. */
  readonly clock?: () => Date;
  /** Test-only: a registry and key replacing `diagnosis.ai-worker`. */
  readonly systemActors?: SystemActorsOverride;
}

export interface DiagnosisCommands {
  readonly createDiagnosticCase: Command<CreateCaseInput, DiagnosticCaseResponse>;
  readonly recordIntakeAnswer: Command<RecordIntakeInput, DiagnosticCaseResponse>;
  readonly submitDiagnosticCase: Command<SubmitInput, SubmittedResponse>;
  /** A-18: the pre-capture safety check on a draft case; changes and stores nothing. */
  readonly checkCaseSafety: Command<CheckSafetyInput, CheckedSafetyResponse>;
  readonly requestMediaUpload: Command<RequestMediaUploadInput, UploadRequestResponse>;
  readonly confirmMediaUpload: Command<ConfirmMediaUploadInput, MediaAssetResponse>;
  readonly abandonMediaUpload: Command<AbandonMediaUploadInput, MediaAssetResponse>;
  readonly startMediaProcessing: Command<PlainTransitionInput, CaseTransitionResponse>;
  readonly startAnalysis: Command<PlainTransitionInput, CaseTransitionResponse>;
  readonly recordAIAnalysis: Command<RecordAnalysisInput, AnalysisRecordedResponse>;
  /** FIX-DIAG-012: the AI worker's record of one billed provider answer (no case is touched). */
  readonly recordAiProviderCall: (
    tx: Transaction,
    input: RecordAiProviderCallInput,
  ) => Promise<{ readonly recorded: boolean }>;
  readonly requestMoreEvidence: Command<ReviewCommandInput, HumanReviewResponse>;
  readonly escalateSafety: Command<RecordAnalysisInput, AnalysisRecordedResponse>;
  readonly requestHumanReview: Command<RecordAnalysisInput, AnalysisRecordedResponse>;
  readonly startHumanReview: Command<ReviewCommandInput, HumanReviewResponse>;
  readonly completeHumanReview: Command<ReviewCommandInput, HumanReviewResponse>;
  readonly publishPreliminaryResult: Command<PublishInput, CaseTransitionResponse>;
  readonly createEstimateVersion: Command<EstimateInput, EstimateVersionResponse>;
  readonly closeDiagnosticCase: Command<CloseInput, CaseTransitionResponse>;
  /** FIX-DIAG-005: a held case reaches a reviewer (A-13); the named reviewer's safety close (A-12). */
  readonly routeHeldCaseToReview: Command<RouteHeldInput, CaseTransitionResponse>;
  readonly closeWithSafetyGuidance: Command<CloseWithGuidanceCommandInput, CaseTransitionResponse>;
  /** FIX-DIAG-007: the named reviewer's own preliminary result for a case held for a person (A-20). */
  readonly concludeHeldCaseWithResult: Command<ConcludeHeldCommandInput, CaseTransitionResponse>;
  /** FIX-DIAG-006: the media processing commands (the consumer's, then the AI worker's). */
  readonly beginMediaProcessing: Command<MediaCommandBase, MediaAdmissionResponse>;
  readonly recordMediaDerivatives: Command<RecordMediaDerivativesInput, MediaDerivativesResponse>;
  readonly recordTranscript: Command<RecordTranscriptInput, TranscriptRecordedResponse>;
  readonly completeMediaProcessing: Command<CompleteMediaProcessingInput, MediaAdmissionResponse>;
  /** FIX-DIAG-011: version registration and the AI rollout record (platform_admin; OD-W9-17). */
  readonly registerModelVersion: Command<
    RegisterVersionInput,
    RegisteredVersionResponse<ModelVersionResponse>
  >;
  readonly registerPromptVersion: Command<
    RegisterVersionInput,
    RegisteredVersionResponse<PromptVersionResponse>
  >;
  readonly registerRuleVersion: Command<
    RegisterVersionInput,
    RegisteredVersionResponse<RuleVersionResponse>
  >;
  readonly proposeAiRollout: Command<ProposeAiRolloutInput, AiRolloutResponse>;
  readonly approveAiRollout: Command<DecideAiRolloutInput, AiRolloutResponse>;
  readonly declineAiRollout: Command<DecideAiRolloutInput, AiRolloutResponse>;
}

export interface DiagnosisApplication {
  readonly commands: DiagnosisCommands;
  readonly queries: {
    readonly getMediaProcessingPlan: (
      input: MediaProcessingPlanInput,
    ) => Promise<MediaProcessingPlan>;
    /** FIX-DIAG-007: the orchestrator's snapshot (A-19; the AI worker only) and the reviewer's list (A-22). */
    readonly getOrchestrationPlan: (input: OrchestrationPlanInput) => Promise<OrchestrationPlan>;
    readonly listHeldCases: (limit?: number) => ReturnType<typeof listHeldCases>;
    readonly resolveCaseProperty: (caseId: string) => Promise<string | undefined>;
    readonly resolveReviewCase: (reviewId: string) => Promise<string | undefined>;
    readonly getDiagnosticCase: (caseId: string) => ReturnType<typeof getDiagnosticCase>;
    readonly getIntakeQuestions: (caseId: string) => ReturnType<typeof getIntakeQuestions>;
    readonly getCaptureRequirements: (caseId: string) => ReturnType<typeof getCaptureRequirements>;
    readonly getAnalysisStatus: (caseId: string) => ReturnType<typeof getAnalysisStatus>;
    /** FIX-HO-006 (A-33): the open cases of a property, so a household can resume one. */
    readonly listDiagnosticCases: (propertyId: string) => ReturnType<typeof listDiagnosticCases>;
    readonly getPreliminaryResult: (caseId: string) => ReturnType<typeof getPreliminaryResult>;
    readonly getDiagnosticEvidence: (
      input: Parameters<typeof getDiagnosticEvidence>[2],
    ) => ReturnType<typeof getDiagnosticEvidence>;
    /** G-HO-004-1: the safety questions of a case under review and what was answered; audited. */
    readonly getSafetyAnswers: (
      input: Parameters<typeof getSafetyAnswers>[1],
    ) => ReturnType<typeof getSafetyAnswers>;
    readonly getAITrace: (caseId: string) => ReturnType<typeof getAITrace>;
    readonly listHumanReviewQueue: (limit?: number) => ReturnType<typeof listHumanReviewQueue>;
    readonly getTechnicianDiagnosticBrief: (
      caseId: string,
    ) => ReturnType<typeof getTechnicianDiagnosticBrief>;
    /** FIX-TECH-006: the brief's media; `NOT_RELEASED` with no link until OD-W4-15 is decided. */
    readonly getTechnicianBriefMedia: (
      input: Parameters<typeof getTechnicianBriefMedia>[2],
    ) => ReturnType<typeof getTechnicianBriefMedia>;
    /** FIX-DIAG-011: the staff reads of the rollout record and versions (this environment). */
    readonly listAiRollouts: (input?: ListAiRolloutsInput) => Promise<AiRolloutListResponse>;
    readonly listAiVersions: () => Promise<AiVersionListResponse>;
    /** FIX-DIAG-012: a calendar month's recorded AI provider cost beside the monthly ceiling. */
    readonly getAiCost: (input?: AiCostInput) => Promise<AiCostResponse>;
    /** FIX-DIAG-011: what the AI worker runs as (the AI worker only); `null` when none is active. */
    readonly getActiveAiRollout: (input: ActiveAiRolloutInput) => Promise<ActiveAiRollout | null>;
    /** FIX-DIAG-013: refuses a label read that may not happen, before the photo is received. */
    readonly assertLabelMayBeRead: (input: ReadEquipmentLabelInput) => Promise<void>;
    /** FIX-DIAG-013: `ExtractEquipmentIdentity`; a proposal, and one audit row that a read happened. */
    readonly extractEquipmentIdentity: (
      input: ExtractEquipmentIdentityInput,
    ) => Promise<EquipmentLabelReadResponse>;
  };
  /**
   * FIX-DIAG-013: set where a reader is composed: the largest photo, which bounds the request body,
   * the reader's time limit, which has to end inside the request deadline, and how many reads may hold a
   * photo at once.
   * The routes count such reads against a rate limit; `undefined` means no photo is ever received.
   */
  readonly labelReading:
    Pick<LabelReadingComposition, 'maxPhotoBytes' | 'timeoutMs' | 'maxReadsAtOnce'> | undefined;
  /** The event consumers of this domain, for the composition's consumer runner (FIX-DIAG-006). */
  readonly consumers: readonly EventConsumer[];
  readonly permissions: typeof DIAGNOSIS_PERMISSIONS;
  /** Registered at start-up by the composition; whether a retention-hold port was composed. */
  readonly retentionHold: RetentionHoldPort | undefined;
}

export function createDiagnosisApplication(
  options: DiagnosisApplicationOptions,
): DiagnosisApplication {
  const owner = 'createDiagnosisApplication';
  if (!isRecord(options)) throw new TypeError(`${owner}: options must be an object`);
  const { database, logger, telemetry } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: database must be a Database`);
  }
  if (!isRecord(options.outbox) || typeof options.outbox.append !== 'function') {
    throw new TypeError(`${owner}: outbox must be an Outbox`);
  }
  if (options.consent !== undefined && !isMediaConsentPort(options.consent)) {
    throw new TypeError(`${owner}: consent must be a MediaConsentPort`);
  }
  if (options.safety !== undefined && !isSafetyPolicyPort(options.safety)) {
    throw new TypeError(`${owner}: safety must be a SafetyPolicyPort`);
  }
  if (options.tradeCatalog !== undefined && !isTradeCatalogPort(options.tradeCatalog)) {
    throw new TypeError(`${owner}: tradeCatalog must be a TradeCatalogPort`);
  }
  if (options.propertyAccess !== undefined && !isPropertyAccessPort(options.propertyAccess)) {
    throw new TypeError(`${owner}: propertyAccess must be a PropertyAccessPort`);
  }
  if (
    options.environment !== undefined &&
    !(AI_ROLLOUT_ENVIRONMENTS as readonly string[]).includes(options.environment)
  ) {
    throw new TypeError(`${owner}: environment must be development, staging or production`);
  }
  if (
    options.rolloutStaffGrants !== undefined &&
    (!isRecord(options.rolloutStaffGrants) ||
      typeof options.rolloutStaffGrants.lockApproverGrant !== 'function' ||
      typeof options.rolloutStaffGrants.proposerStillEligible !== 'function')
  ) {
    throw new TypeError(`${owner}: rolloutStaffGrants must be an AiRolloutStaffGrants port`);
  }
  const labelReading = options.labelReading;
  if (labelReading !== undefined) {
    if (
      !isRecord(labelReading) ||
      !isRecord(labelReading.reader) ||
      typeof labelReading.reader.readLabel !== 'function' ||
      !isRecord(labelReading.dayAllowance) ||
      typeof labelReading.dayAllowance.take !== 'function' ||
      !isRecord(labelReading.runsAs) ||
      [
        labelReading.maxPhotoBytes,
        labelReading.maxPhotoPixels,
        labelReading.maxPhotoSidePixels,
        labelReading.timeoutMs,
        labelReading.maxReadsAtOnce,
        labelReading.callCostCeilingMicroUsd,
        labelReading.monthlySpendLimitMicroUsd,
        labelReading.dailySpendLimitMicroUsd,
        labelReading.dailyReadLimit,
      ].some((limit) => !isWholeAmount(limit) || limit === 0) ||
      options.environment === undefined
    ) {
      throw new TypeError(
        `${owner}: labelReading must hold a LabelReaderPort, what it runs as and every limit, in a named environment`,
      );
    }
    // OD-W12-04: a technician's photo is synthetic test data only, until counsel answers
    if (
      labelReading.syntheticWorkOrderReads === true &&
      (options.environment !== 'development' || options.release === true)
    ) {
      throw new TypeError(`${owner}: work order labels are read as synthetic test data only`);
    }
  }
  const governance = options.governance ?? placeholderGovernance();
  assertMediaLimits(governance.mediaLimits, owner);
  const intakeQuestions = intakeQuestionsOf(governance);
  assertIntakeQuestionSet(intakeQuestions, owner);
  const captureWording = captureWordingOf(governance);
  assertCaptureWording(captureWording, owner);
  const statusWording = statusWordingOf(governance);
  assertStatusWording(statusWording, owner);
  const resultWording = resultWordingOf(governance);
  assertResultWording(resultWording, owner);
  // FIX-DIAG-003 D-24 and FIX-DIAG-002 D-11, D-12: the placeholders are not for release
  if (options.release === true) {
    assertReleaseSettings(governance.settings);
    assertReleaseMediaLimits(governance.mediaLimits);
    assertReleaseIntakeQuestions(governance.intakeQuestions);
    assertReleaseCaptureWording(governance.captureWording);
    assertReleaseStatusWording(governance.statusWording);
    assertReleaseResultWording(governance.resultWording);
  }
  // every reader of a safety check goes through this one, so no answer is overlooked by any of them
  const safetyQuestions = Object.freeze({
    questions: intakeQuestions.questions,
    confirmationKeys: Object.freeze([captureWording.people_in_frame.confirmation_key]),
  });
  const app = answeringRepository(applicationRepository, safetyQuestions);
  const transitions = createTransitionService({
    cases: diagnosticCaseRepository,
    analyses: analysisRepository,
    reviews: humanReviewRepository,
    settings: governance.settings,
    safetyChecks: app,
    telemetry,
  });
  const runtime: DiagnosisRuntime = Object.freeze({
    transitions,
    cases: diagnosticCaseRepository,
    analyses: analysisRepository,
    reviews: humanReviewRepository,
    results: resultRepository,
    versions: versionRecordRepository,
    registrations: versionRegistrations,
    rollouts: aiRolloutRepository,
    providerCalls: aiProviderCallRepository,
    environment: options.environment,
    rolloutStaffGrants: options.rolloutStaffGrants,
    app,
    intakeQuestions,
    safetyQuestions,
    consent: options.consent,
    safety: options.safety,
    tradeCatalog: options.tradeCatalog,
    propertyAccess: options.propertyAccess,
    store: options.objectStore,
    mediaLimits: governance.mediaLimits,
    release: options.release === true,
    approvedRecommendationCodes: governance.settings.approvedRecommendationCodes ?? [],
    systemActors: options.systemActors,
    logger: logger.child({ domain: DOMAIN }),
    counters: Object.freeze({
      commands: telemetry.counter(DIAGNOSIS_COMMANDS_COUNTER),
      consent: telemetry.counter(DIAGNOSIS_CONSENT_REFUSALS_COUNTER),
      policy: telemetry.counter(DIAGNOSIS_POLICY_OUTCOMES_COUNTER),
      media: telemetry.counter(DIAGNOSIS_MEDIA_VERIFICATIONS_COUNTER),
    }),
    audit: options.audit ?? recordAuditEvent,
    outbox: options.outbox,
    clock: options.clock ?? (() => new Date()),
    newId: () => crypto.randomUUID(),
  });
  const deps = Object.freeze({
    runtime,
    database,
    intakeQuestions,
    captureWording,
    statusWording,
    resultWording,
    settings: governance.settings,
    technicianMediaReleased: options.technicianMediaReleased === true,
    stateAge: telemetry.histogram(CASE_STATE_AGE),
  });
  const labelDeps = Object.freeze({ runtime, database, telemetry, composition: labelReading });
  type Tx = Transaction;
  const bind =
    <I, R>(fn: (r: DiagnosisRuntime, tx: Tx, input: I) => Promise<R>) =>
    (tx: Tx, input: I) =>
      fn(runtime, tx, input);
  const commands: DiagnosisCommands = {
    createDiagnosticCase: bind(createDiagnosticCase),
    recordIntakeAnswer: bind(recordIntakeAnswer),
    submitDiagnosticCase: bind(submitDiagnosticCase),
    checkCaseSafety: bind(checkCaseSafety),
    requestMediaUpload: bind(requestMediaUpload),
    confirmMediaUpload: bind(confirmMediaUpload),
    abandonMediaUpload: bind(abandonMediaUpload),
    startMediaProcessing: bind(startMediaProcessing),
    startAnalysis: bind(startAnalysis),
    recordAIAnalysis: bind(recordAIAnalysis),
    recordAiProviderCall: bind(recordAiProviderCall),
    requestMoreEvidence: bind(requestMoreEvidence),
    escalateSafety: bind(escalateSafety),
    requestHumanReview: bind(requestHumanReview),
    startHumanReview: bind(startHumanReview),
    completeHumanReview: bind(completeHumanReview),
    publishPreliminaryResult: bind(publishPreliminaryResult),
    createEstimateVersion: bind(createEstimateVersion),
    closeDiagnosticCase: bind(closeDiagnosticCase),
    routeHeldCaseToReview: bind(routeHeldCaseToReview),
    closeWithSafetyGuidance: bind(closeWithSafetyGuidance),
    concludeHeldCaseWithResult: bind(concludeHeldCaseWithResult),
    beginMediaProcessing: bind(beginMediaProcessing),
    recordMediaDerivatives: bind(recordMediaDerivatives),
    recordTranscript: bind(recordTranscript),
    completeMediaProcessing: bind(completeMediaProcessing),
    registerModelVersion: bind(registerModelVersion),
    registerPromptVersion: bind(registerPromptVersion),
    registerRuleVersion: bind(registerRuleVersion),
    proposeAiRollout: bind(proposeAiRollout),
    approveAiRollout: bind(approveAiRollout),
    declineAiRollout: bind(declineAiRollout),
  };
  return Object.freeze({
    commands: Object.freeze(commands),
    queries: Object.freeze({
      getMediaProcessingPlan: (input: MediaProcessingPlanInput) =>
        getMediaProcessingPlan(runtime, database, input),
      getOrchestrationPlan: (input: OrchestrationPlanInput) =>
        getOrchestrationPlan(runtime, database, input),
      listHeldCases: (limit?: number) => listHeldCases(runtime, database, limit),
      resolveCaseProperty: (caseId: string) => resolveCaseProperty(deps, caseId),
      resolveReviewCase: (reviewId: string) => resolveReviewCase(deps, reviewId),
      getDiagnosticCase: (caseId: string) => getDiagnosticCase(deps, caseId),
      getIntakeQuestions: (caseId: string) => getIntakeQuestions(deps, caseId),
      getCaptureRequirements: (caseId: string) => getCaptureRequirements(deps, caseId),
      getAnalysisStatus: (caseId: string) => getAnalysisStatus(deps, caseId),
      listDiagnosticCases: (propertyId: string) => listDiagnosticCases(deps, propertyId),
      getPreliminaryResult: (caseId: string) => getPreliminaryResult(deps, caseId),
      getDiagnosticEvidence: (input: Parameters<typeof getDiagnosticEvidence>[2]) =>
        getDiagnosticEvidence(deps, options.objectStore, input),
      getSafetyAnswers: (input: Parameters<typeof getSafetyAnswers>[1]) =>
        getSafetyAnswers(deps, input),
      getAITrace: (caseId: string) => getAITrace(deps, caseId),
      listHumanReviewQueue: (limit?: number) => listHumanReviewQueue(deps, limit),
      getTechnicianDiagnosticBrief: (caseId: string) => getTechnicianDiagnosticBrief(deps, caseId),
      getTechnicianBriefMedia: (input: Parameters<typeof getTechnicianBriefMedia>[2]) =>
        getTechnicianBriefMedia(deps, options.objectStore, input),
      listAiRollouts: (input?: ListAiRolloutsInput) => listAiRollouts(runtime, database, input),
      listAiVersions: () => listAiVersions(runtime, database),
      getAiCost: (input?: AiCostInput) => getAiCost(runtime, database, input),
      getActiveAiRollout: (input: ActiveAiRolloutInput) =>
        getActiveAiRollout(runtime, database, input),
      assertLabelMayBeRead: (input: ReadEquipmentLabelInput) =>
        assertLabelMayBeRead(labelDeps, input),
      extractEquipmentIdentity: (input: Parameters<typeof readEquipmentLabel>[1]) =>
        readEquipmentLabel(labelDeps, input),
    }),
    labelReading:
      labelReading === undefined
        ? undefined
        : Object.freeze({
            maxPhotoBytes: labelReading.maxPhotoBytes,
            timeoutMs: labelReading.timeoutMs,
            maxReadsAtOnce: labelReading.maxReadsAtOnce,
          }),
    consumers: Object.freeze([createMediaUploadedConsumer(runtime)]),
    permissions: DIAGNOSIS_PERMISSIONS,
    retentionHold: options.retentionHold,
  });
}

// FIX-ID-006 Part C: the privacy-export section consumer (not composed by any production deployable yet).
export {
  PRIVACY_EXPORT_CONSUMER,
  PRIVACY_EXPORT_SECTION_FILE,
  type PrivacyExportSectionDeps,
  createPrivacyExportConsumer,
} from '../application/commands/privacy-export-section.js';
