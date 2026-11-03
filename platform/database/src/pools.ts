/**
 * The two connection pools of a backend process (ADR-0011 P1 to P3; FIX-HOME-006 decision D7).
 *
 * - The **request pool** serves the API pipeline and every transaction a request or job opens. Its
 *   size is the `pg` default made explicit; its wait is unbounded, as it was before FIX-HOME-006,
 *   because the request deadline (`API_REQUEST_TIMEOUT_MS`) already bounds every request.
 * - The **decision pool** serves the cross-domain calls a caller makes while it holds a request
 *   connection: port calls and any facade read from an idempotent handler (P1). Its acquire wait is
 *   bounded, and a timeout rejects with `DATABASE_UNAVAILABLE` (503, retryable), which the calling
 *   port maps to its own retryable code (S6); the caller's transaction rolls back.
 *
 * Rationale (P3: technical settings, not business thresholds). A decision call is one short read
 * on its own connection that makes no further cross-domain call (P2), so it holds a connection for
 * milliseconds and never waits for a second one. Five connections cover half the request pool
 * calling at the same moment. Two seconds is a fifth of the 10-second request deadline of both
 * environments (`deploy/railway/*.json`), so a saturated decision pool answers the retryable code
 * long before the deadline, while staying far above a healthy read. A process holds at most 15
 * connections, so the three backend deployables stay under 50, inside PostgreSQL's default of 100.
 * These are constants, not environment variables: no operator needs to tune them yet, and making
 * them variables would amend Initial Deployment Specification section 30.
 */
export interface DatabasePoolSettings {
  /** The most connections the pool opens. */
  readonly max: number;
  /**
   * How long a caller waits for a pooled connection, in milliseconds, before the pool rejects; no
   * bound when absent.
   */
  readonly acquireTimeoutMs?: number;
}

export const REQUEST_POOL_SETTINGS: DatabasePoolSettings = Object.freeze({ max: 10 });

export const DECISION_POOL_SETTINGS: DatabasePoolSettings = Object.freeze({
  max: 5,
  acquireTimeoutMs: 2000,
});

/** A positive integer number of connections and, when present, a positive integer of milliseconds. */
export function assertPoolSettings(value: unknown): DatabasePoolSettings {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('pool must be { max, acquireTimeoutMs? }');
  }
  const { max, acquireTimeoutMs } = value as Record<string, unknown>;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 100) {
    throw new TypeError('pool.max must be an integer from 1 to 100');
  }
  if (
    acquireTimeoutMs !== undefined &&
    (typeof acquireTimeoutMs !== 'number' ||
      !Number.isInteger(acquireTimeoutMs) ||
      acquireTimeoutMs < 1 ||
      acquireTimeoutMs > 600_000)
  ) {
    throw new TypeError('pool.acquireTimeoutMs must be an integer from 1 to 600000');
  }
  return Object.freeze({
    max,
    ...(acquireTimeoutMs === undefined ? {} : { acquireTimeoutMs }),
  });
}
