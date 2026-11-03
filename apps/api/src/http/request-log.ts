import type { Principal } from '@fixora/platform-auth';
import type { AppError } from '@fixora/platform-errors';
import { type LogFields, type Logger, describeError } from '@fixora/platform-observability';

import type { ResolvedActor } from './actor.js';
import type { ClientFields } from './client-headers.js';
import type { PreflightRefusal } from './cors.js';
import type { RouteDefinition } from './router.js';
import type { StreamEndReason } from './stream.js';

export interface RequestLogInput {
  /** The method as sent (`HEAD` stays `HEAD` although the `GET` route answered). */
  readonly method: string;
  /** The matched route; absent when none matched the method. */
  readonly route: RouteDefinition | undefined;
  /** The pattern of the route whose path matched when the method did not; absent otherwise. */
  readonly pattern: string | undefined;
  /** The shape of an unmatched path (`/api/v1/*`), never the path itself; used only without a route or pattern. */
  readonly pathShape: string;
  /** The status written; 0 when nothing could be written because the client had gone. */
  readonly status: number;
  readonly durationMs: number;
  /** The principal once authentication ran; absent when the request failed before or during it. */
  readonly principal: Principal | undefined;
  /** The internal actor once the actor step ran (FIX-ID-002 D4); absent before it or when it failed. */
  readonly actor?: ResolvedActor | undefined;
  readonly client: ClientFields;
  /** The translated failure, when the request failed. */
  readonly error: AppError | undefined;
  /** True when the client went away before the response was delivered. */
  readonly clientDisconnected: boolean;
  /** On an idempotent route: whether the handler ran (`applied`) or a stored result was returned (`replayed`). */
  readonly idempotency?: 'applied' | 'replayed' | undefined;
  /** On a webhook route: a first delivery, a duplicate, or a duplicate whose body differs (FIX-API-005). */
  readonly webhook?: WebhookLogOutcome | undefined;
  /** On a status stream that opened: why it ended (FIX-API-006); `duration_ms` is then its lifetime. */
  readonly stream?: StreamEndReason | undefined;
  /** On an `/api/v1` request the cross-origin policy acted on (FIX-SEC-002, decision D17). */
  readonly cors?: CorsLogOutcome | undefined;
  /** On a rate-limited route that refused the request (FIX-SEC-002, decision D17). */
  readonly rateLimit?: RateLimitLogOutcome | undefined;
}

export type WebhookLogOutcome = 'accepted' | 'duplicate' | 'duplicate-differs';

/**
 * What the cross-origin policy did: a preflight answered or refused (with why), or an actual request
 * from an allowed origin given its CORS headers. Never the origin itself.
 */
export type CorsLogOutcome =
  'preflight-allowed' | `preflight-refused:${PreflightRefusal}` | 'applied';

/** Why a rate-limited route refused the request: over its limit, or the count could not be made. */
export type RateLimitLogOutcome = 'limited' | 'unavailable';

/**
 * The fields of the one request log line (FIX-API-001, decision D3; API & Contract Specification
 * section 29 and Initial Deployment Specification section 46; FIX-PLAT-002 finding V7). The request
 * and correlation identifiers come from the ambient context the logger merges in, so they are not
 * repeated here. A matched route logs its operation and pattern; a path that matched a route with
 * another method logs that route's pattern; an unmatched request logs only the shape of its path,
 * so no identifier or token a client put in a path ever enters the log. An authenticated request
 * logs its provider label (`auth_provider`) and the internal user it maps to (`actor_id`, FIX-ID-002
 * D4), or `actor: unregistered` when no user maps it; the provider's subject is never logged (data
 * minimisation, Architecture Constitution section 20: the internal id replaces it). Never a header
 * value beyond the three client fields, never the `Authorization` header, never a body, never an
 * `Origin`. A status of 0 means the client disconnected before anything could be written.
 */
export function requestLogFields(input: RequestLogInput): LogFields {
  const fields: Record<string, LogFields[string]> = {
    method: input.method,
    status: input.status,
    duration_ms: input.durationMs,
    ...input.client,
  };
  if (input.route !== undefined) {
    fields.operation_id = input.route.operationId;
    fields.route = input.route.path;
  } else if (input.pattern !== undefined) {
    fields.route = input.pattern;
  } else {
    fields.path = input.pathShape;
  }
  if (input.principal !== undefined) {
    fields.auth = input.principal.kind;
    if (input.principal.kind === 'authenticated') {
      fields.auth_provider = input.principal.identity.provider;
    }
  }
  if (input.actor !== undefined) {
    if (input.actor.kind === 'user') fields.actor_id = input.actor.id;
    else fields.actor = 'unregistered';
  }
  if (input.clientDisconnected) fields.client_disconnected = true;
  if (input.idempotency !== undefined) fields.idempotency = input.idempotency; // never the key or the fingerprint
  if (input.webhook !== undefined) fields.webhook = input.webhook; // never the signature, a header value or the body
  if (input.stream !== undefined) fields.stream = input.stream; // never a notice, a token or the URL
  if (input.cors !== undefined) fields.cors = input.cors; // never the origin or the requested headers
  if (input.rateLimit !== undefined) fields.rate_limit = input.rateLimit; // never the bucket key, digest or count
  if (input.error !== undefined) Object.assign(fields, describeError(input.error));
  return fields;
}

/**
 * One line per request. Level: an unexpected or non-retryable server failure is an error; a
 * retryable server failure (a degraded dependency, a deadline) is a warning; everything else,
 * client errors and abandoned requests included, is information.
 */
export function logRequest(logger: Logger, input: RequestLogInput): void {
  const fields = requestLogFields(input);
  if (input.status >= 500) {
    if (input.error?.retryable === true) logger.warn('api request', fields);
    else logger.error('api request', fields);
    return;
  }
  // a health probe repeats every few seconds: its success is debug, a failure keeps its level (D5)
  if (input.route?.probe === true && input.status < 400) logger.debug('api request', fields);
  else logger.info('api request', fields);
}
