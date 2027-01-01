import { defineError } from '@fixora/platform-errors';

/**
 * The stable error codes of the business settings (FIX-MGMT-008 Part 2). A stale expected version is
 * `VERSION_CONFLICT` of `@fixora/platform-database`.
 */
const OWNER = 'FIX-MGMT-008';

export const BUSINESS_SETTING_REQUEST_INVALID = defineError({
  code: 'BUSINESS_SETTING_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description:
    'details.fields names the fields that are missing, unknown or malformed; nothing was written.',
});

export const BUSINESS_SETTING_VALUE_INVALID = defineError({
  code: 'BUSINESS_SETTING_VALUE_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The value of this setting is not valid.',
  owner: OWNER,
  description:
    'details.fields names the parts of the value that are refused: a phone number or email address no link can be built from, hours longer than one short line, or a value whose placeholder mark does not fit it. Checked at every step.',
});

export const BUSINESS_SETTING_REASON_REQUIRED = defineError({
  code: 'BUSINESS_SETTING_REASON_REQUIRED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A reason is required.',
  owner: OWNER,
  description:
    'Every step of a setting change carries a reason of at most 1000 characters, kept in its audit row only.',
});

export const BUSINESS_SETTING_NOT_DECLARED = defineError({
  code: 'BUSINESS_SETTING_NOT_DECLARED',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No setting with this key exists.',
  owner: OWNER,
  description: 'Only a setting declared in code can hold a value.',
});

export const BUSINESS_SETTING_CHANGE_NOT_FOUND = defineError({
  code: 'BUSINESS_SETTING_CHANGE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The setting change was not found.',
  owner: OWNER,
});

export const BUSINESS_SETTING_CHANGE_ALREADY_OPEN = defineError({
  code: 'BUSINESS_SETTING_CHANGE_ALREADY_OPEN',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A change of this setting is already open; finish or decline it first.',
  owner: OWNER,
});

export const BUSINESS_SETTING_SECOND_PERSON_REQUIRED = defineError({
  code: 'BUSINESS_SETTING_SECOND_PERSON_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A setting change needs a second person: another staff member approves it.',
  owner: OWNER,
});

export const BUSINESS_SETTING_TRANSITION_NOT_ALLOWED = defineError({
  code: 'BUSINESS_SETTING_TRANSITION_NOT_ALLOWED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This step is not allowed in the current state.',
  owner: OWNER,
  description:
    'The change is not at the step before this one, or there is no earlier version to go back to.',
});

export const BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED = defineError({
  code: 'BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A placeholder cannot be approved or activated in this environment.',
  owner: OWNER,
  description:
    'A value marked as a placeholder is approved and activated only in Development and Staging; an unknown environment counts as Production.',
});

export const BUSINESS_SETTING_DRAFTER_INELIGIBLE = defineError({
  code: 'BUSINESS_SETTING_DRAFTER_INELIGIBLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The person who drafted this change can no longer draft one; decline it instead.',
  owner: OWNER,
});

export const BUSINESS_SETTING_DECIDER_INELIGIBLE = defineError({
  code: 'BUSINESS_SETTING_DECIDER_INELIGIBLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Your permission to decide setting changes ended during this request.',
  owner: OWNER,
});

export const BUSINESS_SETTING_ERRORS = Object.freeze([
  BUSINESS_SETTING_REQUEST_INVALID,
  BUSINESS_SETTING_VALUE_INVALID,
  BUSINESS_SETTING_REASON_REQUIRED,
  BUSINESS_SETTING_NOT_DECLARED,
  BUSINESS_SETTING_CHANGE_NOT_FOUND,
  BUSINESS_SETTING_CHANGE_ALREADY_OPEN,
  BUSINESS_SETTING_SECOND_PERSON_REQUIRED,
  BUSINESS_SETTING_TRANSITION_NOT_ALLOWED,
  BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED,
  BUSINESS_SETTING_DRAFTER_INELIGIBLE,
  BUSINESS_SETTING_DECIDER_INELIGIBLE,
] as const);
