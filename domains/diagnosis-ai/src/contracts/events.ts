/**
 * @fixora/domain-diagnosis-ai - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The fourteen canonical events Diagnosis & AI publishes (FIX-DIAG-004 Part A, decisions D-1 to D-7):
 * their identities, producer and aggregate type, and the TypeScript shapes of their registered
 * payloads, which live in `@fixora/event-types` and are re-exported here so both paths agree. The
 * machine-readable contracts are `contracts/events/diagnosis-ai/*.v1.schema.json`, registered in
 * `contracts/events/registry.json`; `@fixora/platform-events` validates a value against them, and
 * these types never make a value trustworthy by themselves.
 *
 * Thirteen are appended by the commands of FIX-DIAG-002. `MEDIA_PROCESSING_COMPLETED` is registered
 * with its builder, and its append call site is the media job of FIX-DIAG-006 (plan D-2).
 * Diagnosis consumes no event in Part A (plan D-3). Types and constants only.
 */

export type {
  AiAnalysisCompletedPayloadV1,
  AiAnalysisStartedPayloadV1,
  DiagnosisCaseStatusV1,
  DiagnosisFailureReasonV1,
  DiagnosisFallbackReasonV1,
  DiagnosisOutcomeV1,
  DiagnosticCaseCreatedPayloadV1,
  DiagnosticCaseSafetyClosedPayloadV1,
  DiagnosticCaseSubmittedPayloadV1,
  DiagnosticResultReadyPayloadV1,
  EstimateCreatedPayloadV1,
  HumanReviewCompletedPayloadV1,
  HumanReviewRequestedPayloadV1,
  MediaProcessingCompletedPayloadV1,
  MediaUploadAuthorizedPayloadV1,
  MediaUploadedPayloadV1,
  MoreEvidenceRequestedPayloadV1,
  PreliminaryScopeCreatedPayloadV1,
  SafetyEscalatedPayloadV1,
} from '@fixora/event-types';

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface DiagnosisEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string): DiagnosisEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.diagnosis_ai.${constant.toLowerCase()}`,
    version: 1,
  });

export const DIAGNOSTIC_CASE_CREATED = identity('DIAGNOSTIC_CASE_CREATED');
export const DIAGNOSTIC_CASE_SUBMITTED = identity('DIAGNOSTIC_CASE_SUBMITTED');
export const MEDIA_UPLOAD_AUTHORIZED = identity('MEDIA_UPLOAD_AUTHORIZED');
export const MEDIA_UPLOADED = identity('MEDIA_UPLOADED');
export const MEDIA_PROCESSING_COMPLETED = identity('MEDIA_PROCESSING_COMPLETED');
export const AI_ANALYSIS_STARTED = identity('AI_ANALYSIS_STARTED');
export const AI_ANALYSIS_COMPLETED = identity('AI_ANALYSIS_COMPLETED');
export const MORE_EVIDENCE_REQUESTED = identity('MORE_EVIDENCE_REQUESTED');
export const SAFETY_ESCALATED = identity('SAFETY_ESCALATED');
export const HUMAN_REVIEW_REQUESTED = identity('HUMAN_REVIEW_REQUESTED');
export const HUMAN_REVIEW_COMPLETED = identity('HUMAN_REVIEW_COMPLETED');
export const DIAGNOSTIC_RESULT_READY = identity('DIAGNOSTIC_RESULT_READY');
export const PRELIMINARY_SCOPE_CREATED = identity('PRELIMINARY_SCOPE_CREATED');
export const ESTIMATE_CREATED = identity('ESTIMATE_CREATED');
/** FIX-DIAG-005 (amendment A-12): the named reviewer's safety close. */
export const DIAGNOSTIC_CASE_SAFETY_CLOSED = identity('DIAGNOSTIC_CASE_SAFETY_CLOSED');
/** FIX-DIAG-008 (ADR-0017, amendment A-30): the deletion intent, and its completion. */
export const DIAGNOSIS_MEDIA_DELETION_REQUESTED = identity('DIAGNOSIS_MEDIA_DELETION_REQUESTED');
export const DIAGNOSIS_MEDIA_DELETED = identity('DIAGNOSIS_MEDIA_DELETED');

/** The events of specification section 9 in its order, the one of amendment A-12 and the two of A-30 (FIX-DIAG-008) last. */
export const DIAGNOSIS_EVENTS: readonly DiagnosisEventIdentity[] = Object.freeze([
  DIAGNOSTIC_CASE_CREATED,
  DIAGNOSTIC_CASE_SUBMITTED,
  MEDIA_UPLOAD_AUTHORIZED,
  MEDIA_UPLOADED,
  MEDIA_PROCESSING_COMPLETED,
  AI_ANALYSIS_STARTED,
  AI_ANALYSIS_COMPLETED,
  MORE_EVIDENCE_REQUESTED,
  SAFETY_ESCALATED,
  HUMAN_REVIEW_REQUESTED,
  HUMAN_REVIEW_COMPLETED,
  DIAGNOSTIC_RESULT_READY,
  PRELIMINARY_SCOPE_CREATED,
  ESTIMATE_CREATED,
  DIAGNOSTIC_CASE_SAFETY_CLOSED,
  DIAGNOSIS_MEDIA_DELETION_REQUESTED,
  DIAGNOSIS_MEDIA_DELETED,
]);

/** The `producer` and registry owner of every Diagnosis event. */
export const DIAGNOSIS_PRODUCER = 'diagnosis-ai';

/** The `aggregate_type` of every Diagnosis event: the case aggregate root. */
export const DIAGNOSTIC_CASE_AGGREGATE = 'DiagnosticCase';
