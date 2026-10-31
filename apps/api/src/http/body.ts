import type { IncomingMessage } from 'node:http';

import { AppError } from '@fixora/platform-errors';

import { API_BODY_INVALID_JSON, API_BODY_TOO_LARGE, API_UNSUPPORTED_MEDIA_TYPE } from './errors.js';

const JSON_MEDIA_TYPE = 'application/json';
const UTF8 = new Set(['utf-8', 'utf8']);

/**
 * `application/json`, optionally with `charset=utf-8` (quoted or not, any case). Any other type,
 * parameter or charset is refused: JSON is UTF-8 (RFC 8259 section 8.1) and nothing else is
 * accepted at this boundary.
 */
export function isJsonMediaType(contentType: string): boolean {
  const [type, ...parameters] = contentType.split(';').map((part) => part.trim().toLowerCase());
  if (type !== JSON_MEDIA_TYPE) return false;
  return parameters.every((parameter) => {
    const match = /^charset="?([^"]*)"?$/.exec(parameter);
    return match !== null && UTF8.has(match[1] ?? '');
  });
}

function declaresBody(request: IncomingMessage): boolean {
  const length = request.headers['content-length'];
  if (typeof length === 'string' && /^\d+$/.test(length) && Number(length) > 0) return true;
  return request.headers['transfer-encoding'] !== undefined;
}

function tooLarge(limitBytes: number): AppError {
  return new AppError(API_BODY_TOO_LARGE, { details: { limit_bytes: limitBytes } });
}

/** Collects the body under the limit, enforced on the bytes received, not on what the client declared. */
function collect(request: IncomingMessage, limitBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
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
      outcome();
    };
    const onData = (chunk: Buffer): void => {
      received += chunk.length;
      if (received > limitBytes) {
        request.pause(); // stop reading; the server discards the rest after the response
        settle(() => {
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
        reject(error instanceof Error ? error : new Error('request body stream failed'));
      });
    };
    const onClose = (): void => {
      if (!request.complete) {
        settle(() => {
          reject(new Error('the client closed the connection before the body was complete'));
        });
      }
    };
    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
    request.on('close', onClose);
  });
}

/**
 * Reads a JSON request body (FIX-API-001, decisions D3 and D7): the media type must be JSON; a
 * declared length over the limit is refused before a byte is read, and the limit is enforced again
 * on the bytes actually received, so a chunked or lying client cannot exceed it; an empty body and
 * a body that is not a JSON document are `API_BODY_INVALID_JSON` with the reason in `details`. The
 * parsed value is returned as `unknown`: validating its shape is the handler's (and, later,
 * FIX-API-002's schemas). A failure of the stream itself is not an API error and surfaces as an
 * unexpected failure.
 */
export async function readJsonBody(request: IncomingMessage, limitBytes: number): Promise<unknown> {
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
  const declared = request.headers['content-length'];
  if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > limitBytes) {
    throw tooLarge(limitBytes);
  }
  const text = (await collect(request, limitBytes)).toString('utf8');
  if (text.trim() === '')
    throw new AppError(API_BODY_INVALID_JSON, { details: { reason: 'empty' } });
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(API_BODY_INVALID_JSON, { details: { reason: 'malformed' } });
  }
}
