import { AppError } from '@fixora/platform-errors';
import { type HealthCheck, evaluateReadiness } from '@fixora/platform-observability';

import { API_NOT_READY } from '../http/errors.js';
import { type RouteDefinition, defineRoute } from '../http/router.js';

export interface HealthRoutesOptions {
  /** The readiness checks of the API: the database and its approved schemas. */
  readonly checks: readonly HealthCheck[];
  /** The bound on the readiness checks, shorter than the request deadline (D4). */
  readonly checkTimeoutMs: number;
  /** True once shutdown has begun: readiness then fails so traffic drains (D3). */
  readonly draining: () => boolean;
}

/** The check that fails once shutdown has begun. */
const SHUTDOWN_CHECK = 'shutdown';

/**
 * `GET /health/live` and `GET /health/ready` (FIX-OBS-001, decisions D2 to D5; Initial Deployment
 * Specification section 49). Liveness touches no dependency: the process answering is the answer.
 * Readiness runs the database checks and the shutdown check under the bound; not ready is
 * `API_NOT_READY` (503, retryable) with each check's outcome in `details.checks`. Both are anonymous
 * and disclose no version, environment, host or driver message, only check names and outcomes, and
 * both are probes: their success is logged at debug.
 */
export function healthRoutes(options: HealthRoutesOptions): RouteDefinition[] {
  const { checks, checkTimeoutMs, draining } = options;
  const shutdown: HealthCheck = {
    name: SHUTDOWN_CHECK,
    run: () => (draining() ? Promise.reject(new Error('shutting down')) : Promise.resolve()),
  };
  const all = Object.freeze([...checks, shutdown]);
  const alive = Object.freeze({ status: 'alive' });
  return [
    defineRoute({
      method: 'GET',
      path: '/health/live',
      operationId: 'getHealthLive',
      auth: 'anonymous',
      probe: true,
      handle: () => Promise.resolve({ data: alive }),
    }),
    defineRoute({
      method: 'GET',
      path: '/health/ready',
      operationId: 'getHealthReady',
      auth: 'anonymous',
      probe: true,
      handle: async () => {
        const report = await evaluateReadiness(all, { timeoutMs: checkTimeoutMs });
        const checksBody = report.checks.map((check) => ({ ...check }));
        if (!report.ready) throw new AppError(API_NOT_READY, { details: { checks: checksBody } });
        return { data: { status: 'ready', checks: checksBody } };
      },
    }),
  ];
}
