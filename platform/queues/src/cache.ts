import type { AppEnvironment } from '@fixora/platform-config';

import { assertEnvironment, assertKeySegment, redisKey } from './keys.js';
import { type RedisStore, assertTtl, assertValue, isRedisStore } from './store.js';

export interface CacheOptions {
  readonly environment: AppEnvironment;
  /** The cached thing, as a key segment, for example `technician-profile`. */
  readonly entity: string;
  /** The lifetime of every entry; there is no default. */
  readonly ttlMs: number;
  /** A schema or shape version segment, so a changed shape never reads an old entry. */
  readonly version?: string;
}

/** A short-lived, derived, reconstructible cache (Data Architecture sections 19 and 20): never business truth. */
export interface Cache {
  /** The entry, or `null` when absent or expired: a miss is normal and the authoritative value is read from PostgreSQL. */
  get(id: string): Promise<string | null>;
  set(id: string, value: string): Promise<void>;
  /** `true` when an entry was removed. */
  invalidate(id: string): Promise<boolean>;
  /** The key an entry lives under; a bad `id` is a `TypeError`. */
  keyFor(id: string): string;
}

/**
 * Programming errors (a bad id, a non-string value) reject, as every port command does, so a
 * caller's `catch` sees them; they never throw synchronously out of a promise-returning method.
 */
export function createCache(store: RedisStore, options: CacheOptions): Cache {
  if (!isRedisStore(store)) throw new TypeError('createCache: store must be a RedisStore');
  assertEnvironment(options.environment, 'createCache');
  assertKeySegment(options.entity, 'entity', 'createCache');
  if (options.version !== undefined) assertKeySegment(options.version, 'version', 'createCache');
  assertTtl(options.ttlMs, 'createCache');
  const { environment, entity, ttlMs, version } = options;
  const keyFor = (id: string): string =>
    version === undefined
      ? redisKey(environment, { purpose: 'cache', entity, id })
      : redisKey(environment, { purpose: 'cache', entity, id, version });
  const cache: Cache = {
    keyFor,
    async get(id) {
      return store.get(keyFor(id));
    },
    async set(id, value) {
      assertValue(value, 'cache.set');
      await store.setWithTtl(keyFor(id), value, ttlMs);
    },
    async invalidate(id) {
      return store.delete(keyFor(id));
    },
  };
  return Object.freeze(cache);
}
