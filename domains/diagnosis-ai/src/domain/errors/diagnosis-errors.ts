import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-DIAG-001';

/**
 * The stable errors of the Diagnosis & AI repositories (FIX-DIAG-001 decision D-18). Messages are
 * fixed text and no error carries `details` that could hold an id, media, a transcript or an
 * answer. A stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409,
 * `details.current_version`), not a domain code. FIX-DIAG-002 lists these in the API contract.
 */

export const DIAGNOSIS_CASE_NOT_FOUND = defineError({
  code: 'DIAGNOSIS_CASE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The diagnostic case was not found.',
  owner: OWNER,
});

export const DIAGNOSIS_REVIEW_NOT_FOUND = defineError({
  code: 'DIAGNOSIS_REVIEW_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The human review was not found.',
  owner: OWNER,
});

export const DIAGNOSIS_ESTIMATE_NOT_FOUND = defineError({
  code: 'DIAGNOSIS_ESTIMATE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The estimate was not found.',
  owner: OWNER,
});

/**
 * A model, prompt or rule version already exists under the same identity with different content.
 * Version records are immutable (Data Architecture section 7), so the second is refused.
 */
export const DIAGNOSIS_VERSION_RECORD_CONFLICT = defineError({
  code: 'DIAGNOSIS_VERSION_RECORD_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A version record with this identity already exists with different content.',
  owner: OWNER,
});

/**
 * A transcript with this id already exists with different content. A transcript is stored once; a
 * correction is a new revision with a new id.
 */
