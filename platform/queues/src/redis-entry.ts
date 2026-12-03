/**
 * The Redis client side of the package without the queue code: the ioredis adapter, the key builder
 * and the `redis` configuration section. A web application's server (the staff sign-in layer,
 * FIX-SEC-005 Part 3c) imports this entry, so BullMQ never enters its bundle.
 */
export { redisSection } from './config.js';
export type { RedisConfig } from './config.js';
export { createRedisStore } from './ioredis-store.js';
export type { CreateRedisStoreOptions } from './ioredis-store.js';
export { redisKey } from './keys.js';
export type { RedisStore } from './store.js';
