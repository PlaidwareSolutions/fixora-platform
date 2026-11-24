import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ENG-001';

/**
 * The stable errors of the Engagement repositories (FIX-ENG-001 decision D-18). Messages are fixed
 * text and no error carries `details` that could hold an id, a provider reference or template
 * wording. A stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409,
 * `details.current_version`), not a domain code. FIX-ENG-002 lists these in the API contract.
 */

export const ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND = defineError({
  code: 'ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The message template was not found.',
  owner: OWNER,
});

export const ENGAGEMENT_NOTIFICATION_NOT_FOUND = defineError({
  code: 'ENGAGEMENT_NOTIFICATION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The notification was not found.',
  owner: OWNER,
});

/** A result was recorded for an attempt that is not one of the notification's attempts. */
export const ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND = defineError({
  code: 'ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The delivery attempt was not found.',
  owner: OWNER,
});

export const ENGAGEMENT_REVIEW_NOT_FOUND = defineError({
  code: 'ENGAGEMENT_REVIEW_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The review was not found.',
  owner: OWNER,
});

/**
 * OD-W7-06 option A (founder round 19): one request for private feedback after a job. A second
 * request for the same work order is refused and writes nothing. Raised for
 * `reviews_work_order_key`.
 */
export const ENGAGEMENT_REVIEW_ALREADY_REQUESTED = defineError({
  code: 'ENGAGEMENT_REVIEW_ALREADY_REQUESTED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Feedback has already been requested for this job.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a template key already used on the
 * channel, a version number already taken, a notice already created for the same event, recipient,
 * type and channel, an attempt number already taken, a result or a submission already written, a
 * projection change that is not newer, or a retried create. The caller re-reads and decides;
 * nothing was written.
 */
export const ENGAGEMENT_WRITE_CONFLICT = defineError({
  code: 'ENGAGEMENT_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The engagement record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused an engagement write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const ENGAGEMENT_WRITE_REJECTED = defineError({
  code: 'ENGAGEMENT_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An engagement record could not be written.',
  owner: OWNER,
});

export const ENGAGEMENT_ERRORS = Object.freeze([
  ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND,
  ENGAGEMENT_NOTIFICATION_NOT_FOUND,
  ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND,
  ENGAGEMENT_REVIEW_NOT_FOUND,
  ENGAGEMENT_REVIEW_ALREADY_REQUESTED,
  ENGAGEMENT_WRITE_CONFLICT,
  ENGAGEMENT_WRITE_REJECTED,
]);
