import type { ServerResponse } from 'node:http';

import { type ErrorResponse, toErrorResponse } from '@fixora/platform-errors';
import { type RequestContext, correlationHeaders } from '@fixora/platform-observability';

import type { ApiResponse } from './router.js';

export const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

/**
 * Headers on every response of this API: the echoed correlation pair (API & Contract Specification
 * section 4) and `Cache-Control: no-store`, because a transactional API answer is never a cacheable
 * document (API & Contract Specification section 28; Architecture Constitution section 16 keeps
 * caches derived and non-authoritative; decision D3 as amended in review).
 */
function baseHeaders(context: RequestContext): Record<string, string> {
  return { ...correlationHeaders(context), 'cache-control': 'no-store' };
}

/** Writes once; a response that was already started or ended is left alone. */
function writeJson(
  response: ServerResponse,
  status: number,
  headers: Record<string, string>,
  payload: Buffer,
): void {
  if (response.headersSent || response.writableEnded) return;
  response.writeHead(status, {
    ...headers,
    'content-type': JSON_CONTENT_TYPE,
    'content-length': String(payload.length),
  });
  response.end(payload); // Node sends no body for a HEAD request and keeps the content-length
}

/**
 * Writes the standard error envelope for any thrown value (API & Contract Specification section 6)
 * with the taxonomy status and the echoed headers, and returns the translation for the log. The
 * context comes from the request; `toErrorResponse` never invents an identifier. `extraHeaders` are
 * the request's CORS headers and, on a rate-limit refusal, `Retry-After` (FIX-SEC-002, decision D9),
 * so a browser can read the error it was refused with.
 */
export function writeFailure(
  response: ServerResponse,
  context: RequestContext,
  thrown: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): ErrorResponse {
  const translated = toErrorResponse(thrown, context);
  let payload: Buffer;
  try {
    payload = Buffer.from(JSON.stringify(translated.body), 'utf8');
  } catch (serialisation) {
    // details that cannot be serialised are a programming error of the thrower; the client gets the fallback
    return writeFailure(response, context, serialisation, extraHeaders);
  }
  writeJson(response, translated.status, { ...baseHeaders(context), ...extraHeaders }, payload);
  return translated;
}

/**
 * Writes the single-resource success envelope `{ data, meta }` (API & Contract Specification
 * section 5), or an empty 204, with the echoed headers; returns the status written. A `data` value
 * that cannot be serialised is a programming error of the handler: nothing is written and the
 * serialisation error is thrown, so the pipeline answers with the standard unexpected failure and
 * logs it as one.
 */
export function writeSuccess(
  response: ServerResponse,
  context: RequestContext,
  result: ApiResponse,
  extraHeaders: Readonly<Record<string, string>> = {},
): number {
  if (result.status === 204) {
    if (!response.headersSent && !response.writableEnded) {
      response.writeHead(204, { ...baseHeaders(context), ...extraHeaders });
      response.end();
    }
    return 204;
  }
  const status = result.status ?? 200;
  const envelope = {
    data: result.data,
    meta: { request_id: context.request_id, correlation_id: context.correlation_id },
  };
  const payload = Buffer.from(JSON.stringify(envelope), 'utf8'); // throws before anything is written
  writeJson(response, status, { ...baseHeaders(context), ...extraHeaders }, payload);
  return status;
}
