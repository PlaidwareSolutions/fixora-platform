import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-DATA-001';

/**
 * The connection could not be established or a probe failed. The driver error stays on `cause`
 * for the server-side log path; it is never serialised or logged as raw text.
 */
export const DATABASE_UNAVAILABLE = defineError({
  code: 'DATABASE_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The database is not available.',
  owner: OWNER,
});

/** The schema baseline transaction failed and was rolled back; the database is unchanged. */
export const DATABASE_PROVISIONING_FAILED = defineError({
  code: 'DATABASE_PROVISIONING_FAILED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'The database schema baseline could not be applied.',
  owner: OWNER,
});

/**
 * Verification found at least one approved schema absent. This is this package's verification
 * and readiness condition only, not a general API response policy (FIX-DATA-001 S-8).
 */
export const DATABASE_SCHEMA_MISSING = defineError({
  code: 'DATABASE_SCHEMA_MISSING',
  category: 'INTERNAL',
  status: 503,
  retryable: false,
  message: 'One or more approved database schemas are missing.',
  owner: OWNER,
});

/** Every error definition this package owns, for a bootstrap's catalog composition. */
export const DATABASE_ERRORS = Object.freeze([
  DATABASE_UNAVAILABLE,
  DATABASE_PROVISIONING_FAILED,
  DATABASE_SCHEMA_MISSING,
] as const);
