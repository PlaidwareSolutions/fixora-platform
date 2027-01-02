import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-DATA-003';

/**
 * The transaction errors this package owns (FIX-DATA-003 approved decision S-6). All four use the
 * `INTERNAL` category because the taxonomy has no infrastructure category (finding D6, extending
 * FIX-PLAT-003 R2; recorded, not resolved). Connection failures reuse `DATABASE_UNAVAILABLE` of
 * FIX-DATA-001. None of them carries `details`: PostgreSQL's diagnostic metadata (SQLSTATE,
 * constraint, schema, table) stays internal on the `DriverQueryError` that is the `cause`, and
 * nothing of a statement, its parameters, its rows or the driver's text ever reaches a message,
 * `details`, a log line or a client.
 */

/** PostgreSQL rejected a statement and no more specific definition applies; the session is intact. */
export const DATABASE_STATEMENT_FAILED = defineError({
  code: 'DATABASE_STATEMENT_FAILED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A database statement failed.',
  owner: OWNER,
});

/**
 * A statement violated a constraint (SQLSTATE class 23: unique, foreign-key, not-null, check or
 * exclusion). An infrastructure failure here; the domain or API requirement that expects the
 * conflict translates it into its own domain-safe error.
 */
export const DATABASE_CONSTRAINT_VIOLATION = defineError({
  code: 'DATABASE_CONSTRAINT_VIOLATION',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A database constraint was violated.',
  owner: OWNER,
});

/**
 * PostgreSQL rolled the transaction back for a concurrency reason (serialization failure 40001,
 * deadlock 40P01, or 55P03, a lock that was not free in time: G-COM-005-62). The whole unit of work may be retried; this package implements no retry loop.
 */
export const DATABASE_SERIALIZATION_FAILURE = defineError({
  code: 'DATABASE_SERIALIZATION_FAILURE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The database transaction could not be serialized; retry the operation.',
  owner: OWNER,
});

/**
 * The reply to `COMMIT` was never received: the connection failed while the commit was in flight.
 * The outcome is AMBIGUOUS. It does not mean the transaction rolled back, and it does not mean it
 * committed; it must never be retried automatically, because a retry could duplicate the effect.
 * The caller reconciles against the system of record before any business retry (Architecture
 * Constitution section 23; Operating Manual section 18).
 */
export const DATABASE_COMMIT_UNKNOWN = defineError({
  code: 'DATABASE_COMMIT_UNKNOWN',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'The outcome of a database transaction is unknown and must be reconciled.',
  owner: OWNER,
});

/** Every transaction error definition, for a bootstrap's or tool's catalog composition. */
export const TRANSACTION_ERRORS = Object.freeze([
  DATABASE_STATEMENT_FAILED,
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_COMMIT_UNKNOWN,
] as const);
