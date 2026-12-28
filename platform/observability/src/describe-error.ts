import {
  type AppError,
  type ErrorCategory,
  type ErrorStatus,
  toAppError,
} from '@fixora/platform-errors';
import type { JsonObject } from '@fixora/shared-types';

import { normalizeFields, normalizeString } from './normalize.js';
import type { LogObject } from './record.js';

/**
 * The `error` block of an error log line (approved decision S-10 as amended): the stable,
 * public-safe facts of an `AppError` and nothing else. The category is the declared property of
 * the definition, never derived from the code text.
 */
export interface ErrorLogFields extends LogObject {
  readonly code: string;
  readonly category: ErrorCategory;
  readonly status: ErrorStatus;
  readonly retryable: boolean;
  readonly owner: string;
  /** The definition's fixed client-facing message; never an original exception's message. */
  readonly message: string;
  /**
   * The occurrence's client-visible details, after the same normalisation and redaction as any field;
   * `fields` without the names the caller made up, which `unknown_fields` counts.
   */
  readonly details?: LogObject;
}

/** What `describeError` returns: spread it into the fields of an error line. */
export interface DescribedError extends LogObject {
  /** The stable code at the top level, the `error_code` of Initial Deployment Specification section 46. */
  readonly error_code: string;
  readonly error: ErrorLogFields;
}

/** The details for a log line: a name the caller made up is text the caller chose, so it is counted. */
function loggedDetails({ details, unknownFields }: AppError): JsonObject | undefined {
  if (details === undefined || unknownFields.length === 0) return details;
  const unknown = new Set<unknown>(unknownFields);
  const { fields } = details;
  return {
    ...details,
    ...(Array.isArray(fields) ? { fields: fields.filter((name) => !unknown.has(name)) } : {}),
    unknown_fields: unknown.size,
  };
}

/**
 * The explicit error path of the log contract. Any thrown value is normalised through
 * `toAppError` of `@fixora/platform-errors`, so an `AppError` logs its own definition and every
 * other value logs as `INTERNAL_UNEXPECTED`. Nothing of the original value, of `Error.cause`, of
 * a cause chain or of a stack trace is serialised: PLAT-003 keeps the cause on the error for a
 * diagnostic path that no requirement owns yet (finding V9), and this logger does not emit it.
 * Never throws.
 */
export function describeError(value: unknown): DescribedError {
  const error = toAppError(value);
  const base = {
    code: error.code,
    category: error.category,
    status: error.status,
    retryable: error.retryable,
    owner: error.owner,
    message: normalizeString(error.message),
  };
  const details = loggedDetails(error);
  const fields: ErrorLogFields =
    details === undefined ? base : { ...base, details: normalizeFields(details) };
  return Object.freeze({ error_code: error.code, error: Object.freeze(fields) });
}
