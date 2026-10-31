import { randomUUID } from 'node:crypto';

import type { AppEnvironment } from '@fixora/platform-config';

import { assertEnvironment, assertKeySegment, redisKey } from './keys.js';
import { type RedisStore, assertTtl, isRedisStore } from './store.js';

export interface LockOptions {
  readonly environment: AppEnvironment;
  /** What is being coordinated, as a key segment, for example `maintenance-recalculation`. */
  readonly entity: string;
  /** How long a lease lasts if its holder never releases it; there is no default. */
  readonly leaseMs: number;
  /** The holder token source; `randomUUID` by default. Tokens must be unique per acquisition: two holders with equal tokens could release each other. */
  readonly generateToken?: () => string;
}

export type LockAttempt =
  | {
      readonly acquired: true;
      readonly token: string;
      /** Removes the lease only while this holder still owns it; `false` when it had expired or was taken over. */
      release(): Promise<boolean>;
    }
  | { readonly acquired: false };

/**
 * A single-instance lease lock for coordination only (Initial Deployment Specification section 15,
 * "distributed locks"; Data Architecture section 19). It is NOT a correctness mechanism
 * (Constitution section 10 item 6): a lease expires on its own, a holder that outlives its lease no
 * longer holds anything, and the invariant a step protects must still be enforced by the database
 * (uniqueness, expected version, a transaction). The lock is acquired with `SET NX PX` and released
 * by an atomic compare-and-delete on the holder's token, so a foreign release is a no-op.
 */
export interface Lock {
  acquire(id: string): Promise<LockAttempt>;
  keyFor(id: string): string;
}

const NOT_ACQUIRED: LockAttempt = Object.freeze({ acquired: false });

export function createLock(store: RedisStore, options: LockOptions): Lock {
  if (!isRedisStore(store)) throw new TypeError('createLock: store must be a RedisStore');
  assertTtl(options.leaseMs, 'createLock');
  if (options.generateToken !== undefined && typeof options.generateToken !== 'function') {
    throw new TypeError('createLock: generateToken must be a function returning a string');
  }
  assertEnvironment(options.environment, 'createLock');
  assertKeySegment(options.entity, 'entity', 'createLock');
  const { environment, entity, leaseMs } = options;
  const generateToken = options.generateToken ?? randomUUID;
  const keyFor = (id: string): string => redisKey(environment, { purpose: 'lock', entity, id });
  const lock: Lock = {
    keyFor,
    async acquire(id) {
      const key = keyFor(id);
      const token = generateToken();
      if (typeof token !== 'string' || token === '') {
        throw new TypeError('lock.acquire: generateToken() must return a non-empty string');
      }
      const acquired = await store.setWithTtl(key, token, leaseMs, { onlyIfAbsent: true });
      if (!acquired) return NOT_ACQUIRED;
      const lease: LockAttempt = {
        acquired: true,
        token,
        release: () => store.deleteIfValue(key, token),
      };
      return Object.freeze(lease);
    },
  };
  return Object.freeze(lock);
}
