import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-FUL-002';

/**
 * The stable refusals of the Marketplace Fulfillment commands (FIX-FUL-002 plan section 13). Messages
 * are fixed text; `details` hold closed values only (a field name, a closed reason), never an id, an
 * address or a coordinate. Reason codes of a policy are translated here, never sent raw (ADR-0010 PE-10).
 */

export const FULFILLMENT_REQUEST_INVALID = defineError({
  code: 'FULFILLMENT_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description: 'details.fields names the invalid fields.',
});

export const FULFILLMENT_BOOKING_POLICY_UNAVAILABLE = defineError({
  code: 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Booking is not available right now.',
  owner: OWNER,
  description:
    'No active scheduling or booking-blocks policy applies, or the property has no time zone; nothing is written (fail closed).',
});

export const FULFILLMENT_TRADE_NOT_BOOKABLE = defineError({
  code: 'FULFILLMENT_TRADE_NOT_BOOKABLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'This kind of work cannot be booked yet.',
  owner: OWNER,
});

export const FULFILLMENT_URGENCY_NOT_SUPPORTED = defineError({
  code: 'FULFILLMENT_URGENCY_NOT_SUPPORTED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Only standard-priority work can be booked.',
  owner: OWNER,
});

export const FULFILLMENT_WINDOWS_INVALID = defineError({
  code: 'FULFILLMENT_WINDOWS_INVALID',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The availability windows cannot be booked.',
  owner: OWNER,
  description:
    'details.reason is one of NO_WINDOWS, TOO_SOON, TOO_FAR, WINDOW_TOO_SHORT, VALUES_INVALID, WINDOW_NOT_OFFERED (FIX-FUL-006: a window that is not exactly one offered block).',
});

export const FULFILLMENT_OPEN_REQUEST_EXISTS = defineError({
  code: 'FULFILLMENT_OPEN_REQUEST_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'There is already an open request for this problem.',
  owner: OWNER,
  description:
    "The caller has an open request for this case that the booking does not name in known_request_ids; nothing is written. details.open_request_ids are the ids of the caller's own open requests that were not named, never another person's.",
});

export const FULFILLMENT_POLICY_UNAVAILABLE = defineError({
  code: 'FULFILLMENT_POLICY_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A policy could not be evaluated; try again.',
  owner: OWNER,
  description: 'The policy source failed (ADR-0011 S6); nothing is written.',
});

export const FULFILLMENT_PORT_UNAVAILABLE = defineError({
  code: 'FULFILLMENT_PORT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A dependency needed for this decision is unavailable; try again.',
  owner: OWNER,
});

export const FULFILLMENT_IDEMPOTENCY_MISMATCH = defineError({
  code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This operation id was used for a different command.',
  owner: OWNER,
});

export const FULFILLMENT_ELIGIBILITY_STALE = defineError({
  code: 'FULFILLMENT_ELIGIBILITY_STALE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The eligibility answer is too old to act on.',
  owner: OWNER,
  description:
    'The finding is older than the decided freshness policy allows (OD-W4-14); nothing is written. details.ops_review is true.',
});

export const FULFILLMENT_APPOINTMENT_WINDOW_INVALID = defineError({
  code: 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'That appointment window cannot be booked.',
  owner: OWNER,
  description:
    'details.reason is one of LENGTH, IN_THE_PAST, OUTSIDE_HOMEOWNER_WINDOWS, OUTSIDE_TECHNICIAN_AVAILABILITY, TOO_SOON, TOO_FAR.',
});

export const FULFILLMENT_APPOINTMENT_OVERLAP = defineError({
  code: 'FULFILLMENT_APPOINTMENT_OVERLAP',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The technician already has an appointment at that time.',
  owner: OWNER,
  description:
    'Pre-checked under the technician-calendar lock and held by the database exclusion constraint appointments_technician_no_overlap.',
});

export const FULFILLMENT_RESCHEDULE_LIMIT = defineError({
  code: 'FULFILLMENT_RESCHEDULE_LIMIT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This appointment cannot be rescheduled again; please contact support.',
  owner: OWNER,
  description:
    'The side already used its decided reschedule allowance (lead ruling 10): refused, never silently accepted; the response points to support.',
});

export const FULFILLMENT_APPLICATION_ERRORS = Object.freeze([
  FULFILLMENT_REQUEST_INVALID,
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE,
  FULFILLMENT_OPEN_REQUEST_EXISTS,
  FULFILLMENT_TRADE_NOT_BOOKABLE,
  FULFILLMENT_URGENCY_NOT_SUPPORTED,
  FULFILLMENT_WINDOWS_INVALID,
  FULFILLMENT_POLICY_UNAVAILABLE,
  FULFILLMENT_PORT_UNAVAILABLE,
  FULFILLMENT_IDEMPOTENCY_MISMATCH,
  FULFILLMENT_ELIGIBILITY_STALE,
  FULFILLMENT_APPOINTMENT_WINDOW_INVALID,
  FULFILLMENT_APPOINTMENT_OVERLAP,
  FULFILLMENT_RESCHEDULE_LIMIT,
]);