export const DIAGNOSIS_TRANSCRIPT_CONFLICT = defineError({
  code: 'DIAGNOSIS_TRANSCRIPT_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A transcript with this identity already exists with different content.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a second revision number of one
 * transcript, a second version number of a scope or estimate, a second estimate for a case, or a
 * second open review for a case. The caller re-reads and decides; nothing was written.
 */
export const DIAGNOSIS_WRITE_CONFLICT = defineError({
  code: 'DIAGNOSIS_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The diagnosis record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a diagnosis write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const DIAGNOSIS_WRITE_REJECTED = defineError({
  code: 'DIAGNOSIS_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A diagnosis record could not be written.',
  owner: OWNER,
});

const TRANSITION_OWNER = 'FIX-DIAG-003';
const SAFETY_OWNER = 'FIX-DIAG-005';

/**
 * The stable refusals of the FIX-DIAG-003 operations (decision D-15). Messages are fixed text; the
 * only `details` are closed vocabulary values (a state, an operation name), never an id, media, a
 * transcript or a note. Each refusal writes nothing.
 */

/** A (state, operation) pair that is not in the transition table, or a terminal state left. */
export const DIAGNOSIS_INVALID_STATE_TRANSITION = defineError({
  code: 'DIAGNOSIS_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation is not allowed in the current state.',
  owner: TRANSITION_OWNER,
  description: 'details.from and details.operation name the state and the operation.',
});

/** The analysis or the review handed to an operation is not a record of this case, or is malformed. */
export const DIAGNOSIS_RECORD_MISMATCH = defineError({
  code: 'DIAGNOSIS_RECORD_MISMATCH',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The record does not belong to this diagnostic case.',
  owner: TRANSITION_OWNER,
});

/** Invariant 3: a recorded safety escalation is not cleared by a result (OD-W2-04 decides who may). */
export const DIAGNOSIS_SAFETY_ESCALATION_ACTIVE = defineError({
  code: 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'A safety escalation is recorded on this case and a result cannot clear it.',
  owner: TRANSITION_OWNER,
});

/** A review outcome the Wave 2 state machine has no destination for (decision D-5, OD-W2-04). */
export const DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE = defineError({
  code: 'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The review outcome cannot be applied to the case in this release.',
  owner: TRANSITION_OWNER,
});

/** A completed review is final: it is not started, changed or completed again (decision D-10). */
export const DIAGNOSIS_REVIEW_COMPLETED = defineError({
  code: 'DIAGNOSIS_REVIEW_COMPLETED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The human review is completed and cannot change.',
  owner: TRANSITION_OWNER,
});

/** Invariant 5: no estimate version is final in this domain. */
export const DIAGNOSIS_ESTIMATE_FINALITY_REFUSED = defineError({
  code: 'DIAGNOSIS_ESTIMATE_FINALITY_REFUSED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'An estimate version is never final in the diagnosis domain.',
  owner: TRANSITION_OWNER,
});

/** The analysis handed to `applyAnalysisResult` is not the case's current run (review fix 1). */
export const DIAGNOSIS_ANALYSIS_STALE = defineError({
  code: 'DIAGNOSIS_ANALYSIS_STALE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The analysis is not the current analysis of this case.',
  owner: TRANSITION_OWNER,
});

/** An operation id was already used for a different operation on the case (review fix 2). */
export const DIAGNOSIS_IDEMPOTENCY_MISMATCH = defineError({
  code: 'DIAGNOSIS_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation id was used for a different operation.',
  owner: TRANSITION_OWNER,
});

/**
 * FIX-DIAG-005 (amendments A-12, A-13, A-15). A reviewer of a case the safety check refused cannot
 * clear the refusal (founder decision of 2026-11-05): the review of such a case completes only with
 * the safety close.
 */
export const DIAGNOSIS_CASE_HELD = defineError({
  code: 'DIAGNOSIS_CASE_HELD',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The safety check refused this case and a review cannot clear the refusal.',
  owner: SAFETY_OWNER,
});

/** Routing to review needs a refused safety check or a failed media asset (amendment A-13). */
export const DIAGNOSIS_CASE_NOT_HELD = defineError({
  code: 'DIAGNOSIS_CASE_NOT_HELD',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The case is not held for review.',
  owner: SAFETY_OWNER,
});

/** The safety close applies only to a case with a recorded escalation or a refused safety check. */
export const DIAGNOSIS_NOT_SAFETY_CASE = defineError({
  code: 'DIAGNOSIS_NOT_SAFETY_CASE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The case has no recorded safety escalation or refused safety check.',
  owner: SAFETY_OWNER,
});

/** The guidance reference is not in the governed list of approved safety guidance (D-8). */
export const DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED = defineError({
  code: 'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The safety guidance reference is not approved.',
  owner: SAFETY_OWNER,
});

/**
 * A reviewer-written result is for a case held for a person (no active safety policy, amendment
 * A-20). A case whose check allowed a result uses `CompleteHumanReview`.
 */
export const DIAGNOSIS_NOT_HELD_FOR_PERSON = defineError({
  code: 'DIAGNOSIS_NOT_HELD_FOR_PERSON',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The case is not held for a person to conclude with a result.',
  owner: SAFETY_OWNER,
});

/**
 * A reviewer-written result needs evidence to stand on (amendment A-27): at least one verified,
 * processed media asset and no upload in progress. `details.reason` is `NO_USABLE_MEDIA` or
 * `UPLOAD_IN_PROGRESS`. A floor, not the minimum-evidence rule (OD-DIAG-002-02).
 */
export const DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT = defineError({
  code: 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'There is not enough evidence to write a result yet.',
  owner: SAFETY_OWNER,
});

/**
 * A release composition accepts no scope content from a reviewer (amendment A-30): invited users get
 * counsel-approved templates only, picked by reference, and no template exists yet.
 */
export const DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED = defineError({
  code: 'DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Free text for the household is not approved yet.',
  owner: SAFETY_OWNER,
});

/**
 * A release composition accepts only a recommendation code on the governed list (amendment A-29);
 * an empty list approves nothing.
 */
export const DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED = defineError({
  code: 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'This recommendation code is not approved.',
  owner: SAFETY_OWNER,
});

/**
 * A recommendation may not be a do-it-yourself outcome (amendment A-14; FIX-DIAG-007 review B2).
 * It is refused whoever writes it, the reviewer or the worker.
 */
export const DIAGNOSIS_DIY_OUTCOME_REFUSED = defineError({
  code: 'DIAGNOSIS_DIY_OUTCOME_REFUSED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'A do-it-yourself outcome is not available.',
  owner: SAFETY_OWNER,
});

export const DIAGNOSIS_TRANSITION_ERRORS = Object.freeze([
  DIAGNOSIS_INVALID_STATE_TRANSITION,
  DIAGNOSIS_RECORD_MISMATCH,
  DIAGNOSIS_SAFETY_ESCALATION_ACTIVE,
  DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE,
  DIAGNOSIS_REVIEW_COMPLETED,
  DIAGNOSIS_ESTIMATE_FINALITY_REFUSED,
  DIAGNOSIS_ANALYSIS_STALE,
  DIAGNOSIS_IDEMPOTENCY_MISMATCH,
]);

/** The refusals of the safety operations (FIX-DIAG-005), listed by the routes that can answer them. */
export const DIAGNOSIS_SAFETY_ERRORS = Object.freeze([
  DIAGNOSIS_CASE_HELD,
  DIAGNOSIS_CASE_NOT_HELD,
  DIAGNOSIS_NOT_SAFETY_CASE,
  DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED,
  DIAGNOSIS_NOT_HELD_FOR_PERSON,
  DIAGNOSIS_DIY_OUTCOME_REFUSED,
  DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT,
  DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED,
  DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED,
]);

export const DIAGNOSIS_ERRORS = Object.freeze([
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_REVIEW_NOT_FOUND,
  DIAGNOSIS_ESTIMATE_NOT_FOUND,
  DIAGNOSIS_VERSION_RECORD_CONFLICT,
  DIAGNOSIS_TRANSCRIPT_CONFLICT,
  DIAGNOSIS_WRITE_CONFLICT,
  DIAGNOSIS_WRITE_REJECTED,
]);

const APPLICATION_OWNER = 'FIX-DIAG-002';

/**
 * The stable refusals of the command and query layer (FIX-DIAG-002 decision D-24). Messages are
 * fixed text; `details` hold closed vocabulary values or field names only, never an id, an answer,
 * a transcript, a note, an object key or a link. Each refusal writes nothing.
 */
const refusal = (
  code: string,
  category: 'VALIDATION' | 'POLICY' | 'CONFLICT' | 'NOT_FOUND' | 'MEDIA' | 'PROVIDER' | 'INTERNAL',
  status: 400 | 403 | 404 | 409 | 422 | 503,
  retryable: boolean,
  message: string,
) => defineError({ code, category, status, retryable, message, owner: APPLICATION_OWNER });

/** The request body is not the closed shape of the operation; `details.fields` names the fields. */
export const DIAGNOSIS_REQUEST_INVALID = refusal(
  'DIAGNOSIS_REQUEST_INVALID',
  'VALIDATION',
  400,
  false,
  'The diagnostic request is not valid.',
);

/** OD-W2-02 is open: no media limit is set, so no upload is accepted (fail closed, not for release). */
export const DIAGNOSIS_MEDIA_LIMITS_NOT_SET = refusal(
  'DIAGNOSIS_MEDIA_LIMITS_NOT_SET',
  'INTERNAL',
  503,
  false,
  'Media upload is not available yet.',
);

/** The media capture consent (and the audio narration consent for audio) is not granted (FD-14). */
export const DIAGNOSIS_MEDIA_CONSENT_REQUIRED = refusal(
  'DIAGNOSIS_MEDIA_CONSENT_REQUIRED',
  'POLICY',
  403,
  false,
  'The required consent has not been given.',
);

/** The consent could not be read: fail closed (ADR-0011 S6). */
export const DIAGNOSIS_CONSENT_UNAVAILABLE = refusal(
  'DIAGNOSIS_CONSENT_UNAVAILABLE',
  'INTERNAL',
  503,
  true,
  'Consent could not be checked. Try again.',
);

/**
 * A decision of Trust & Risk reached a deletion intent before the decision it follows (a re-open
 * before its veto, FIX-DIAG-008 M1): retryable, so the delivery backs off and lands after the earlier
 * decision applied. Never consumed silently: a skipped re-open would strand the intent.
 */
export const DIAGNOSIS_DELETION_OUT_OF_ORDER = refusal(
  'DIAGNOSIS_DELETION_OUT_OF_ORDER',
  'INTERNAL',
  503,
  true,
  'A deletion decision arrived before the decision it follows. Try again.',
);

/** The safety policy could not be evaluated: fail closed, nothing written (ADR-0011 S6). */
export const DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE = refusal(
  'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE',
  'INTERNAL',
  503,
  true,
  'The safety check could not be completed. Try again.',
);

/**
 * No object store is composed in this deployment: never verified, never signed. Not retryable: a
 * retry cannot help until a deployment wires the storage section. A provider that cannot answer is
 * the platform's own `PROVIDER_*` code, which is retryable.
 */
export const DIAGNOSIS_STORAGE_UNAVAILABLE = refusal(
  'DIAGNOSIS_STORAGE_UNAVAILABLE',
  'MEDIA',
  503,
  false,
  'Media storage is not configured.',
);

export const DIAGNOSIS_MEDIA_NOT_FOUND = refusal(
  'DIAGNOSIS_MEDIA_NOT_FOUND',
  'NOT_FOUND',
  404,
  false,
  'The media asset was not found.',
);

/** The object is not in storage yet (`missing`); the asset stays unverified. */
export const DIAGNOSIS_MEDIA_NOT_UPLOADED = refusal(
  'DIAGNOSIS_MEDIA_NOT_UPLOADED',
  'MEDIA',
  409,
  true,
  'The media has not been uploaded yet.',
);

/** The stored object differs from the request in size or type (`mismatch`); `details.fields` names them. */
export const DIAGNOSIS_MEDIA_MISMATCH = refusal(
  'DIAGNOSIS_MEDIA_MISMATCH',
  'MEDIA',
  422,
  false,
  'The uploaded media does not match the request.',
);

/** The type, size or count is outside the governed limits (OD-W2-02). */
export const DIAGNOSIS_MEDIA_LIMIT_EXCEEDED = refusal(
  'DIAGNOSIS_MEDIA_LIMIT_EXCEEDED',
  'MEDIA',
  422,
  false,
  'The media is outside the allowed limits.',
);

/** Capture and intake change only while the case is a draft. */
export const DIAGNOSIS_CASE_NOT_EDITABLE = refusal(
  'DIAGNOSIS_CASE_NOT_EDITABLE',
  'CONFLICT',
  409,
  false,
  'The diagnostic case can no longer be changed.',
);

/** OD-W2-06: no price, range or other figure is stored or shown in Wave 2. */
export const DIAGNOSIS_ESTIMATE_FIGURE_REFUSED = refusal(
  'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED',
  'VALIDATION',
  422,
  false,
  'Figures are not allowed in a preliminary result in this release.',
);

/** The preliminary result is not published yet. */
export const DIAGNOSIS_RESULT_NOT_READY = refusal(
  'DIAGNOSIS_RESULT_NOT_READY',
  'CONFLICT',
  409,
  false,
  'The preliminary result is not ready.',
);

/** A worker-driven command was called by an actor that is not the registered AI worker. */
export const DIAGNOSIS_ACTOR_NOT_PERMITTED = refusal(
  'DIAGNOSIS_ACTOR_NOT_PERMITTED',
  'POLICY',
  403,
  false,
  'This actor may not perform the operation.',
);

/** An issued link is not an upload (Constitution section 23): an unverified asset blocks the submit. */
export const DIAGNOSIS_MEDIA_UNVERIFIED = refusal(
  'DIAGNOSIS_MEDIA_UNVERIFIED',
  'CONFLICT',
  409,
  false,
  'A media upload has not been confirmed. Confirm or abandon it before submitting.',
);

/** A verified asset is evidence and cannot be abandoned. */
export const DIAGNOSIS_MEDIA_VERIFIED = refusal(
  'DIAGNOSIS_MEDIA_VERIFIED',
  'CONFLICT',
  409,
  false,
  'The media has been verified and cannot be abandoned.',
);

/** Invariant 3 in code: media is not analysed unless the stored safety check allows it. */
export const DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED = refusal(
  'DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED',
  'POLICY',
  422,
  false,
  'The safety check does not allow analysis of this case.',
);

/**
 * The server safety check answered `deny` before the camera opens (amendment A-18): no upload link
 * is issued. A `review` or "no active policy" does not raise this. Not retryable.
 */
export const DIAGNOSIS_SAFETY_CHECK_DENIED = refusal(
  'DIAGNOSIS_SAFETY_CHECK_DENIED',
  'POLICY',
  422,
  false,
  'The safety check does not allow this case to continue.',
);

export const DIAGNOSIS_PROPERTY_ARCHIVED = refusal(
  'DIAGNOSIS_PROPERTY_ARCHIVED',
  'CONFLICT',
  409,
  false,
  'The property is archived.',
);

/**
 * FIX-DIAG-010 (A-52): the trade a reviewer named is not one of Marketplace Supply's trades. Nothing
 * is written. Diagnosis keeps no trade list, so the message names no code.
 */
export const DIAGNOSIS_TRADE_UNKNOWN = refusal(
  'DIAGNOSIS_TRADE_UNKNOWN',
  'VALIDATION',
  422,
  false,
  'This trade is not known.',
);

/** FIX-DIAG-010 (A-52): Supply's trades could not be read: fail closed (ADR-0011 S6). */
export const DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE = refusal(
  'DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE',
  'INTERNAL',
  503,
  true,
  'The trade could not be checked. Try again.',
);

/** The evidence of a case is read only while it is waiting for or under human review. */
export const DIAGNOSIS_CASE_NOT_UNDER_REVIEW = refusal(
  'DIAGNOSIS_CASE_NOT_UNDER_REVIEW',
  'CONFLICT',
  409,
  false,
  'The case is not waiting for or under human review.',
);

export const DIAGNOSIS_APPLICATION_ERRORS = Object.freeze([
  DIAGNOSIS_REQUEST_INVALID,
  DIAGNOSIS_MEDIA_LIMITS_NOT_SET,
  DIAGNOSIS_MEDIA_CONSENT_REQUIRED,
  DIAGNOSIS_CONSENT_UNAVAILABLE,
  DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE,
  DIAGNOSIS_STORAGE_UNAVAILABLE,
  DIAGNOSIS_MEDIA_NOT_FOUND,
  DIAGNOSIS_MEDIA_NOT_UPLOADED,
  DIAGNOSIS_MEDIA_MISMATCH,
  DIAGNOSIS_MEDIA_LIMIT_EXCEEDED,
  DIAGNOSIS_CASE_NOT_EDITABLE,
  DIAGNOSIS_ESTIMATE_FIGURE_REFUSED,
  DIAGNOSIS_RESULT_NOT_READY,
  DIAGNOSIS_ACTOR_NOT_PERMITTED,
  DIAGNOSIS_MEDIA_UNVERIFIED,
  DIAGNOSIS_MEDIA_VERIFIED,
  DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED,
  DIAGNOSIS_SAFETY_CHECK_DENIED,
  DIAGNOSIS_PROPERTY_ARCHIVED,
  DIAGNOSIS_CASE_NOT_UNDER_REVIEW,
  DIAGNOSIS_TRADE_UNKNOWN,
  DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE,
]);

const MEDIA_JOB_OWNER = 'FIX-DIAG-006';

const mediaJobError = (
  code: string,
  category: 'CONFLICT' | 'NOT_FOUND' | 'MEDIA' | 'PROVIDER',
  status: 404 | 409 | 422 | 503,
  retryable: boolean,
  message: string,
) => defineError({ code, category, status, retryable, message, owner: MEDIA_JOB_OWNER });

/**
 * The refusals of the media processing commands (FIX-DIAG-006). Worker-facing only: no route
 * returns them, so they are not in the API contract. Fixed text, no value in a message.
 */
export const DIAGNOSIS_MEDIA_NOT_PROCESSING = mediaJobError(
  'DIAGNOSIS_MEDIA_NOT_PROCESSING',
  'CONFLICT',
  409,
  false,
  'The media asset is not being processed.',
);
export const DIAGNOSIS_MODEL_VERSION_NOT_FOUND = mediaJobError(
  'DIAGNOSIS_MODEL_VERSION_NOT_FOUND',
  'NOT_FOUND',
  404,
  false,
  'The model version was not found.',
);
export const DIAGNOSIS_MEDIA_OUTPUT_MISMATCH = mediaJobError(
  'DIAGNOSIS_MEDIA_OUTPUT_MISMATCH',
  'MEDIA',
  409,
  false,
  'A derived media object already exists with different content.',
);
export const DIAGNOSIS_MEDIA_JOB_ERRORS = Object.freeze([
  DIAGNOSIS_MEDIA_NOT_PROCESSING,
  DIAGNOSIS_MODEL_VERSION_NOT_FOUND,
  DIAGNOSIS_MEDIA_OUTPUT_MISMATCH,
]);

const ROLLOUT_OWNER = 'FIX-DIAG-011';

const rolloutRefusal = (
  code: string,
  category: 'VALIDATION' | 'POLICY' | 'CONFLICT' | 'NOT_FOUND',
  status: 404 | 409 | 422,
  message: string,
) => defineError({ code, category, status, retryable: false, message, owner: ROLLOUT_OWNER });

/**
 * The refusals of the AI version registration and rollout commands (FIX-DIAG-011 plan D-14;
 * founder round 27, OD-W9-17). Fixed text; `details` never carry an id, a reason or a reference.
 * Each refusal writes nothing.
 */
export const DIAGNOSIS_REASON_REQUIRED = rolloutRefusal(
  'DIAGNOSIS_REASON_REQUIRED',
  'VALIDATION',
  422,
  'A reason is required.',
);
/** A rollout names a model, prompt or rule version that is not registered. */
export const DIAGNOSIS_AI_VERSION_NOT_FOUND = rolloutRefusal(
  'DIAGNOSIS_AI_VERSION_NOT_FOUND',
  'NOT_FOUND',
  404,
  'The AI version was not found.',
);
export const DIAGNOSIS_AI_ROLLOUT_NOT_FOUND = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND',
  'NOT_FOUND',
  404,
  'The AI rollout was not found.',
);
/** One open proposal per environment: decide or decline it first. */
export const DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED',
  'CONFLICT',
  409,
  'An AI rollout is already proposed for this environment.',
);
/** The rollout is no longer a proposal (it was approved or declined). */
export const DIAGNOSIS_AI_ROLLOUT_DECIDED = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_DECIDED',
  'CONFLICT',
  409,
  'The AI rollout was already decided.',
);
/** OD-W9-17: a prompt or rule change is approved by a second staff member, never the proposer. */
export const DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED',
  'POLICY',
  409,
  'A different staff member must approve this AI rollout.',
);
/**
 * FIX-DIAG-011 review M-1 (FIX-ID-009 m-A): the approver no longer holds `ai-rollout.decide` through
 * an active platform staff grant on an ACTIVE account, re-read and share-locked at approval.
 */
