/**
 * The closed vocabularies of the `diagnosis` schema (FIX-DIAG-001 decisions D-1, D-9, D-11, D-13).
 * Each list is held equal to its named CHECK constraint of migration `0021` by the schema suite. A
 * value the specifications do not define is not here: the founder-owned vocabularies (trades,
 * hazards, recommendations, media limits) stay opaque codes, OD-W2-03, OD-W2-04 and OD-W2-02.
 */

/** Specification section 5. The moves between them are FIX-DIAG-003's; `SERVICE_REQUESTED` is Wave 4 (D-1). */
export const CASE_STATUSES = Object.freeze([
  'DRAFT',
  'SUBMITTED',
  'MEDIA_PROCESSING',
  'ANALYZING',
  'REVIEW_REQUIRED',
  'REVIEWING',
  'PRELIMINARY_RESULT_READY',
  'CUSTOMER_DECISION',
  'CLOSED',
  'CANCELLED',
] as const);
export type CaseStatus = (typeof CASE_STATUSES)[number];

/** Specification section 5, "Analysis outcome"; a review's outcome uses the same set (D-9). */
export const ANALYSIS_OUTCOMES = Object.freeze([
  'RESULT_READY',
  'MORE_EVIDENCE_REQUIRED',
  'HUMAN_REVIEW_REQUIRED',
  'SAFETY_ESCALATION',
  'UNSUPPORTED',
] as const);
export type AnalysisOutcome = (typeof ANALYSIS_OUTCOMES)[number];

/** Decision D-9 (proposed amendment A-2); transitions are FIX-DIAG-003's. */
export const REVIEW_STATUSES = Object.freeze(['REQUESTED', 'IN_PROGRESS', 'COMPLETED'] as const);
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** Data Architecture section 8 source types a Diagnosis record may carry (D-10). */
export const TRANSCRIPT_SOURCES = Object.freeze(['AI_INFERRED', 'HUMAN_REVIEWED'] as const);
export type TranscriptSource = (typeof TRANSCRIPT_SOURCES)[number];
export const FINDING_SOURCES = Object.freeze(['AI_INFERRED', 'SYSTEM_DERIVED'] as const);
export type FindingSource = (typeof FINDING_SOURCES)[number];
export const RECOMMENDATION_SOURCES = Object.freeze(['AI_INFERRED', 'HUMAN_REVIEWED'] as const);
export type RecommendationSource = (typeof RECOMMENDATION_SOURCES)[number];

/** Data Architecture section 16: the four private prefixes under `diagnostics/{case}/`. */
export const MEDIA_OBJECT_CLASSES = Object.freeze([
  'original',
  'frames',
  'audio',
  'processed',
] as const);
export type MediaObjectClass = (typeof MEDIA_OBJECT_CLASSES)[number];

/** Decision D-13. FIX-DIAG-004 binds `DIAGNOSTIC_RAW_MEDIA` to the FD-14 statement 5 class. */
export const MEDIA_RETENTION_POLICIES = Object.freeze([
  'DIAGNOSTIC_RAW_MEDIA',
  'DIAGNOSTIC_DERIVED',
] as const);
export type MediaRetentionPolicy = (typeof MEDIA_RETENTION_POLICIES)[number];

export const MEDIA_DELETION_STATUSES = Object.freeze([
  'ACTIVE',
  'DELETION_PENDING',
  'DELETED',
] as const);
export type MediaDeletionStatus = (typeof MEDIA_DELETION_STATUSES)[number];

export const MEDIA_PROCESSING_STATUSES = Object.freeze([
  'PENDING_UPLOAD',
  'UPLOADED',
  'PROCESSING',
  'PROCESSED',
  'REJECTED',
  'FAILED',
] as const);
export type MediaProcessingStatus = (typeof MEDIA_PROCESSING_STATUSES)[number];

/** Invariant 5: a preliminary scope and every estimate version are non-final. */
export const NON_FINAL = 'NON_FINAL' as const;

function member<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

export const isCaseStatus = (value: unknown): value is CaseStatus => member(CASE_STATUSES, value);
export const isAnalysisOutcome = (value: unknown): value is AnalysisOutcome =>
  member(ANALYSIS_OUTCOMES, value);
export const isReviewStatus = (value: unknown): value is ReviewStatus =>
  member(REVIEW_STATUSES, value);
export const isTranscriptSource = (value: unknown): value is TranscriptSource =>
  member(TRANSCRIPT_SOURCES, value);
export const isFindingSource = (value: unknown): value is FindingSource =>
  member(FINDING_SOURCES, value);
export const isRecommendationSource = (value: unknown): value is RecommendationSource =>
  member(RECOMMENDATION_SOURCES, value);
export const isMediaObjectClass = (value: unknown): value is MediaObjectClass =>
  member(MEDIA_OBJECT_CLASSES, value);
export const isMediaRetentionPolicy = (value: unknown): value is MediaRetentionPolicy =>
  member(MEDIA_RETENTION_POLICIES, value);
export const isMediaDeletionStatus = (value: unknown): value is MediaDeletionStatus =>
  member(MEDIA_DELETION_STATUSES, value);
export const isMediaProcessingStatus = (value: unknown): value is MediaProcessingStatus =>
  member(MEDIA_PROCESSING_STATUSES, value);

/**
 * The media jobs of specification section 16 that act on one uploaded asset (FIX-DIAG-006 plan
 * D-2), in the order the pipeline runs them.
 */
export const MEDIA_JOB_STEPS = Object.freeze([
  'ValidateMedia',
  'ExtractFrames',
  'ExtractAudio',
  'TranscribeMedia',
] as const);
export type MediaJobStep = (typeof MEDIA_JOB_STEPS)[number];

/**
 * Why a media asset is `REJECTED` by validation (plan D-5): a closed list, never free text. The
 * first three are known from the stored row; the last three need the object itself.
 */
export const MEDIA_REJECTION_CODES = Object.freeze([
  'MEDIA_TYPE_NOT_ALLOWED',
  'MEDIA_TOO_LARGE',
  'MEDIA_CORRUPT',
  'MEDIA_UNSUPPORTED',
  'MEDIA_TOO_LONG',
] as const);
export type MediaRejectionCode = (typeof MEDIA_REJECTION_CODES)[number];

/** Why a media asset is `FAILED`: the step whose retries ran out (plan D-5). */
export const MEDIA_FAILURE_CODES: Readonly<Record<MediaJobStep, string>> = Object.freeze({
  ValidateMedia: 'MEDIA_VALIDATION_FAILED',
  ExtractFrames: 'FRAME_EXTRACTION_FAILED',
  ExtractAudio: 'AUDIO_EXTRACTION_FAILED',
  TranscribeMedia: 'TRANSCRIPTION_FAILED',
});

export const isMediaJobStep = (value: unknown): value is MediaJobStep =>
  member(MEDIA_JOB_STEPS, value);
export const isMediaRejectionCode = (value: unknown): value is MediaRejectionCode =>
  member(MEDIA_REJECTION_CODES, value);

/** A reference to approved safety guidance: opaque id and version. The wording is counsel's. */
export interface SafetyGuidanceRef {
  readonly id: string;
  readonly version: number;
}

const GUIDANCE_ID = /^[A-Z][A-Z0-9_]{0,63}$/;

export const isSafetyGuidanceRef = (value: unknown): value is SafetyGuidanceRef =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { id?: unknown }).id === 'string' &&
  GUIDANCE_ID.test((value as { id: string }).id) &&
  Number.isSafeInteger((value as { version?: unknown }).version) &&
  (value as { version: number }).version >= 0;
