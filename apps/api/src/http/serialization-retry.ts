import { isWaitLimitFailure } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';

/**
 * The bounded retry of an idempotent route's whole unit of work (FIX-FUL-002 plan section 5.4; lead
 * ruling 2026-11-10). PostgreSQL rolled the transaction back for a concurrency reason (serialization
 * failure or deadlock), which `@fixora/platform-database` surfaces as `DATABASE_SERIALIZATION_FAILURE`
 * and deliberately does not retry itself. The route opts in with `serializationRetries`; each retry
 * calls `work` again, which opens a FRESH transaction (the idempotency record, the policy and port
 * reads and every write run again from the start; the rolled-back attempt left nothing behind).
 *
 * A lock that was not free in time has the same code and is NOT retried here (G-COM-005-62): the same wait
 * would begin again, and the caller's ten seconds would pass. The caller may ask again.
 *
 * ONLY that one code is retried. A `VERSION_CONFLICT` is the client's to resolve; a
 * `DATABASE_COMMIT_UNKNOWN` is never retried automatically (the commit may have succeeded: a retry
 * could duplicate the effect; Architecture Constitution section 23); every other failure propagates.
 * The bound is `MAX_SERIALIZATION_RETRIES` and a route cannot raise it.
 */
export const SERIALIZATION_FAILURE_CODE = 'DATABASE_SERIALIZATION_FAILURE';
export const MAX_SERIALIZATION_RETRIES = 2;

export const isSerializationFailure = (error: unknown): boolean =>
  isAppError(error) && error.code === SERIALIZATION_FAILURE_CODE && !isWaitLimitFailure(error);

export async function retryOnSerializationFailure<T>(
  retries: number,
  work: (attempt: number) => Promise<T>,
): Promise<T> {
  if (!Number.isInteger(retries) || retries < 0 || retries > MAX_SERIALIZATION_RETRIES) {
    throw new TypeError(
      `retryOnSerializationFailure: retries must be an integer from 0 to ${String(MAX_SERIALIZATION_RETRIES)}`,
    );
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work(attempt);
    } catch (error) {
      if (attempt >= retries || !isSerializationFailure(error)) throw error;
    }
  }
}