export const DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE',
  'POLICY',
  409,
  'You can no longer approve AI rollouts.',
);
/**
 * FIX-DIAG-011 review M-1 (FIX-ID-009 m-2): the proposer no longer holds `ai-rollout.propose` on an
 * ACTIVE account; the proposal stays PROPOSED, for a decline.
 */
export const DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE',
  'POLICY',
  409,
  'The person who proposed this AI rollout can no longer propose one. Decline it.',
);
/** The active versions changed since the rollout was proposed (or since the caller read them). */
export const DIAGNOSIS_AI_ROLLOUT_STALE = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_STALE',
  'CONFLICT',
  409,
  'The active AI versions changed. Read them again.',
);
/** ADR-0016: a provider change is a founder decision with its own ADR, never a rollout. */
export const DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT = rolloutRefusal(
  'DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT',
  'POLICY',
  422,
  'A change of AI provider is not a rollout.',
);
/**
 * OD-W9-17 with OD-DIAG-011-01: every model version switch needs the owner's recorded approval and
 * no mechanism records it yet, so staff cannot activate one (fail closed).
 */
export const DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED = rolloutRefusal(
  'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED',
  'POLICY',
  409,
  "A model version switch needs the owner's approval, which cannot be recorded here yet.",
);
/** The proposal names exactly the active versions: nothing would change. */
export const DIAGNOSIS_AI_ROLLOUT_NO_CHANGE = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLOUT_NO_CHANGE',
  'VALIDATION',
  422,
  'The AI rollout changes nothing.',
);
/** A rollback restores a rollout of this environment that was once active and is now superseded. */
export const DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID = rolloutRefusal(
  'DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID',
  'VALIDATION',
  422,
  'The AI rollout to roll back to cannot be restored.',
);

