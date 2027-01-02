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
 * in-memory store for tests lives on `@fixora/platform-queues/testing`. Since FIX-EVT-003 the package
 * also holds the BullMQ topology: the four queue names, the `fixora:{environment}:queue` prefix, the
 * connection BullMQ requires and the event publisher the outbox dispatcher uses; since FIX-OBS-003 it
 * also reads the depth of the approved queues; since G-PROD-005-1 it removes old finished jobs.
 */
export { createCache } from './cache.js';
export type { Cache, CacheOptions } from './cache.js';
export { redisSection } from './config.js';
export type { RedisConfig } from './config.js';
export {
  EVENT_CONSUMER_TIMEOUT,
  EVENT_JOB_STALLED,
  EVENT_REDISPATCH_EXPIRED,
  QUEUE_PUBLISH_FAILED,
  REDIS_COMMAND_FAILED,
  REDIS_ERRORS,
  REDIS_UNAVAILABLE,
  normalizeRedisFailure,
} from './errors.js';
export { createBullmqEventPublisher, createLoggedQueueFactory } from './bullmq-publisher.js';
export { createEventJobWorker, eventJobBackoffMs } from './event-worker.js';
export type {
  EventJob,
  EventJobWorker,
  EventJobWorkerOptions,
  EventJobWorkerSettings,
} from './event-worker.js';
export type {
  BullmqEventPublisherOptions,
  EventQueuePublisher,
  FailedQueueJob,
  QueueConstructor,
  QueueFactory,
  QueueLike,
} from './bullmq-publisher.js';
export { QUEUE_JOB_STATES, createQueueDepthReader } from './depth.js';
export type {
  QueueCounter,
  QueueCounterFactory,
  QueueDepth,
  QueueDepthReader,
  QueueDepthReaderOptions,
  QueueJobState,
} from './depth.js';
export { createFinishedJobCleaner } from './finished-jobs.js';
export type {
  FinishedJobCleaner,
  FinishedJobCleanerOptions,
  FinishedJobQueue,
  FinishedJobQueueFactory,
  FinishedJobState,
} from './finished-jobs.js';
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
export { createQueueConnection } from './queue-connection.js';
export type { CreateQueueConnectionOptions, QueueConnection } from './queue-connection.js';
export { assertTtl, isRedisStore } from './store.js';
export {
  DEFAULT_EVENT_QUEUE,
  EVENT_DISPATCH_JOB,
  EVENT_QUEUE_ROUTES,
  QUEUE_NAMES,
  isQueueName,
  queuesFor,
  queuePrefix,
} from './topology.js';
export type { QueueName } from './topology.js';
export type { IncrementResult, RedisStore, SetOptions } from './store.js';
