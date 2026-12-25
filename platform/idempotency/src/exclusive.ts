import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { IDEMPOTENCY_REQUEST_IN_PROGRESS } from './http-errors.js';
import { type IdempotencyActor, actorScope, httpOperation, isIdempotencyKey } from './http.js';
import { RELEASE_RUNNING_KEY_SQL, TAKE_RUNNING_KEY_SQL } from './sql.js';

/** The longest lease: a key left by a stopped process is never held longer (technical, not policy). */
export const MAX_LEASE_MS = 600_000;

export interface RunExclusiveInput {
  readonly operationId: string;
  /** The client's key, already checked with `requireIdempotencyKey`. */
  readonly key: string;
  readonly actor: IdempotencyActor;
  /** Longer than the work can run; only a process that stopped leaves a key to its lease. */
  readonly leaseMs: number;
}

/**
 * Runs `work` unless a request with the same caller and key is running now, which is refused with
 * `IDEMPOTENCY_REQUEST_IN_PROGRESS` (FIX-DIAG-013, O-3). It is not `runIdempotent`: nothing is
 * replayed and no answer or fingerprint is stored, so a repeat after the first has finished runs
 * again. For an operation that calls a provider and whose answer must not be kept.
 *
 * Two short transactions of its own: no connection is held while `work` runs. A failed release never
 * changes the outcome; the lease ends it. The row is in the `http:` namespace, so the erasure of a
 * person and the expiry job cover one a stopped process left behind.
 */
export async function runExclusive<T>(
  database: Pick<Database, 'transaction'>,
  input: RunExclusiveInput,
  work: () => Promise<T>,
): Promise<T> {
  if (!isIdempotencyKey(input.key)) {
    throw new TypeError('runExclusive: input.key must be a key accepted by requireIdempotencyKey');
  }
  if (!Number.isSafeInteger(input.leaseMs) || input.leaseMs < 1 || input.leaseMs > MAX_LEASE_MS) {
    throw new TypeError(
      `runExclusive: leaseMs must be an integer from 1 to ${String(MAX_LEASE_MS)}`,
    );
  }
  const operation = httpOperation(input.operationId);
  const scopedKey = `${actorScope(input.actor)}:${input.key}`;
  const taken = await database.transaction((tx) =>
    tx.query<{ lease: string }>(TAKE_RUNNING_KEY_SQL, [
      operation,
      scopedKey,
      `${input.actor.provider}:${input.actor.subject}`,
      input.leaseMs,
    ]),
  );
  const lease = taken.rows[0]?.lease;
  if (lease === undefined) throw new AppError(IDEMPOTENCY_REQUEST_IN_PROGRESS);
  try {
    return await work();
  } finally {
    await database
      .transaction((tx) => tx.query(RELEASE_RUNNING_KEY_SQL, [operation, scopedKey, lease]))
      .catch(() => undefined);
  }
}