export const DIAGNOSIS_AI_ROLLOUT_ERRORS = Object.freeze([
  DIAGNOSIS_REASON_REQUIRED,
  DIAGNOSIS_AI_VERSION_NOT_FOUND,
  DIAGNOSIS_AI_ROLLOUT_NOT_FOUND,
  DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED,
  DIAGNOSIS_AI_ROLLOUT_DECIDED,
  DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED,
  DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE,
  DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE,
  DIAGNOSIS_AI_ROLLOUT_STALE,
  DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT,
  DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED,
  DIAGNOSIS_AI_ROLLOUT_NO_CHANGE,
  DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID,
]);

const labelError = (
  code: string,
  category: 'VALIDATION' | 'POLICY' | 'PROVIDER' | 'INTERNAL',
  status: 403 | 422 | 429 | 502 | 503,
  retryable: boolean,
  message: string,
) => defineError({ code, category, status, retryable, message, owner: 'FIX-DIAG-013' });

/** No reader is composed in this environment, or no rollout is active: the form is typed. */
export const DIAGNOSIS_LABEL_READING_NOT_AVAILABLE = labelError(
  'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE',
  'INTERNAL',
  503,
  false,
  'Reading a label from a photo is not available yet. Type the details instead.',
);
/** OD-W12-04 is with counsel: a technician's photo is not read outside synthetic tests. */
export const DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED = labelError(
  'DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED',
  'POLICY',
  403,
  false,
  'Labels cannot be read from a photo for this purpose. Type the details instead.',
);
/**
 * One of the day's limits is reached: this person's, this home's, or the reads or the money of the whole
 * environment. Which one is measured, never answered. Nothing was sent.
 */
