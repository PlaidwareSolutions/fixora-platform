import { type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type HealthCheck, type Logger, evaluateReadiness } from '@fixora/platform-observability';

export interface WorkerHealthServerOptions {
  readonly port: number;
  /** The address to accept on: every address when absent, as deployed; a test names `127.0.0.1`. */
  readonly host?: string;
  readonly checkTimeoutMs: number;
  /** Whether the dispatch loop is running: liveness. */
  readonly alive: () => boolean;
  /** The readiness checks: the database and Redis. */
  readonly checks: readonly HealthCheck[];
  readonly logger: Logger;
}

export interface WorkerHealthServer {
  readonly port: number;
  close(): Promise<void>;
}

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

/**
 * The private health listener of `fixora-worker` (FIX-OBS-001, decision D6): `GET /health/live` is
 * 200 while the dispatch loop runs and 503 once it has stopped; `GET /health/ready` is 200 when the
 * database and Redis answer within the bound, 503 otherwise, naming each check and its outcome and
 * nothing else. Every other request is 404. It never logs a probe that succeeds.
 */
export async function startWorkerHealthServer(
  options: WorkerHealthServerOptions,
): Promise<WorkerHealthServer> {
  const { alive, checks, checkTimeoutMs, logger } = options;
  const write = (response: ServerResponse, status: number, body: object): void => {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      ...HEADERS,
      'content-length': String(Buffer.byteLength(payload)),
    });
    response.end(payload);
  };
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0];
    // HEAD is answered as GET, as the API answers it; Node sends no body for it
    if (
      (request.method !== 'GET' && request.method !== 'HEAD') ||
      (path !== '/health/live' && path !== '/health/ready')
    ) {
      write(response, 404, { status: 'not_found' });
      return;
    }
    if (path === '/health/live') {
      write(response, alive() ? 200 : 503, { status: alive() ? 'alive' : 'stopped' });
      return;
    }
    evaluateReadiness(checks, { timeoutMs: checkTimeoutMs }).then(
      (report) => {
        if (!report.ready)
          logger.warn('worker not ready', {
            checks: report.checks.map((c) => `${c.name}:${c.status}`).join(','),
          });
        write(response, report.ready ? 200 : 503, {
          status: report.ready ? 'ready' : 'not_ready',
          checks: report.checks,
        });
      },
      (error: unknown) => {
        logger.error('worker readiness evaluation failed', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
        write(response, 503, { status: 'not_ready' });
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    const { port, host } = options;
    server.listen({ port, ...(host === undefined ? {} : { host }) }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
