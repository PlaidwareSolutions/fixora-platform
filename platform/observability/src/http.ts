import type { InboundCorrelationHeaders, RequestContext } from './context.js';

/**
 * The standard correlation request headers (API & Contract Specification section 4), in the
 * lower-case form Node.js exposes header names in. The same names are echoed on responses. The
 * client headers of section 4 (`X-Fixora-Client`, `X-Fixora-Client-Version`, `X-Fixora-Build-Id`)
 * are read by the request handler of FIX-API-001, which owns HTTP boundary policy.
 */
export const CORRELATION_HEADERS = Object.freeze({
  request_id: 'x-request-id',
  correlation_id: 'x-correlation-id',
} as const);

/**
 * Reads the two correlation headers through a getter, so no HTTP framework is assumed: pass
 * `(name) => request.headers[name]` or its equivalent. Mechanical: a string value is returned as
 * it is and anything else counts as absent. Feed the result to `createRequestContext`.
 */
export function readCorrelationHeaders(
  get: (name: string) => string | undefined,
): InboundCorrelationHeaders {
  const requestId: unknown = get(CORRELATION_HEADERS.request_id);
  const correlationId: unknown = get(CORRELATION_HEADERS.correlation_id);
  const inbound: { request_id?: string; correlation_id?: string } = {};
  if (typeof requestId === 'string') inbound.request_id = requestId;
  if (typeof correlationId === 'string') inbound.correlation_id = correlationId;
  return Object.freeze(inbound);
}

/** The correlation headers to write on a response, from the request's context. */
export function correlationHeaders(context: RequestContext): Readonly<Record<string, string>> {
  return Object.freeze({
    [CORRELATION_HEADERS.request_id]: context.request_id,
    [CORRELATION_HEADERS.correlation_id]: context.correlation_id,
  });
}