export const DIAGNOSIS_LABEL_DAY_LIMIT_REACHED = labelError(
  'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED',
  'POLICY',
  429,
  false,
  'No more labels can be read from photos for now. Type the details, or try again in a day.',
);
/**
 * The relation, the consent, a count or the cost record could not be read or written, or as many reads as this
 * process may run at once are running: fail closed, nothing was sent (ADR-0011 S6).
 */
export const DIAGNOSIS_LABEL_CHECK_UNAVAILABLE = labelError(
  'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE',
  'INTERNAL',
  503,
  true,
  'The label could not be read right now. Type the details, or try again later.',
);
/** `details.reason` is `EMPTY`, `TOO_LARGE` or `NOT_A_PHOTO`; nothing was sent. */
export const DIAGNOSIS_LABEL_PHOTO_REFUSED = labelError(
  'DIAGNOSIS_LABEL_PHOTO_REFUSED',
  'VALIDATION',
  422,
  false,
  'This photo cannot be used. Take another one or type the details.',
);
/**
 * The reader failed, timed out or answered something unusable (`details.reason`). Not retryable:
 * each read is paid for, so a client never repeats one on its own; the person may.
 */
export const DIAGNOSIS_LABEL_READ_FAILED = labelError(
  'DIAGNOSIS_LABEL_READ_FAILED',
  'PROVIDER',
  502,
  false,
  'The label could not be read. Take another photo or type the details.',
);

/** The refusals of `ExtractEquipmentIdentity` (FIX-DIAG-013); the consent's own code is reused. */
export const DIAGNOSIS_LABEL_ERRORS = Object.freeze([
  DIAGNOSIS_LABEL_READING_NOT_AVAILABLE,
  DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED,
  DIAGNOSIS_LABEL_DAY_LIMIT_REACHED,
  DIAGNOSIS_LABEL_CHECK_UNAVAILABLE,
  DIAGNOSIS_LABEL_PHOTO_REFUSED,
  DIAGNOSIS_LABEL_READ_FAILED,
]);
