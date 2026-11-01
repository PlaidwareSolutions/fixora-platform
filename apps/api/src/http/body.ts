import type { IncomingMessage } from 'node:http';

import { AppError } from '@fixora/platform-errors';

import { API_BODY_INVALID_JSON, API_BODY_TOO_LARGE, API_UNSUPPORTED_MEDIA_TYPE } from './errors.js';

const JSON_MEDIA_TYPE = 'application/json';
const UTF8 = new Set(['utf-8', 'utf8']);

/**
 * The client went away before its request was complete. Nothing can be answered, so the pipeline
 * writes no response and logs the request as abandoned rather than as a server failure.
 */
export class ClientDisconnected extends Error {
  override readonly name = 'ClientDisconnected';

  constructor() {
    super('the client closed the connection before the request was complete');
  }
}

/**
 * `application/json`, optionally with `charset=utf-8` (quoted or not, any case); an empty parameter
 * (a trailing `;`) is tolerated. Any other type, parameter or charset is refused: JSON is UTF-8
 * (RFC 8259 section 8.1) and nothing else is accepted at this boundary.
 */
export function isJsonMediaType(contentType: string): boolean {
  const [type, ...parameters] = contentType.split(';').map((part) => part.trim().toLowerCase());
  if (type !== JSON_MEDIA_TYPE) return false;
  return parameters
    .filter((parameter) => parameter !== '')
    .every((parameter) => {
      const match = /^charset="?([^"]*)"?$/.exec(parameter);
      return match !== null && UTF8.has(match[1] ?? '');
    });
}

function declaresBody(request: IncomingMessage): boolean {
  const length = request.headers['content-length'];
  if (typeof length === 'string' && /^\d+$/.test(length) && Number(length) > 0) return true;
  return request.headers['transfer-encoding'] !== undefined;
}

/** A declared length over the limit is refused before a byte is read; Node then discards the body. */
function refuseDeclaredOverLimit(request: IncomingMessage, limitBytes: number): void {
  const declared = request.headers['content-length'];
  if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > limitBytes) {
    throw tooLarge(limitBytes);
  }
}

function tooLarge(limitBytes: number): AppError {
  return new AppError(API_BODY_TOO_LARGE, { details: { limit_bytes: limitBytes } });
}

/** Node's own signal that the client went away mid-message: an `ECONNRESET` or its `aborted` error. */
function isDisconnect(error: unknown): boolean {
  return (
    error instanceof Error &&
    ((error as NodeJS.ErrnoException).code === 'ECONNRESET' || error.message === 'aborted')
  );
}

/**
 * Reads the rest of the body and discards it, as Node does for a body nobody read (`_dump`), so the
 * connection stays correctly framed for its next request (RFC 9112 section 9.3: a server reads the
 * whole body or closes). Closing instead would reset the connection before the client has read the
 * refusal; the bandwidth of a refused body is bounded by Node's request timeout. The edge limit on
 * request size is declared in the FIX-SEC-002 edge baseline as an unresolved owner decision
 * (linked to API_BODY_LIMIT_BYTES, not equal to it) and applied at Cloudflare by FIX-DEP-004.
 */
function drain(request: IncomingMessage): void {
  request.on('data', () => undefined);
  request.resume();
}

/**
 * Collects the body under the limit, enforced on the bytes received, not on what the client
 * declared. On an excess, or when the deadline aborts the read, the remainder is drained; a client
 * that disconnects is reported as `ClientDisconnected`.
 */
function collect(
  request: IncomingMessage,
  limitBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (request.destroyed || request.errored !== null) {
      reject(new ClientDisconnected());
      return;
    }
    if (request.readableEnded) {
      if (request.complete) resolve(Buffer.alloc(0));
      else reject(new ClientDisconnected());
      return;
    }
    const chunks: Buffer[] = [];
    let received = 0;
    let settled = false;
    const settle = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      request.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
      outcome();
    };
    const onData = (chunk: Buffer): void => {
      received += chunk.length;
      if (received > limitBytes) {
        settle(() => {
          drain(request);
          reject(tooLarge(limitBytes));
        });
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => {
      settle(() => {
        resolve(Buffer.concat(chunks));
      });
    };
    const onError = (error: unknown): void => {
      settle(() => {
        if (isDisconnect(error)) reject(new ClientDisconnected());
        else reject(error instanceof Error ? error : new Error('request body stream failed'));
      });
    };
    const onClose = (): void => {
      if (!request.complete) {
        settle(() => {
          reject(new ClientDisconnected());
        });
      }
    };
    const onAbort = (): void => {
      settle(() => {
        drain(request);
        const reason: unknown = signal?.reason;
        reject(reason instanceof Error ? reason : new Error('the body read was aborted'));
      });
    };
    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
    request.on('close', onClose);
    if (signal !== undefined) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Reads a JSON request body (FIX-API-001, decisions D3 and D7): the media type must be JSON; a
 * declared length over the limit is refused before a byte is read (Node then discards the body), and
 * the limit is enforced again on the bytes actually received, so a chunked or lying client cannot
 * exceed it; an empty body and a body that is not a JSON document are `API_BODY_INVALID_JSON` with
 * the reason in `details`. The parsed value is returned as `unknown`: validating its shape is the
 * handler's (and, later, FIX-API-002's schemas); `JSON.parse` keeps a `__proto__` key as a plain own
 * property, so a handler never merges a body into an object with a prototype. A client that leaves
 * mid-body is `ClientDisconnected`; a failure of the stream itself is not an API error and surfaces
 * as an unexpected failure.
 */
export async function readJsonBody(
  request: IncomingMessage,
  limitBytes: number,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 1) {
    throw new TypeError('readJsonBody: limitBytes must be a positive integer');
  }
  const contentType = request.headers['content-type'];
  if (!declaresBody(request)) {
    if (contentType !== undefined && !isJsonMediaType(contentType)) {
      throw new AppError(API_UNSUPPORTED_MEDIA_TYPE);
    }
    throw new AppError(API_BODY_INVALID_JSON, { details: { reason: 'empty' } });
  }
  if (contentType === undefined || !isJsonMediaType(contentType)) {
    throw new AppError(API_UNSUPPORTED_MEDIA_TYPE);
  }
  refuseDeclaredOverLimit(request, limitBytes);
  const text = (await collect(request, limitBytes, signal)).toString('utf8');
  if (text.trim() === '')
    throw new AppError(API_BODY_INVALID_JSON, { details: { reason: 'empty' } });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(API_BODY_INVALID_JSON, { details: { reason: 'malformed' } });
  }
}

/**
 * Reads a webhook's body as the exact bytes sent (FIX-API-005, decision D4): any media type, because
 * a provider signs the bytes, not a parsed document; the same limit as a JSON body, refused before a
 * byte is read when the declared length exceeds it and enforced again on the bytes received. An empty
 * body is returned empty: whether it is a valid delivery is the verifier's decision.
 */
export async function readRawBody(
  request: IncomingMessage,
  limitBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 1) {
    throw new TypeError('readRawBody: limitBytes must be a positive integer');
  }
  if (!declaresBody(request)) return Buffer.alloc(0);
  refuseDeclaredOverLimit(request, limitBytes);
  return collect(request, limitBytes, signal);
}
