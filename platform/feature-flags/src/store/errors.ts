import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-PLAT-010';

/**
 * The stable error codes of the governed flag write path (FIX-PLAT-010 D-9). A stale expected
 * version is `VERSION_CONFLICT` of FIX-API-004 (`@fixora/platform-database`), not a code of its own.
 */

export const FEATURE_FLAG_REQUEST_INVALID = defineError({
  code: 'FEATURE_FLAG_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description:
    'details.fields names the fields that are missing, unknown or malformed (a rule naming a targeting attribute outside environment, market, trade and cohort included); nothing was written.',
});

export const FEATURE_FLAG_REASON_REQUIRED = defineError({
  code: 'FEATURE_FLAG_REASON_REQUIRED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A reason is required.',
  owner: OWNER,
  description:
    'Every proposal, approval and decline of a flag change carries a reason of at most 1000 characters, kept in its audit row only (OD-W9-18 A).',
});

export const FEATURE_FLAG_NOT_DECLARED = defineError({
  code: 'FEATURE_FLAG_NOT_DECLARED',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No flag with this key is declared.',
  owner: OWNER,
  description: 'Only a flag declared in code (defineFlag) can hold a state.',
});

export const FEATURE_FLAG_ROLLOUT_NOT_FOUND = defineError({
  code: 'FEATURE_FLAG_ROLLOUT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The flag rollout was not found.',
  owner: OWNER,
});

export const FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED = defineError({
  code: 'FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A rollout of this flag is already proposed; approve or decline it first.',
  owner: OWNER,
});

export const FEATURE_FLAG_SECOND_PERSON_REQUIRED = defineError({
  code: 'FEATURE_FLAG_SECOND_PERSON_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A flag change needs a second person: another staff member approves it.',
  owner: OWNER,
  description:
    'Founder round 27 (OD-W9-18): a staff member different from the proposer approves each flag change.',
});

export const FEATURE_FLAG_TRANSITION_NOT_ALLOWED = defineError({
  code: 'FEATURE_FLAG_TRANSITION_NOT_ALLOWED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This change is not allowed in the current state.',
  owner: OWNER,
  description:
    'A rollout already decided, or a rollback of a flag with no earlier version to restore.',
});

/** Every error definition of the flag write path. */
export const FEATURE_FLAG_ERRORS = Object.freeze([
  FEATURE_FLAG_REQUEST_INVALID,
  FEATURE_FLAG_REASON_REQUIRED,
  FEATURE_FLAG_NOT_DECLARED,
  FEATURE_FLAG_ROLLOUT_NOT_FOUND,
  FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED,
  FEATURE_FLAG_SECOND_PERSON_REQUIRED,
  FEATURE_FLAG_TRANSITION_NOT_ALLOWED,
] as const);
