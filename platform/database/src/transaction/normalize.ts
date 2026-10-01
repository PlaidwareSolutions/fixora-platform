import { AppError, type ErrorDefinition } from '@fixora/platform-errors';

import { isDriverQueryError } from '../driver.js';
import { DATABASE_UNAVAILABLE } from '../errors.js';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
} from './errors.js';

/**
 * Statement-level error normalisation (FIX-DATA-003 approved decision S-6): the closed mapping
 * from what the driver seam reports to the definitions this package owns. The mapping is by
 * SQLSTATE and failure kind, never by statement text. The seam error stays on `cause` with its
 * identifiers; no `details` are attached (the metadata is internal until an owned consumer needs
 * it), so an `AppError` produced here serialises to its code, fixed message and retryability only.
 */

/** Class 40 conditions after which PostgreSQL rolled the transaction back and a retry may succeed. */
const SERIALIZATION_SQLSTATES: ReadonlySet<string> = new Set(['40001', '40P01']);

/** Which definition a failed statement maps to. Exported for the mapping test only. */
export function definitionForStatementFailure(error: unknown): ErrorDefinition {
  if (!isDriverQueryError(error)) return DATABASE_STATEMENT_FAILED;
  if (error.kind === 'connection') return DATABASE_UNAVAILABLE;
  const { sqlstate } = error;
  if (sqlstate === undefined) return DATABASE_STATEMENT_FAILED;
  if (SERIALIZATION_SQLSTATES.has(sqlstate)) return DATABASE_SERIALIZATION_FAILURE;
  if (sqlstate.startsWith('23')) return DATABASE_CONSTRAINT_VIOLATION;
  return DATABASE_STATEMENT_FAILED;
}

/** The `AppError` for a failed statement inside a transaction; the seam error is the `cause`. */
export function normalizeStatementFailure(error: unknown): AppError {
  return new AppError(definitionForStatementFailure(error), { cause: error });
}

/**
 * The `AppError` for a failed `COMMIT`. A connection-class failure means the reply was never
 * received and the outcome is unknown (`DATABASE_COMMIT_UNKNOWN`); any other failure was reported
 * by the server, which has rolled the transaction back, and maps like a statement failure.
 */
export function normalizeCommitFailure(error: unknown): AppError {
  if (isDriverQueryError(error) && error.kind === 'connection') {
    return new AppError(DATABASE_COMMIT_UNKNOWN, { cause: error });
  }
  return normalizeStatementFailure(error);
}
