import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-API-001';

/**
 * The stable errors of the HTTP boundary itself (FIX-API-001, decision D7), declared the way every
 * capability declares its codes (FIX-PLAT-003): an explicit category, a status from the taxonomy's
 * permitted set, retryability, a fixed public message and the owner. Every other error a request
 * can produce belongs to the capability or domain that throws it; an unexpected throw is
 * `INTERNAL_UNEXPECTED`. Messages carry no values; `details` carry stable keys only.
 */

/** No route is declared for the request path. */
export const API_ROUTE_NOT_FOUND = defineError({
  code: 'API_ROUTE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No resource exists at this path.',
  owner: OWNER,
});

/**
 * The path is declared, the method is not. 405 is not a permitted status of the taxonomy (API &
 * Contract Specification section 7), and the body code is authoritative for clients; `details.allowed`
 * lists the methods the path accepts.
 */
export const API_METHOD_NOT_ALLOWED = defineError({
  code: 'API_METHOD_NOT_ALLOWED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'This method is not allowed for this path.',
  owner: OWNER,
});

/** A route that reads a JSON body received another media type (415 is not a permitted status). */
export const API_UNSUPPORTED_MEDIA_TYPE = defineError({
  code: 'API_UNSUPPORTED_MEDIA_TYPE',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request body must be application/json.',
  owner: OWNER,
});

/** The body exceeds the configured limit; `details.limit_bytes` names it (413 is not a permitted status). */
export const API_BODY_TOO_LARGE = defineError({
  code: 'API_BODY_TOO_LARGE',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request body is too large.',
  owner: OWNER,
});

/** The body is not a JSON document; `details.reason` is `empty` or `malformed`. */
export const API_BODY_INVALID_JSON = defineError({
  code: 'API_BODY_INVALID_JSON',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request body is not valid JSON.',
  owner: OWNER,
});

/**
 * Reading the body and running the handler outlived the configured deadline. The handler's later
 * outcome is unknown to the client (Architecture Constitution section 23: ambiguous stays
 * ambiguous), so the client may retry only an operation that is idempotent by its own contract.
 */
export const API_REQUEST_TIMEOUT = defineError({
  code: 'API_REQUEST_TIMEOUT',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The request could not be completed in time.',
  owner: OWNER,
});

/**
 * The process already holds its configured number of open status streams (FIX-API-006, decision D3).
 * Retryable: a stream ends at the latest at its lifetime, so a later attempt can open one.
 */
export const API_STREAM_CAPACITY = defineError({
  code: 'API_STREAM_CAPACITY',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'No status stream can be opened right now.',
  owner: 'FIX-API-006',
});

/**
 * A critical dependency the API needs to serve traffic is not usable, or shutdown has begun
 * (FIX-OBS-001, decisions D2 and D3): the readiness answer. `details.checks` names each check and its
 * outcome, never a message. Retryable: readiness returns once the dependency does.
 */
export const API_NOT_READY = defineError({
  code: 'API_NOT_READY',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The service is not ready to serve traffic.',
  owner: 'FIX-OBS-001',
});

/**
 * A preflight came from an origin `API_CORS_ALLOWED_ORIGINS` does not list (FIX-SEC-002, decisions D9
 * and D14). The answer carries no `Access-Control-Allow-Origin`, so the browser refuses the actual
 * request; nothing about the origin is disclosed. Only a preflight is refused this way: an actual
 * request from such an origin is served without CORS headers, because the origin is not authority.
 */
export const API_CORS_ORIGIN_NOT_ALLOWED = defineError({
  code: 'API_CORS_ORIGIN_NOT_ALLOWED',
  category: 'POLICY',
  status: 403,
  retryable: false,
  message: 'This origin may not call the API from a browser.',
  owner: 'FIX-SEC-002',
});

/**
 * A preflight from an allowed origin asked for a method the path does not accept or a request header
 * the API does not read (FIX-SEC-002, decisions D9 and D14); `details.reason` is `method` or `headers`.
 * The answer carries no `Access-Control-Allow-Origin`.
 */
export const API_CORS_PREFLIGHT_REFUSED = defineError({
  code: 'API_CORS_PREFLIGHT_REFUSED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The cross-origin request this preflight describes is not allowed.',
  owner: 'FIX-SEC-002',
});

/**
 * The request carries a verified identity that no Fixora user maps yet, on a route that needs a
 * registered user (FIX-ID-002, decision D4). Refused before the idempotency key or the body is read
 * and before anything is written; the client registers first (`POST /api/v1/registrations`). No
 * details: the identity is never echoed.
 */
export const API_ACTOR_NOT_REGISTERED = defineError({
  code: 'API_ACTOR_NOT_REGISTERED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This account is not registered.',
  owner: 'FIX-ID-002',
});

/** Every error definition this deployable owns, for a catalog composition. */
export const API_ERRORS = Object.freeze([
  API_ROUTE_NOT_FOUND,
  API_METHOD_NOT_ALLOWED,
  API_UNSUPPORTED_MEDIA_TYPE,
  API_BODY_TOO_LARGE,
  API_BODY_INVALID_JSON,
  API_REQUEST_TIMEOUT,
  API_STREAM_CAPACITY,
  API_NOT_READY,
  API_CORS_ORIGIN_NOT_ALLOWED,
  API_CORS_PREFLIGHT_REFUSED,
  API_ACTOR_NOT_REGISTERED,
] as const);
