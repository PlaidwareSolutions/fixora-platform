import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DEFAULT_EVENT_QUEUE',
      'EVENT_CONSUMER_TIMEOUT',
      'EVENT_DISPATCH_JOB',
      'EVENT_JOB_STALLED',
      'EVENT_QUEUE_ROUTES',
      'EVENT_REDISPATCH_EXPIRED',
      'KEY_SEGMENT',
      'MAX_SEGMENT_LENGTH',
      'QUEUE_JOB_STATES',
      'QUEUE_NAMES',
      'QUEUE_PUBLISH_FAILED',
      'REDIS_COMMAND_FAILED',
      'REDIS_ERRORS',
      'REDIS_KEY_PREFIX',
      'REDIS_PURPOSES',
      'REDIS_UNAVAILABLE',
      'assertEnvironment',
      'assertKeySegment',
      'assertRedisKey',
      'assertTtl',
      'createBullmqEventPublisher',
      'createCache',
      'createEventJobWorker',
      'createFinishedJobCleaner',
      'createLock',
      'createLoggedQueueFactory',
      'createQueueConnection',
      'createQueueDepthReader',
      'createRedisStore',
      'eventJobBackoffMs',
      'isEnvironment',
      'isKeySegment',
      'isQueueName',
      'isRedisPurpose',
      'isRedisStore',
      'normalizeRedisFailure',
      'parseRedisKey',
      'queuePrefix',
      'queuesFor',
      'redisKey',
      'redisKeyPrefix',
      'redisSection',
    ]);
  });

  test('the testing entry exposes the in-memory store, the test queue harness, the hosted process and the Redis proxy only', () => {
    expect(Object.keys(testing)).toEqual([
      'createMemoryRedisStore',
      'createTestQueueHarness',
      'createTestHostedProcess',
      'createTestRedisProxy', // G-PROD-004-6
    ]);
  });
});
