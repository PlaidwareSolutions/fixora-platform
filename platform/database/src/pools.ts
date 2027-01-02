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

/**
 * How long a transaction waits for one lock, in milliseconds, before PostgreSQL ends the wait and the
 * transaction rolls back (G-COM-005-62): `lock_timeout`, set for each transaction where it is opened. It
 * limits the wait for each lock on its own and never how long a statement or a transaction works, so a
 * long but healthy job is not cut. Technical settings, as above.
 *
 * - `API`: locks are held for milliseconds, and the answer is due after ten seconds.
 * - `JOB`: the regular jobs and the AI worker, where nobody waits. The same as the consumers' own limit.
 * - `DECISION`: every decision pool. Its callers hold a connection and locks of their own meanwhile.
 * - `OUTSIDE`: one transaction that records what already happened outside (a provider's answer or its
 *   report, a paid reading), in the API too: what is known must not be lost to a short wait.
 */
export const LOCK_WAIT_MS = Object.freeze({
  API: 3_000,
  JOB: 30_000,
  DECISION: 3_000,
  OUTSIDE: 30_000,
});

/**
 * The option of `transaction` for a step after something already happened outside: an answer that came, a
 * report that was sent, a reading that was paid for. Never for a step that only might send.
 */
export const AFTER_OUTSIDE = Object.freeze({ lockWaitMs: LOCK_WAIT_MS.OUTSIDE });

/** A limit in milliseconds, or `'none'` in words: only a test or a tool has none. */
export type LockWait = number | 'none';

export function assertLockWait(value: unknown, name: string): LockWait {
  if (value === 'none') return value;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > LOCK_WAIT_MS.OUTSIDE
  ) {
    throw new TypeError(
      `${name} must be 'none' or an integer from 1 to ${String(LOCK_WAIT_MS.OUTSIDE)}`,
    );
  }
  return value;
}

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
