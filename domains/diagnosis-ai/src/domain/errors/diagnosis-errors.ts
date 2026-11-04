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

export const DIAGNOSIS_ERRORS = Object.freeze([
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_REVIEW_NOT_FOUND,
  DIAGNOSIS_ESTIMATE_NOT_FOUND,
  DIAGNOSIS_VERSION_RECORD_CONFLICT,
  DIAGNOSIS_TRANSCRIPT_CONFLICT,
  DIAGNOSIS_WRITE_CONFLICT,
  DIAGNOSIS_WRITE_REJECTED,
]);
