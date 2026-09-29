import { isRecord } from '@fixora/shared-types';

import { type AppError, type ErrorBody, toErrorBody } from './app-error.js';
import { toAppError } from './normalize.js';
import { type ErrorStatus, isErrorCode } from './taxonomy.js';

/**
 * The identifiers of the response `meta` block (API & Contract Specification sections 4 to 6).
 * They come from the request context of FIX-API-001 and FIX-PLAT-002; this package never
 * generates one. Format is that context's decision; here an identifier is non-empty text.
 */
export interface ErrorMeta {
  readonly request_id: string;
  readonly correlation_id: string;
}

/** The standard error envelope, exactly API & Contract Specification section 6. */
export interface ErrorEnvelope {
  readonly error: ErrorBody;
  readonly meta: ErrorMeta;
}

/** What an HTTP error handler needs: the status, the body to send, and the error to log. */
export interface ErrorResponse {
  readonly status: ErrorStatus;
  readonly body: ErrorEnvelope;
  /** The normalised error, with `cause` intact, for the server-side log. Not for the wire. */
  readonly error: AppError;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** True when both identifiers are present and non-blank. */
export function isErrorMeta(value: unknown): value is ErrorMeta {
  return isRecord(value) && isIdentifier(value.request_id) && isIdentifier(value.correlation_id);
}

/**
 * Translates any thrown value into the status and envelope of an HTTP error response
 * (approved decisions S-2 and S-10). The metadata is validated first: a missing or blank
 * identifier is a programming error in the caller and is reported as a `TypeError` before any
 * envelope is built, because this package never invents an identifier and never emits an envelope
 * with a blank one. For valid metadata the function does not throw, whatever the value is. Only
 * the two identifiers are copied from `meta`; anything else on that object never reaches the body.
 */
export function toErrorResponse(value: unknown, meta: ErrorMeta): ErrorResponse {
  if (!isErrorMeta(meta)) {
    throw new TypeError(
      'toErrorResponse: meta.request_id and meta.correlation_id must be non-empty strings; identifiers come from the request context and are never generated here',
    );
  }
  const error = toAppError(value);
  const body: ErrorEnvelope = Object.freeze({
    error: toErrorBody(error),
    meta: Object.freeze({ request_id: meta.request_id, correlation_id: meta.correlation_id }),
  });
  const response: ErrorResponse = { status: error.status, body, error };
  return Object.freeze(response);
}

/**
 * Narrows a parsed JSON body to the error envelope, for a client deciding whether a response is
 * an error before acting on its code (Client & Experience Architecture Standard section 8). Shape
 * only: it does not know which codes exist.
 */
export function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (!isRecord(value)) return false;
  const { error, meta } = value;
  if (!isRecord(error) || !isErrorMeta(meta)) return false;
  if (!isErrorCode(error.code)) return false;
  if (typeof error.message !== 'string' || typeof error.retryable !== 'boolean') return false;
  return error.details === undefined || isRecord(error.details);
}
