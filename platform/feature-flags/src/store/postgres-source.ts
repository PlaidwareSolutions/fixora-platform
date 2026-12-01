import type { Database } from '@fixora/platform-database';

import type { FlagCatalog } from '../catalog.js';
import type { FlagSource } from '../source.js';
import type { FlagState } from '../state.js';
import { flagStore } from './repository.js';

/**
 * The PostgreSQL `FlagSource` (FIX-PLAT-010 D-4; Initial Deployment Specification section 38:
 * "PostgreSQL with cached reads"). It answers the current (highest) version of a declared flag as
 * `{ flag, version, rules }`, the version as its decimal text, or `undefined` when the flag has no
 * state or no package declares it (an undeclared key is never read). Each answer is kept for
 * `cacheTtlMs` in this process only: a cache is never authority, and a change approved elsewhere
 * reaches this process within that time. A failed read is never cached and never answered from an
 * expired entry: it throws, so `resolveFlag` answers off with `source-unavailable` (FIX-PLAT-007
 * D-4). Concurrent lookups of one flag share one read.
 */

/**
 * How long a read is kept: an implementation bound (FIX-PLAT-010 D-4), not a product value. A
 * shorter time costs one indexed read per flag per process more often; a longer one delays an
 * approved change, never a refusal (an unreadable store is off at once once the entry expires).
 */
export const FLAG_CACHE_TTL_MS = 30_000;

export const POSTGRES_FLAG_SOURCE_NAME = 'postgresql';

export interface PostgresFlagSourceOptions {
  /** The pool the reads run on: the decision pool, never a request transaction (ADR-0011 P1). */
  readonly database: Database;
  readonly catalog: FlagCatalog;
  /** `FLAG_CACHE_TTL_MS` by default; 0 reads the store on every lookup. */
  readonly cacheTtlMs?: number;
  /** The cache clock in milliseconds; `Date.now` by default. Injected for tests. */
  readonly now?: () => number;
}

interface Entry {
  readonly state: FlagState | undefined;
  readonly expiresAt: number;
}

export function createPostgresFlagSource(options: PostgresFlagSourceOptions): FlagSource {
  const { database, catalog } = options;
  const ttl = options.cacheTtlMs ?? FLAG_CACHE_TTL_MS;
  if (!Number.isInteger(ttl) || ttl < 0) {
    throw new TypeError('createPostgresFlagSource: cacheTtlMs must be a non-negative integer');
  }
  const now = options.now ?? Date.now;
  const cache = new Map<string, Entry>();
  const pending = new Map<string, Promise<FlagState | undefined>>();

  async function read(flag: string): Promise<FlagState | undefined> {
    const stored = await database.transaction((tx) => flagStore.currentState(tx, flag));
    return stored === undefined
      ? undefined
      : Object.freeze({ flag, version: String(stored.version), rules: stored.rules });
  }

  return Object.freeze({
    name: POSTGRES_FLAG_SOURCE_NAME,
    flagState(flag: string): Promise<FlagState | undefined> {
      if (!catalog.has(flag)) return Promise.resolve(undefined);
      const entry = cache.get(flag);
      if (entry !== undefined && now() < entry.expiresAt) return Promise.resolve(entry.state);
      cache.delete(flag);
      const inflight = pending.get(flag);
      if (inflight !== undefined) return inflight;
      const lookup = read(flag)
        .then((state) => {
          if (ttl > 0) cache.set(flag, { state, expiresAt: now() + ttl });
          return state;
        })
        .finally(() => {
          pending.delete(flag);
        });
      pending.set(flag, lookup);
      return lookup;
    },
  });
}
