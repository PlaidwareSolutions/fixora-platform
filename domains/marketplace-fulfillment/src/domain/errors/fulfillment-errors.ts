import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-FUL-001';

/**
 * The stable errors of the Marketplace Fulfillment repositories (FIX-FUL-001 decision D-21).
 * Messages are fixed text and no error carries `details` that could hold an id or a position. A
 * stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`),
 * not a domain code. FIX-FUL-002 lists these in the API contract.
 */

export const FULFILLMENT_SERVICE_REQUEST_NOT_FOUND = defineError({
  code: 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The service request was not found.',
  owner: OWNER,
});

export const FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND = defineError({
  code: 'FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The match candidate was not found.',
  owner: OWNER,
});

export const FULFILLMENT_JOB_OFFER_NOT_FOUND = defineError({
  code: 'FULFILLMENT_JOB_OFFER_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The job offer was not found.',
  owner: OWNER,
});

export const FULFILLMENT_ASSIGNMENT_NOT_FOUND = defineError({
  code: 'FULFILLMENT_ASSIGNMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The assignment was not found.',
  owner: OWNER,
});

export const FULFILLMENT_APPOINTMENT_NOT_FOUND = defineError({
  code: 'FULFILLMENT_APPOINTMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The appointment was not found.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a second active assignment for a
 * request, a technician already a candidate of it, a second open offer to the same technician, a
 * retried create or an attempt number already used. The caller re-reads and decides; nothing was
 * written.
 */
export const FULFILLMENT_WRITE_CONFLICT = defineError({
  code: 'FULFILLMENT_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The fulfillment record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a fulfillment write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const FULFILLMENT_WRITE_REJECTED = defineError({
  code: 'FULFILLMENT_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A fulfillment record could not be written.',
  owner: OWNER,
});

/**
 * Technician location is not captured until the founder decides OD-W4-05 (consent, form, retention).
 * The deciding requirement flips `LOCATION_CAPTURE_DECIDED` and replaces the test that pins this.
 */
export const FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED = defineError({
  code: 'FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Technician location is not captured.',
  owner: OWNER,
});

export const FULFILLMENT_ERRORS = Object.freeze([
  FULFILLMENT_SERVICE_REQUEST_NOT_FOUND,
  FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND,
  FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED,
  FULFILLMENT_JOB_OFFER_NOT_FOUND,
  FULFILLMENT_ASSIGNMENT_NOT_FOUND,
  FULFILLMENT_APPOINTMENT_NOT_FOUND,
  FULFILLMENT_WRITE_CONFLICT,
  FULFILLMENT_WRITE_REJECTED,
]);
