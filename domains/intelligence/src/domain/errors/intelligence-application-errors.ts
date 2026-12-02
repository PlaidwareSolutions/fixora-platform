import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-INT-002';

/**
 * The stable refusals of the Intelligence commands and queries (FIX-INT-002 plan D-12). Fixed
 * messages; `details` hold field names or a closed reason, never a user id, a case id or an event
 * id. With FIX-INT-001's and FIX-INT-003's codes and `VERSION_CONFLICT` they are what the staff
 * routes publish.
 */

/** A malformed request: `details.fields` names the fields that are missing or malformed. */
export const INTELLIGENCE_REQUEST_INVALID = defineError({
  code: 'INTELLIGENCE_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description:
    'details.fields names the fields that are missing or malformed; nothing was written.',
});

/** The metric key is not in the reviewed initial metric list (OD-W9-13 A; plan D-3). */
export const INTELLIGENCE_METRIC_NOT_IN_CATALOG = defineError({
  code: 'INTELLIGENCE_METRIC_NOT_IN_CATALOG',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The metric is not in the metric list.',
  owner: OWNER,
});

/**
 * Every definition version the metric list holds for the key is already recorded: there is no next
 * version to define. Nothing was written.
 */
export const INTELLIGENCE_METRIC_UP_TO_DATE = defineError({
  code: 'INTELLIGENCE_METRIC_UP_TO_DATE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Every version of this metric in the metric list is already defined.',
  owner: OWNER,
});

/**
 * OD-W9-14 (founder round 27, A): an evaluation record is written only for a person who holds the
 * "AI training and evaluation use" consent, read live at evaluation time. `details.reason`:
 * `NOT_GRANTED` (the consent read says no) or `UNVERIFIED` (no consent reader is composed, or it
 * could not answer: ambiguity never becomes consent). Nothing was written.
 */
export const INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED = defineError({
  code: 'INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The evaluation consent is not held.',
  owner: OWNER,
});

export const INTELLIGENCE_APPLICATION_ERRORS = Object.freeze([
  INTELLIGENCE_REQUEST_INVALID,
  INTELLIGENCE_METRIC_NOT_IN_CATALOG,
  INTELLIGENCE_METRIC_UP_TO_DATE,
  INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED,
]);
