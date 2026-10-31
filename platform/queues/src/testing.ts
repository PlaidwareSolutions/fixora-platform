/**
 * @fixora/platform-queues/testing (FIX-DATA-005).
 *
 * An in-memory `RedisStore` with a controllable clock for unit tests of this package and of
 * anything that caches or coordinates through the port: the same namespace, TTL and
 * compare-and-delete semantics as the Redis adapter, no I/O. Test-only by contract; the shared lint
 * preset refuses the import outside test files.
 */
import { assertRedisKey } from './keys.js';
import { type RedisStore, type SetOptions, assertTtl, assertValue } from './store.js';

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
