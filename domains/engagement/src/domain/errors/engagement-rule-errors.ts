import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ENG-003';

/**
 * The stable refusals of the Engagement state machines and invariants (FIX-ENG-003 decision D-13).
 * Messages are fixed text; the only `details` are closed values (an aggregate name, a state, an
 * operation, a precondition name, a reason), never an id, a provider reference or template wording.
 * Each refusal writes nothing: the rules are pure functions.
 */

/** A (state, operation) pair that is not in the transition table, or a terminal state left. */
export const ENGAGEMENT_INVALID_STATE_TRANSITION = defineError({
  code: 'ENGAGEMENT_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation is not allowed in the current state.',
  owner: OWNER,
  description:
    'details.aggregate, details.from and details.operation name the machine, state and operation.',
});

/** The delivery attempts or the outcome are not in the shape the move needs (`details.precondition`). */
export const ENGAGEMENT_PRECONDITION_NOT_MET = defineError({
  code: 'ENGAGEMENT_PRECONDITION_NOT_MET',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A condition the operation depends on is not met.',
  owner: OWNER,
  description: 'details.precondition holds one closed precondition name.',
});

/** Invariant 4 (decision D-14): a send renders only the notification's own template version. */
export const ENGAGEMENT_TEMPLATE_VERSION_MISMATCH = defineError({
  code: 'ENGAGEMENT_TEMPLATE_VERSION_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The template version is not the one this notification names.',
  owner: OWNER,
});

/**
 * Invariant 2 and OD-W7-10 (decisions D-8, D-9): the recheck before delivery refused. No notice is
 * treated as essential while OD-W7-12 and OD-W7-18 are undecided.
 */
export const ENGAGEMENT_DELIVERY_NOT_PERMITTED = defineError({
  code: 'ENGAGEMENT_DELIVERY_NOT_PERMITTED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The notification may not be delivered to this recipient on this channel now.',
  owner: OWNER,
  description:
    'details.reason is one of SUPPRESSED, CONSENT_NOT_GRANTED, PREFERENCE_NOT_ENABLED, QUIET_HOURS_UNCONFIGURED.',
});

/**
 * OD-ENG-001-01 (decision D-11): no feedback content may be stored until the founder names the
 * questions, so no review can be submitted yet. The schema refuses as well.
 */
export const ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED = defineError({
  code: 'ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Feedback cannot be submitted yet.',
  owner: OWNER,
});

export const ENGAGEMENT_RULE_ERRORS = Object.freeze([
  ENGAGEMENT_INVALID_STATE_TRANSITION,
  ENGAGEMENT_PRECONDITION_NOT_MET,
  ENGAGEMENT_TEMPLATE_VERSION_MISMATCH,
  ENGAGEMENT_DELIVERY_NOT_PERMITTED,
  ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED,
]);
