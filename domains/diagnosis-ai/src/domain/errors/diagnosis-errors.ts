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

export const DIAGNOSIS_ERRORS = Object.freeze([
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_REVIEW_NOT_FOUND,
  DIAGNOSIS_ESTIMATE_NOT_FOUND,
  DIAGNOSIS_VERSION_RECORD_CONFLICT,
  DIAGNOSIS_TRANSCRIPT_CONFLICT,
  DIAGNOSIS_WRITE_CONFLICT,
  DIAGNOSIS_WRITE_REJECTED,
]);
