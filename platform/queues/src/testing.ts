/**
 * @fixora/platform-queues/testing (FIX-DATA-005).
 *
 * An in-memory `RedisStore` with a controllable clock for unit tests of this package and of
 * anything that caches, coordinates or counts through the port: the same namespace, TTL,
 * compare-and-delete and fixed-window counter semantics as the Redis adapter, no I/O. Test-only by contract; the shared lint
 * preset refuses the import outside test files.
 */
import { AppError } from '@fixora/platform-errors';

import { REDIS_COMMAND_FAILED } from './errors.js';
import { assertRedisKey } from './keys.js';
import { type RedisStore, type SetOptions, assertTtl, assertValue } from './store.js';

/** What Redis INCR accepts: a base-10 signed 64-bit integer; the fake keeps to safe integers. */
const INTEGER_VALUE = /^-?(0|[1-9][0-9]*)$/;

export interface MemoryRedisStoreOptions {
  /** The clock, in milliseconds; `Date.now` by default. Tests pass their own to expire entries. */
  readonly now?: () => number;
}

export interface MemoryRedisStore extends RedisStore {
  /** The live (unexpired) keys, for assertions. */
  keys(): readonly string[];
  /** The remaining lifetime of a live key in milliseconds, or `null`. */
  ttlOf(key: string): number | null;
}

export function createMemoryRedisStore(options: MemoryRedisStoreOptions = {}): MemoryRedisStore {
  const now = options.now ?? Date.now;
  /** Programming errors reject, as they do through the Redis adapter, never throw synchronously. */
  const guarded = <T>(fn: () => T): Promise<T> => {
    try {
      return Promise.resolve(fn());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  let closed = false;
  const assertOpen = (where: string): void => {
    if (closed) throw new TypeError(`${where}: the store is closed; create a new one`);
  };
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  const store: MemoryRedisStore = {
    get: (key) =>
      guarded(() => {
        assertOpen('store.get');
        assertRedisKey(key, 'store.get');
        return live(key)?.value ?? null;
      }),
    setWithTtl: (key, value, ttlMs, setOptions?: SetOptions) =>
      guarded(() => {
        assertOpen('store.setWithTtl');
        assertRedisKey(key, 'store.setWithTtl');
        assertValue(value, 'store.setWithTtl');
        assertTtl(ttlMs, 'store.setWithTtl');
        if (setOptions?.onlyIfAbsent === true && live(key) !== undefined) return false;
        entries.set(key, { value, expiresAt: now() + ttlMs });
        return true;
      }),
    delete: (key) =>
      guarded(() => {
        assertOpen('store.delete');
        assertRedisKey(key, 'store.delete');
        const existed = live(key) !== undefined;
        entries.delete(key);
        return existed;
      }),
    deleteIfValue: (key, value) =>
      guarded(() => {
        assertOpen('store.deleteIfValue');
        assertRedisKey(key, 'store.deleteIfValue');
        assertValue(value, 'store.deleteIfValue');
        if (live(key)?.value !== value) return false;
        entries.delete(key);
        return true;
      }),
    incrementWithTtl: (key, ttlMs) =>
      guarded(() => {
        assertOpen('store.incrementWithTtl');
        assertRedisKey(key, 'store.incrementWithTtl');
        assertTtl(ttlMs, 'store.incrementWithTtl');
        const entry = live(key);
        if (entry === undefined) {
          entries.set(key, { value: '1', expiresAt: now() + ttlMs });
          return Object.freeze({ count: 1, ttlMs });
        }
        // Redis answers INCR on a non-integer value with an error reply; so does the fake.
        const current = Number(entry.value);
        // a counter the adapter would refuse to report (below 1 after the increment) is refused here too
        if (
          !INTEGER_VALUE.test(entry.value) ||
          !Number.isSafeInteger(current + 1) ||
          current + 1 < 1
        ) {
          throw new AppError(REDIS_COMMAND_FAILED);
        }
        entry.value = String(current + 1);
        return Object.freeze({ count: current + 1, ttlMs: entry.expiresAt - now() });
      }),
    ping: () =>
      guarded(() => {
        assertOpen('store.ping');
      }),
    close: () => {
      closed = true;
      return Promise.resolve();
    },
    keys: () => [...entries.keys()].filter((key) => live(key) !== undefined),
    ttlOf(key) {
      const entry = live(key);
      return entry === undefined ? null : entry.expiresAt - now();
    },
  };
  return Object.freeze(store);
}

export { createTestQueueHarness } from './test-queue-harness.js';
export type {
  TestQueueHarness,
  TestQueueHarnessOptions,
  TestQueueJob,
} from './test-queue-harness.js';

export { createTestHostedProcess } from './test-hosted-process.js';
export type {
  TestHostedProcess,
  TestHostedProcessOptions,
  TestJobPlant,
} from './test-hosted-process.js';

export { createTestRedisProxy } from './test-redis-proxy.js';
export type { TestRedisProxy, TestRedisState } from './test-redis-proxy.js';
