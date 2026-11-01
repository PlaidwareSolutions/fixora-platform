import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-API-003';

/**
 * The stable errors of HTTP idempotency (FIX-API-003, decision D7; API & Contract Specification
 * section 8). Messages carry no values: never the key, never the request.
 */

/** An idempotent operation was called without the `Idempotency-Key` header. */
export const IDEMPOTENCY_KEY_REQUIRED = defineError({
  code: 'IDEMPOTENCY_KEY_REQUIRED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'This operation requires an Idempotency-Key header.',
  owner: OWNER,
});

/** The `Idempotency-Key` header does not follow the key grammar. */
export const IDEMPOTENCY_KEY_INVALID = defineError({
  code: 'IDEMPOTENCY_KEY_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The Idempotency-Key header is not a valid key.',
  owner: OWNER,
});

/** The key was already used for a materially different request by the same caller (section 8). */
export const IDEMPOTENCY_KEY_REUSED = defineError({
  code: 'IDEMPOTENCY_KEY_REUSED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This Idempotency-Key was already used for a different request.',
  owner: OWNER,
});

/** A request with the same key is being executed right now; retry after it finishes. */
export const IDEMPOTENCY_REQUEST_IN_PROGRESS = defineError({
  code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
  category: 'CONFLICT',
  status: 409,
  retryable: true,
  message: 'A request with this Idempotency-Key is still being processed.',
  owner: OWNER,
});

/** Every error definition of HTTP idempotency, for a catalog composition. */
export const IDEMPOTENCY_ERRORS = Object.freeze([
  IDEMPOTENCY_KEY_REQUIRED,
  IDEMPOTENCY_KEY_INVALID,
  IDEMPOTENCY_KEY_REUSED,
  IDEMPOTENCY_REQUEST_IN_PROGRESS,
] as const);
