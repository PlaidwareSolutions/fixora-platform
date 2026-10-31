/**
 * @fixora/platform-queues (FIX-DATA-005).
 *
 * The Redis foundation of the backend deployables: the one key namespace
 * `fixora:{environment}:{purpose}:{entity}:{id}[:{version}]` (Data Architecture section 20) with
 * its closed purpose set, owners and TTL rules; the `RedisStore` port; the cache and lease-lock
 * primitives over it; the `REDIS_URL` configuration section; the ioredis adapter behind the port.
 * Redis holds queues, short-lived caches and coordination only, never business truth (Constitution
 * section 7; Data Architecture section 19): every write through the port carries a TTL, and loss of
 * Redis is recoverable from PostgreSQL, R2 and provider state. Server-only. No queue, job or worker
 * is defined here: the BullMQ topology arrives with the dispatcher and worker requirements. The
 * in-memory store for tests lives on `@fixora/platform-queues/testing`.
 */
export { createCache } from './cache.js';
export type { Cache, CacheOptions } from './cache.js';
export { redisSection } from './config.js';
export type { RedisConfig } from './config.js';
export {
  REDIS_COMMAND_FAILED,
  REDIS_ERRORS,
  REDIS_UNAVAILABLE,
  normalizeRedisFailure,
} from './errors.js';
export { createRedisStore } from './ioredis-store.js';
export type { CreateRedisStoreOptions } from './ioredis-store.js';
export {
  KEY_SEGMENT,
  MAX_SEGMENT_LENGTH,
  REDIS_KEY_PREFIX,
  REDIS_PURPOSES,
  assertEnvironment,
  assertKeySegment,
  assertRedisKey,
  isEnvironment,
  isKeySegment,
  isRedisPurpose,
  parseRedisKey,
  redisKey,
  redisKeyPrefix,
} from './keys.js';
export type {
  ParsedRedisKey,
  RedisKeyParts,
  RedisPurpose,
  RedisPurposeSpec,
  TtlRule,
} from './keys.js';
export { createLock } from './lock.js';
export type { Lock, LockAttempt, LockOptions } from './lock.js';
export { assertTtl, isRedisStore } from './store.js';
export type { RedisStore, SetOptions } from './store.js';
