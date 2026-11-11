/**
 * The vocabulary of the deletion protocol of FIX-DIAG-008 (ADR-0017): closed sets and names, no
 * founder or legal value. The retention window of raw media is the registry's (FD-14 statement 5) and
 * the veto window is Trust & Risk's policy data (`trust-risk.deletion-veto-window`); neither is a
 * constant of this domain.
 */
export const DELETION_SCOPES = Object.freeze(['MEDIA_ASSET', 'PERSONAL_DATA'] as const);
export type DeletionScope = (typeof DELETION_SCOPES)[number];

export const DELETION_REASONS = Object.freeze(['RETENTION_EXPIRY', 'ACCOUNT_DELETION'] as const);
export type DeletionReason = (typeof DELETION_REASONS)[number];

export const DELETION_STATES = Object.freeze([
  'REQUESTED',
  'CLEARED',
  'VETOED',
  'DELETED',
] as const);
export type DeletionState = (typeof DELETION_STATES)[number];

/** The retention registry class whose operation records the intents of expired raw media. */
export const DIAGNOSIS_RAW_MEDIA_CLASS_ID = 'diagnosis-raw-media';

/** Consumers (ADR-0012: a consumer's key is its name, when it needs an actor). */
export const USER_DELETION_DUE_CONSUMER = 'diagnosis.user-deletion-due';
export const CONSENT_WITHDRAWN_CONSUMER = 'diagnosis.consent-withdrawn';
export const DELETION_CLEARED_CONSUMER = 'diagnosis.deletion-cleared';
export const DELETION_VETOED_CONSUMER = 'diagnosis.deletion-vetoed';
export const DELETION_REOPENED_CONSUMER = 'diagnosis.deletion-reopened';
/** The system actor of the hard-delete pass (a job). */
export const HARD_DELETE_ACTOR_KEY = 'diagnosis.hard-delete';

/**
 * The user link of a case that outlives its person (FD-14 statement 2: the home record stays, the
 * person link goes). The all-zero version-4-shaped uuid is a marker, never a real user id.
 */
export const ANONYMISED_USER_ID = '00000000-0000-4000-8000-000000000000';

/** Consent types whose withdrawal blocks new use of stored media (OD-DIAG-004-01 default). */
export const MEDIA_CONSENT_TYPES = Object.freeze([
  'media_capture',
  'audio_narration',
  'ai_training_evaluation',
] as const);
export type MediaConsentType = (typeof MEDIA_CONSENT_TYPES)[number];
