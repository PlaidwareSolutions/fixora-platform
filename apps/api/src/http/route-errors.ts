import {
  AUTH_AUTHORIZER_UNAVAILABLE,
  AUTH_CREDENTIAL_EXPIRED,
  AUTH_CREDENTIAL_INVALID,
  AUTH_FORBIDDEN,
  AUTH_MULTI_FACTOR_REQUIRED,
  AUTH_PROVIDER_UNAVAILABLE,
  AUTH_RECENT_SIGN_IN_REQUIRED,
  AUTH_REQUIRED,
  AUTH_SESSION_TOO_OLD,
} from '@fixora/platform-auth';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  DATABASE_UNAVAILABLE,
  EXPECTED_VERSION_INVALID,
  EXPECTED_VERSION_REQUIRED,
} from '@fixora/platform-database';
import { type ErrorDefinition, INTERNAL_UNEXPECTED } from '@fixora/platform-errors';
import {
  IDEMPOTENCY_ERRORS,
  IDEMPOTENCY_KEY_INVALID,
  IDEMPOTENCY_KEY_REQUIRED,
  IDEMPOTENCY_REQUEST_IN_PROGRESS,
} from '@fixora/platform-idempotency';
import { RATE_LIMITED, RATE_LIMIT_UNAVAILABLE } from '@fixora/platform-security';

import {
  API_ACTOR_NOT_REGISTERED,
  API_BODY_INVALID_JSON,
  API_BODY_TOO_LARGE,
  API_REQUEST_TIMEOUT,
  API_ROUTE_NOT_FOUND,
  API_STREAM_CAPACITY,
  API_UNSUPPORTED_MEDIA_TYPE,
} from './errors.js';
import type { RouteDefinition } from './router.js';

/**
 * The stable codes the request pipeline itself can answer for a route, from its declarations alone
 * (FIX-ID-002 decision D13): what the published error catalog of an operation lists besides the
 * codes its handler declares in `errors`. Path-level answers that belong to no operation (an
 * unknown route, a method the path does not accept, a refused CORS preflight) are not included.
 *
 * - every route: an unexpected failure (500) and the request deadline (503);
 * - `authenticated`: the bearer authentication codes, and the actor step's (FIX-ID-002 D4): the
 *   composed resolver reads the database in a transaction of its own, so every code a
 *   `Database.transaction` can reject with (`DATABASE_UNAVAILABLE`, `DATABASE_STATEMENT_FAILED`,
 *   for example a statement timeout, `DATABASE_SERIALIZATION_FAILURE` and
 *   `DATABASE_COMMIT_UNKNOWN`, which a read transaction's COMMIT can also answer), and
 *   `API_ACTOR_NOT_REGISTERED` unless `access.allowUnregistered`;
 * - `access` (ADR-0011 S5) or a stream: the authorisation codes, which include
 *   `AUTH_MULTI_FACTOR_REQUIRED` and `AUTH_SESSION_TOO_OLD` since the staff strength follows the
 *   allowing grant on every route (ADR-0014 note of 2026-11-09, FIX-SEC-004 H-S1);
 *   `access.recentAuthentication` (ADR-0014 decision 2) adds `AUTH_RECENT_SIGN_IN_REQUIRED`,
 *   `access.requiredFactors` (decision 3) and `access.sessionAge` (its amendment of 2026-11-07)
 *   keep those two for the route's own rule;
 * - a JSON body: its media type, size and syntax codes;
 * - `idempotency: 'required'` (FIX-API-003): the key codes and the request transaction's codes;
 * - `idempotency: 'exclusive'` (FIX-DIAG-013): the key codes except the reused one, nothing being
 *   remembered to compare a second request with;
 * - `concurrency: 'expected-version'` (FIX-API-004): the version field's codes (the conflict itself
 *   is the handler's, so the route declares `VERSION_CONFLICT` in its `errors`);
 * - a bound rate limit (FIX-SEC-002): its two codes;
 * - a stream (FIX-API-006): the capacity and the unknown-resource codes.
 *
 * Returned in code-point order, each code once.
 */
