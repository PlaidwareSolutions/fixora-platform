import { createHash } from 'node:crypto';

/**
 * The migration lock (FIX-DATA-002 approved decision S-7): one session-level PostgreSQL advisory
 * lock, taken with `pg_try_advisory_lock(k1, k2)` on the single connection a migration run uses
 * for everything and released with `pg_advisory_unlock` in a `finally`. Session level means the
 * server releases it by itself when the session ends, so a crashed runner never leaves a stale
 * lock and no timeout has to be invented (finding D11). Try-lock, never wait: a second runner
 * fails at once with `DATABASE_MIGRATION_LOCKED`; whether to run again is the caller's decision.
 *
 * The two `int4` keys are derived, not chosen: the first eight bytes of the SHA-256 digest of the
 * documented namespace below, read as two big-endian signed 32-bit integers. The derivation is
 * pinned by a unit test. The two-key form keeps Fixora out of the single-key space other tools use.
 */
export const MIGRATION_LOCK_NAMESPACE = 'fixora.platform.schema_versions';

export type AdvisoryLockKeys = readonly [number, number];

export function advisoryLockKeys(namespace: string = MIGRATION_LOCK_NAMESPACE): AdvisoryLockKeys {
  if (typeof namespace !== 'string' || namespace === '') {
    throw new TypeError('advisoryLockKeys: namespace must be a non-empty string');
  }
  const digest = createHash('sha256').update(namespace, 'utf8').digest();
  return Object.freeze([digest.readInt32BE(0), digest.readInt32BE(4)] as const);
}

/** Returns one row `{ locked: boolean }`; `false` when another session holds the lock. */
export const LOCK_SQL = 'SELECT pg_try_advisory_lock($1, $2) AS locked';

/** Returns one row `{ unlocked: boolean }`; `false` when this session did not hold the lock. */
export const UNLOCK_SQL = 'SELECT pg_advisory_unlock($1, $2) AS unlocked';
