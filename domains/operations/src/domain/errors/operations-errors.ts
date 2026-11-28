import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-OPS-001';

/**
 * The stable errors of the Operations repositories (FIX-OPS-001 decision D-18). Messages are fixed
 * text and no error carries `details` that could hold an id or a note's text. A stale save is
 * `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`), not a domain
 * code. FIX-OPS-002 lists these in the API contract.
 */

export const OPERATIONS_CASE_NOT_FOUND = defineError({
  code: 'OPERATIONS_CASE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The operations case was not found.',
  owner: OWNER,
});

/** An assignment was ended that is not the case's current one. */
export const OPERATIONS_ASSIGNMENT_NOT_FOUND = defineError({
  code: 'OPERATIONS_ASSIGNMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The current assignment of the case was not found.',
  owner: OWNER,
});

export const OPERATIONS_MANUAL_ACTION_NOT_FOUND = defineError({
  code: 'OPERATIONS_MANUAL_ACTION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The manual action was not found.',
  owner: OWNER,
});

export const OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND = defineError({
  code: 'OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The runbook reference was not found.',
  owner: OWNER,
});

/**
 * A case holds at most one current assignment (decision D-5): a second one is refused and writes
 * nothing; the caller ends the current one first (`reassign`). Raised for
 * `ops_assignments_current_key`.
 */
export const OPERATIONS_CASE_ALREADY_ASSIGNED = defineError({
  code: 'OPERATIONS_CASE_ALREADY_ASSIGNED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The case already has a current assignment.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a queue or runbook key already used,
 * an execution operation id already taken, a step or an end already written, or a retried create.
 * The caller re-reads and decides; nothing was written.
 */
export const OPERATIONS_WRITE_CONFLICT = defineError({
  code: 'OPERATIONS_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operations record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused an operations write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const OPERATIONS_WRITE_REJECTED = defineError({
  code: 'OPERATIONS_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An operations record could not be written.',
  owner: OWNER,
});

export const OPERATIONS_ERRORS = Object.freeze([
  OPERATIONS_CASE_NOT_FOUND,
  OPERATIONS_ASSIGNMENT_NOT_FOUND,
  OPERATIONS_MANUAL_ACTION_NOT_FOUND,
  OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND,
  OPERATIONS_CASE_ALREADY_ASSIGNED,
  OPERATIONS_WRITE_CONFLICT,
  OPERATIONS_WRITE_REJECTED,
]);
