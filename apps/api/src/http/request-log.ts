import type { Principal } from '@fixora/platform-auth';
import type { AppError } from '@fixora/platform-errors';
import { type LogFields, type Logger, describeError } from '@fixora/platform-observability';

import type { ClientFields } from './client-headers.js';
import type { RouteDefinition } from './router.js';

/** The request path is logged only when no route matched, and never beyond this many characters. */
const MAX_LOGGED_PATH_LENGTH = 128;

export interface RequestLogInput {
  readonly method: string;
  /** The matched route; absent when none matched. */
  readonly route: RouteDefinition | undefined;
  /** The request path without its query string. */
  readonly path: string;
  readonly status: number;
  readonly durationMs: number;
  /** The principal once authentication ran; absent when the request failed before or during it. */
  readonly principal: Principal | undefined;
  readonly client: ClientFields;
  /** The translated failure, when the request failed. */
  readonly error: AppError | undefined;
  /** True when the client went away before the response was delivered. */
  readonly clientDisconnected: boolean;
}

/**
 * The fields of the one request log line (FIX-API-001, decision D3; API & Contract Specification
 * section 29 and Initial Deployment Specification section 46; FIX-PLAT-002 finding V7). The request
 * and correlation identifiers come from the ambient context the logger merges in, so they are not
 * repeated here. The route pattern is logged, never the raw path with its identifiers, except that an
 * unmatched request logs its path, bounded, so a misrouted client can be diagnosed. The verified
 * identity is logged as integration metadata (`auth_provider`, `auth_subject`); `actor_id`, the
 * internal identifier, arrives when the Customer & Identity domain maps it. Never a header value
 * beyond the three client fields, never the `Authorization` header, never a body.
 */
export function requestLogFields(input: RequestLogInput): LogFields {
  const fields: Record<string, LogFields[string]> = {
    method: input.method,
    status: input.status,
    duration_ms: input.durationMs,
    ...input.client,
  };
  if (input.route === undefined) {
    fields.path = input.path.slice(0, MAX_LOGGED_PATH_LENGTH);
  } else {
    fields.operation_id = input.route.operationId;
    fields.route = input.route.path;
  }
  if (input.principal !== undefined) {
    fields.auth = input.principal.kind;
    if (input.principal.kind === 'authenticated') {
      fields.auth_provider = input.principal.identity.provider;
      fields.auth_subject = input.principal.identity.subject;
    }
  }
  if (input.clientDisconnected) fields.client_disconnected = true;
  if (input.error !== undefined) Object.assign(fields, describeError(input.error));
  return fields;
}

/**
 * One line per request. Level: an unexpected or non-retryable server failure is an error; a
 * retryable server failure (a degraded dependency, a deadline) is a warning; everything else,
 * client errors included, is information.
 */
export function logRequest(logger: Logger, input: RequestLogInput): void {
  const fields = requestLogFields(input);
  if (input.status >= 500) {
    if (input.error?.retryable === true) logger.warn('api request', fields);
    else logger.error('api request', fields);
    return;
  }
  logger.info('api request', fields);
}
