import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-OPS-002';

/**
 * The stable errors of the Operations commands and queries (FIX-OPS-002 plan D-12). Messages are
 * fixed text; `details` carry field names, a state code or an Operations case id only, never a
 * subject id, a user id or note text.
 */

export const OPERATIONS_REQUEST_INVALID = defineError({
  code: 'OPERATIONS_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description:
    'details.fields names the fields that are missing or malformed; nothing was written.',
});

export const OPERATIONS_CASE_KIND_UNKNOWN = defineError({
  code: 'OPERATIONS_CASE_KIND_UNKNOWN',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The case kind is not one of the Operations case kinds.',
  owner: OWNER,
});

export const OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED = defineError({
  code: 'OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The subject type is not allowed for this case kind.',
  owner: OWNER,
});

/** No escalation reason exists until the owner names the list (OD-OPS-002-01). */
export const OPERATIONS_ESCALATION_REASON_UNKNOWN = defineError({
  code: 'OPERATIONS_ESCALATION_REASON_UNKNOWN',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The escalation reason is not one of the escalation reasons.',
  owner: OWNER,
  description:
    'No escalation reason list exists yet (OD-OPS-002-01): every escalation is refused and nothing is written.',
});

export const OPERATIONS_CASE_MOVE_NOT_ALLOWED = defineError({
  code: 'OPERATIONS_CASE_MOVE_NOT_ALLOWED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The case is not in a state this command applies to.',
  owner: OWNER,
  description: 'details.state is the state the case is in; nothing was written.',
});

/** OD-W8-14 A: one working case per subject and kind, any state but RESOLVED and CLOSED (FIX-OPS-002 D-5; FIX-OPS-004 D-5). */
export const OPERATIONS_CASE_DUPLICATE = defineError({
  code: 'OPERATIONS_CASE_DUPLICATE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A case of this kind about this subject is already open.',
  owner: OWNER,
  description: 'details.case_id is the working case; nothing was written.',
});

export const OPERATIONS_QUEUE_NOT_FOUND = defineError({
  code: 'OPERATIONS_QUEUE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The operations queue was not found.',
  owner: OWNER,
});

/**
 * FIX-OPSW-003 D-2 (OD-W8-06 A): a search by a key the caller may not use. `details.key` is
 * `unsupported` (not an identifier or an email) or `email_not_permitted` (an email from a caller
 * without `user.find-by-email`); the text is never echoed.
 */
export const OPERATIONS_SEARCH_KEY_REFUSED = defineError({
  code: 'OPERATIONS_SEARCH_KEY_REFUSED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'Search by this key is not allowed.',
  owner: 'FIX-OPSW-003',
  description: 'details.key is unsupported or email_not_permitted; nothing was searched.',
});

export const OPERATIONS_APPLICATION_ERRORS = Object.freeze([
  OPERATIONS_REQUEST_INVALID,
  OPERATIONS_CASE_KIND_UNKNOWN,
  OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED,
  OPERATIONS_ESCALATION_REASON_UNKNOWN,
  OPERATIONS_CASE_MOVE_NOT_ALLOWED,
  OPERATIONS_CASE_DUPLICATE,
  OPERATIONS_QUEUE_NOT_FOUND,
  OPERATIONS_SEARCH_KEY_REFUSED,
]);
