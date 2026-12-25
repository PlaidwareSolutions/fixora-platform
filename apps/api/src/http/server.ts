import { type Server, type ServerResponse, createServer } from 'node:http';
import type { Socket } from 'node:net';

import { type PipelineDependencies, createRequestListener } from './pipeline.js';

export interface ListeningAddress {
  readonly address: string;
  readonly port: number;
}

export interface ApiServer {
  /**
   * Binds the port (0 asks for an ephemeral one) and resolves with the bound address. Without
   * `host` it accepts on every address, as the deployed process needs; a test names `127.0.0.1`,
   * because a port bound on every address can be shared with another local program that holds it on
   * `127.0.0.1`, and that program then answers the test's requests.
   */
  listen(port: number, host?: string): Promise<ListeningAddress>;
  /**
   * Stops accepting connections, closes idle ones, closes each connection as its response finishes,
   * waits up to `graceMs` for the rest, then closes them. Resolves once the server is closed; a
   * second call is a no-op.
   */
  close(graceMs: number): Promise<void>;
  /** Whether `listen` succeeded and `close` has not run. */
  readonly listening: boolean;
}

/**
 * The status line for a request Node's parser refused, as Node's own default handler chooses it: a
 * client that stalled past the headers timeout is told so (408), one whose headers exceeded the
 * size bound likewise (431), chunk extensions over the bound are too large (413), everything else is
 * a malformed request (400). These are protocol answers written before any route or envelope
 * exists, not API error responses.
 */
function statusLineFor(code: string | undefined): string {
  if (code === 'ERR_HTTP_REQUEST_TIMEOUT') return 'HTTP/1.1 408 Request Timeout\r\n';
  if (code === 'HPE_HEADER_OVERFLOW') return 'HTTP/1.1 431 Request Header Fields Too Large\r\n';
  if (code === 'HPE_CHUNK_EXTENSIONS_OVERFLOW') return 'HTTP/1.1 413 Payload Too Large\r\n';
  return 'HTTP/1.1 400 Bad Request\r\n';
}

function codeOf(error: unknown): string | undefined {
  const code: unknown = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * The `node:http` adapter (FIX-API-001, decisions D1 and D2): one server over the request pipeline,
 * with Node's own protocol bounds (headers timeout, request timeout, keep-alive timeout, maximum
 * header size) left at their defaults and the pipeline's deadline bounding everything after routing.
 * A request Node's parser refuses before any route exists is answered with the parser's own status
 * and logged with its parser code; nothing of the request is logged. An error of the listening
 * socket itself (an `accept` failure such as `EMFILE`) is logged and the server keeps serving.
 */
export function createApiServer(deps: PipelineDependencies): ApiServer {
  const listener = createRequestListener(deps);
  const server: Server = createServer(listener);
  let listening = false;
  let closing = false;
  server.on('clientError', (error: NodeJS.ErrnoException, socket: Socket) => {
    if (error.code === 'ECONNRESET' || !socket.writable) {
      socket.destroy();
      return;
    }
    deps.logger.warn('malformed http request refused', { reason: error.code ?? 'HPE_UNKNOWN' });
    socket.end(`${statusLineFor(error.code)}Connection: close\r\n\r\n`);
  });
  // Before the pipeline's own listener: it may answer at once, and a header set after an answer throws
  // outside every handler, which ends the process and every request still running.
  server.prependListener('request', (_request, response: ServerResponse) => {
    // During shutdown no connection is kept alive: a response written while closing is the last on
    // its connection, and a connection that becomes idle is closed at once, so `close` converges
    // as soon as the in-flight requests have finished rather than at the grace cutoff.
    if (closing) response.setHeader('connection', 'close');
    response.once('finish', () => {
      if (closing) server.closeIdleConnections();
    });
  });

  return {
    get listening() {
      return listening;
    },
    listen(port: number, host?: string): Promise<ListeningAddress> {
      if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
        return Promise.reject(new TypeError('listen: port must be an integer from 0 to 65535'));
      }
      if (listening)
        return Promise.reject(new TypeError('listen: the server is already listening'));
      return new Promise((resolve, reject) => {
        const onError = (error: Error): void => {
          reject(error);
        };
        server.once('error', onError);
        server.listen({ port, ...(host === undefined ? {} : { host }) }, () => {
          server.off('error', onError);
          const bound = server.address();
          if (bound === null || typeof bound === 'string') {
            server.close();
            reject(new TypeError('listen: the server did not bind a TCP address'));
            return;
          }
          server.on('error', (error: unknown) => {
            deps.logger.error('http server error', { reason: codeOf(error) ?? 'unknown' });
          });
          listening = true;
          closing = false;
          resolve(Object.freeze({ address: bound.address, port: bound.port }));
        });
      });
    },
    async close(graceMs: number): Promise<void> {
      if (!listening) return;
      listening = false;
      closing = true;
      listener.closeStreams(); // an open stream never finishes by itself; end them so close converges
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      server.closeIdleConnections();
      const cutoff = setTimeout(
        () => {
          server.closeAllConnections();
        },
        Math.max(0, graceMs),
      );
      try {
        await closed;
        // FIX-COM-006 final check m5: the webhook after-commit steps still running, within the grace
        await listener.drainAfterCommit(graceMs);
      } finally {
        clearTimeout(cutoff);
        server.removeAllListeners('error');
      }
    },
  };
}
