import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-SVC-002';

/**
 * The stable codes of the Service Execution application layer (FIX-SVC-002 plan section 5). The
 * repository codes (FIX-SVC-001) and the rule codes (FIX-SVC-003) stay theirs. Messages are fixed
 * text; `details` hold closed values only, never an id or a technician's text.
 */

export const SERVICE_REQUEST_INVALID = defineError({
  code: 'SERVICE_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
  description: 'details.fields names the fields that are missing or malformed.',
});

export const SERVICE_IDEMPOTENCY_MISMATCH = defineError({
  code: 'SERVICE_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation id was already used for another command.',
  owner: OWNER,
});

export const SERVICE_PORT_UNAVAILABLE = defineError({
  code: 'SERVICE_PORT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A fact this command needs could not be read; nothing was changed.',
  owner: OWNER,
});

export const SERVICE_ASSIGNMENT_NOT_FOUND = defineError({
  code: 'SERVICE_ASSIGNMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The assignment was not found.',
  owner: OWNER,
});

export const SERVICE_ASSIGNMENT_ENDED = defineError({
  code: 'SERVICE_ASSIGNMENT_ENDED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The assignment has ended; no work order is created for it.',
  owner: OWNER,
});

export const SERVICE_STORAGE_UNAVAILABLE = defineError({
  code: 'SERVICE_STORAGE_UNAVAILABLE',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'Evidence storage is not available in this environment.',
  owner: OWNER,
});

export const SERVICE_EVIDENCE_LIMITS_NOT_SET = defineError({
  code: 'SERVICE_EVIDENCE_LIMITS_NOT_SET',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Work-order evidence limits are not configured; no upload is issued.',
  owner: OWNER,
});

export const SERVICE_EVIDENCE_LIMIT_EXCEEDED = defineError({
  code: 'SERVICE_EVIDENCE_LIMIT_EXCEEDED',
  category: 'MEDIA',
  status: 422,
  retryable: false,
  message: 'The file type or size is not allowed for work-order evidence.',
  owner: OWNER,
});

export const SERVICE_EVIDENCE_NOT_PENDING = defineError({
  code: 'SERVICE_EVIDENCE_NOT_PENDING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The evidence upload is no longer waiting for confirmation.',
  owner: OWNER,
});

export const SERVICE_EVIDENCE_NOT_UPLOADED = defineError({
  code: 'SERVICE_EVIDENCE_NOT_UPLOADED',
  category: 'MEDIA',
  status: 409,
  retryable: false,
  message: 'No uploaded object was found for this evidence.',
  owner: OWNER,
});

export const SERVICE_EVIDENCE_MISMATCH = defineError({
  code: 'SERVICE_EVIDENCE_MISMATCH',
  category: 'MEDIA',
  status: 422,
  retryable: false,
  message: 'The uploaded object does not match what was announced.',
  owner: OWNER,
  description: 'details.fields lists size_bytes and/or content_type.',
});

export const SERVICE_OUTCOME_CODES_UNCONFIGURED = defineError({
  code: 'SERVICE_OUTCOME_CODES_UNCONFIGURED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The service outcome codes are not configured; no outcome is recorded.',
  owner: OWNER,
  description:
    'details.ops_review is true: a person resolves it (OD-SVC-002-02). An outcome code that is not on a configured list answers the same code.',
});

export const SERVICE_CLOSE_REASONS_UNCONFIGURED = defineError({
  code: 'SERVICE_CLOSE_REASONS_UNCONFIGURED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message:
    'The reasons for closing a work order whose assignment ended are not configured; nothing is closed.',
  owner: OWNER,
  description:
    'details.ops_review is true: a person resolves it (OD-SVC-003-03). A reason code that is not on a configured list answers the same code.',
});

/**
 * FIX-HO-014 Part 2 (OD-W7-13, counsel placeholder; founder round 16: interim wording is active in
 * test environments only and a release composition refuses it): the sign-off statement the homeowner
 * would accept is interim wording, so a composition that serves no statement (production) refuses
 * the homeowner's own sign-off. Nothing is written.
 */
export const SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED = defineError({
  code: 'SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The sign-off statement is not approved for this environment; nothing is recorded.',
  owner: OWNER,
  description:
    "OD-W7-13: the homeowner's sign-off statement is interim wording pending counsel review; a composition that serves no statement version refuses every homeowner sign-off. The person path of OD-W5-09 is unchanged.",
});

/**
 * G-SVC-006-1 (OD-W6-05): it cannot be told which minimum applies, so the price is refused and nothing
 * is written. No approved amount is not this error: then no minimum applies.
 */
export const SERVICE_MINIMUM_PRICE_NOT_USABLE = defineError({
  code: 'SERVICE_MINIMUM_PRICE_NOT_USABLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The minimum job price for this job cannot be read; the price is not accepted.',
  owner: OWNER,
  description:
    'details.ops_review is true: a person corrects or retires the active version of service.minimum-job-price (invalid values or another currency), or settles two minimums of which neither is the more specific (one narrower by area, one by trade); or the area of the job is not known while a minimum is in force somewhere, or its trade is not known while a minimum for a single trade is in force. With no active version, an amount that waits for a decision, or a placeholder in Production, no minimum applies.',
});

/** G-SVC-006-1 (owner decision of 2026-12-24): the price is below the minimum. Nothing is written. */
export const SERVICE_PRICE_BELOW_MINIMUM = defineError({
  code: 'SERVICE_PRICE_BELOW_MINIMUM',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The total price is below the minimum job price.',
  owner: OWNER,
  description:
    'details.minimum is the lowest accepted total (a money object) and details.placeholder says whether that amount is only a sample. Exactly the minimum is accepted.',
});

export const SERVICE_APPLICATION_ERRORS = Object.freeze([
  SERVICE_REQUEST_INVALID,
  SERVICE_IDEMPOTENCY_MISMATCH,
  SERVICE_PORT_UNAVAILABLE,
  SERVICE_ASSIGNMENT_NOT_FOUND,
  SERVICE_ASSIGNMENT_ENDED,
  SERVICE_STORAGE_UNAVAILABLE,
  SERVICE_EVIDENCE_LIMITS_NOT_SET,
  SERVICE_EVIDENCE_LIMIT_EXCEEDED,
  SERVICE_EVIDENCE_NOT_PENDING,
  SERVICE_EVIDENCE_NOT_UPLOADED,
  SERVICE_EVIDENCE_MISMATCH,
  SERVICE_OUTCOME_CODES_UNCONFIGURED,
  SERVICE_CLOSE_REASONS_UNCONFIGURED,
  SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED,
  SERVICE_MINIMUM_PRICE_NOT_USABLE,
  SERVICE_PRICE_BELOW_MINIMUM,
]);
