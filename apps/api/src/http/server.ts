import { type Server, createServer } from 'node:http';
import type { Socket } from 'node:net';

import { type PipelineDependencies, createRequestListener } from './pipeline.js';

export interface ListeningAddress {
  readonly address: string;
  readonly port: number;
}

export interface ApiServer {
  /** Binds the port (0 asks for an ephemeral one) and resolves with the bound address. */
  listen(port: number): Promise<ListeningAddress>;
  /**
   * Stops accepting connections, closes idle ones, waits up to `graceMs` for in-flight requests,
   * then closes the remaining connections. Resolves once the server is closed; a second call is a no-op.
   */
  close(graceMs: number): Promise<void>;
  /** Whether `listen` succeeded and `close` has not run. */
  readonly listening: boolean;
}

/** The status line Node's own default handler sends for a request its parser refused. */
const BAD_REQUEST = 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n';

/**
 * The `node:http` adapter (FIX-API-001, decisions D1 and D2): one server over the request pipeline,
 * with Node's own protocol timeouts (headers, request body, keep-alive) left at their defaults and
 * the pipeline's deadline bounding everything after routing. A request Node's parser refuses before
 * any route exists is answered by the parser's own 400 and logged with its parser code; nothing of
 * the request is logged.
 */
export function createApiServer(deps: PipelineDependencies): ApiServer {
  const server: Server = createServer(createRequestListener(deps));
  server.on('clientError', (error: NodeJS.ErrnoException, socket: Socket) => {
    if (error.code === 'ECONNRESET' || !socket.writable) {
      socket.destroy();
      return;
    }
    deps.logger.warn('malformed http request refused', { reason: error.code ?? 'HPE_UNKNOWN' });
    socket.end(BAD_REQUEST);
  });
  let listening = false;

  return {
    get listening() {
      return listening;
    },
    listen(port: number): Promise<ListeningAddress> {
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
        server.listen(port, () => {
          server.off('error', onError);
          const bound = server.address();
          if (bound === null || typeof bound === 'string') {
            server.close();
            reject(new TypeError('listen: the server did not bind a TCP address'));
            return;
          }
          listening = true;
          resolve(Object.freeze({ address: bound.address, port: bound.port }));
        });
      });
    },
    async close(graceMs: number): Promise<void> {
      if (!listening) return;
      listening = false;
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
      } finally {
        clearTimeout(cutoff);
      }
    },
  };
}
