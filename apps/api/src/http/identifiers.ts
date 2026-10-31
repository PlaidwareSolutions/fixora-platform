import {
  type CreatedRequestContext,
  type InboundCorrelationHeaders,
  type RequestContext,
  type RequestIdKey,
  createRequestContext,
  readCorrelationHeaders,
} from '@fixora/platform-observability';

import type { HeaderGetter } from './headers.js';

/**
 * The one grammar an inbound request or correlation identifier must satisfy (FIX-API-001, decision
 * D3; FIX-PLAT-002 finding V8): the canonical textual form of an RFC 4122 uuid, in either case. The
 * outbox stores correlation identifiers in `uuid` columns and compares them lower-cased (FIX-EVT-002),
 * so an accepted value is lower-cased here once and travels unchanged from then on.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export interface EstablishedRequestContext {
  readonly context: RequestContext;
  /** Identifiers the client did not send (absent or blank) and the server generated. */
  readonly generated: readonly RequestIdKey[];
  /** Identifiers the client sent that were not a uuid and were replaced by a generated one. */
  readonly replaced: readonly RequestIdKey[];
}

/**
 * HTTP boundary policy for the two correlation headers: a uuid is accepted (lower-cased); anything
 * else that was sent is replaced by a generated uuid and reported as `replaced`, so the caller can
 * log the replacement by header name without ever logging the refused value; a missing or blank
 * header is generated and reported as `generated`. The mechanical part is FIX-PLAT-002's
 * `createRequestContext`; this function only decides what it is given.
 */
export function establishRequestContext(
  get: HeaderGetter,
  generateId?: () => string,
): EstablishedRequestContext {
  const sent = readCorrelationHeaders(get);
  const accepted: { request_id?: string; correlation_id?: string } = {};
  const replaced: RequestIdKey[] = [];
  for (const key of ['request_id', 'correlation_id'] as const) {
    const value = sent[key];
    if (value === undefined || value.trim() === '') continue;
    if (isUuid(value)) accepted[key] = value.toLowerCase();
    else replaced.push(key);
  }
  const inbound: InboundCorrelationHeaders = accepted;
  const created: CreatedRequestContext = createRequestContext(
    inbound,
    generateId === undefined ? {} : { generateId },
  );
  // Everything createRequestContext generated that was not a replacement was genuinely absent.
  const generated = created.generated.filter((key) => !replaced.includes(key));
  return Object.freeze({
    context: created.context,
    generated: Object.freeze(generated),
    replaced: Object.freeze(replaced),
  });
}