export function pipelineErrors(route: RouteDefinition): readonly ErrorDefinition[] {
  const errors: ErrorDefinition[] = [INTERNAL_UNEXPECTED, API_REQUEST_TIMEOUT];
  if (route.auth === 'authenticated') {
    errors.push(
      AUTH_REQUIRED,
      AUTH_CREDENTIAL_INVALID,
      AUTH_CREDENTIAL_EXPIRED,
      AUTH_PROVIDER_UNAVAILABLE,
      DATABASE_UNAVAILABLE,
      DATABASE_STATEMENT_FAILED,
      DATABASE_SERIALIZATION_FAILURE,
      DATABASE_COMMIT_UNKNOWN,
    );
    if (route.access?.allowUnregistered !== true) errors.push(API_ACTOR_NOT_REGISTERED);
  }
  if (route.access !== undefined || route.stream !== undefined) {
    // AUTH_MULTI_FACTOR_REQUIRED and AUTH_SESSION_TOO_OLD: whatever the route declares, an allow made
    // through a staff grant is held to the staff factors and session (ADR-0014 note of 2026-11-09)
    errors.push(
      AUTH_FORBIDDEN,
      AUTH_AUTHORIZER_UNAVAILABLE,
      AUTH_MULTI_FACTOR_REQUIRED,
      AUTH_SESSION_TOO_OLD,
    );
  }
  if (
    route.access?.recentAuthentication === true ||
    route.access?.recentAuthenticationWhen !== undefined
  ) {
    errors.push(AUTH_RECENT_SIGN_IN_REQUIRED);
  }
  if (route.access?.requiredFactors !== undefined) errors.push(AUTH_MULTI_FACTOR_REQUIRED);
  if (route.access?.sessionAge !== undefined) errors.push(AUTH_SESSION_TOO_OLD);
  if (route.body === 'json') {
    errors.push(API_UNSUPPORTED_MEDIA_TYPE, API_BODY_TOO_LARGE, API_BODY_INVALID_JSON);
  }
  if (route.idempotency === 'required') {
    errors.push(
      ...IDEMPOTENCY_ERRORS,
      DATABASE_UNAVAILABLE,
      DATABASE_STATEMENT_FAILED,
      DATABASE_SERIALIZATION_FAILURE,
      DATABASE_COMMIT_UNKNOWN,
    );
  }
  if (route.idempotency === 'exclusive') {
    // the two short transactions that take and give back the key can answer the actor step's codes
    errors.push(IDEMPOTENCY_KEY_REQUIRED, IDEMPOTENCY_KEY_INVALID, IDEMPOTENCY_REQUEST_IN_PROGRESS);
  }
  if (route.concurrency === 'expected-version') {
    errors.push(EXPECTED_VERSION_REQUIRED, EXPECTED_VERSION_INVALID);
  }
  if (route.rateLimit !== undefined) errors.push(RATE_LIMITED, RATE_LIMIT_UNAVAILABLE);
  if (route.stream !== undefined) errors.push(API_STREAM_CAPACITY, API_ROUTE_NOT_FOUND);
  const byCode = new Map<string, ErrorDefinition>();
  for (const definition of errors) byCode.set(definition.code, definition);
  return Object.freeze(
    [...byCode.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
  );
}

/**
 * Every code an operation can answer: the pipeline's for its declarations plus the codes its
 * handler declares (`RouteInput.errors`), in code-point order, each once. The API contract test
 * holds it equal to the operation's `x-fixora-error-codes`.
 */
export function routeErrorCodes(route: RouteDefinition): readonly string[] {
  return Object.freeze(
    [
      ...new Set([
        ...pipelineErrors(route).map((definition) => definition.code),
        ...route.errors.map((definition) => definition.code),
      ]),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}
