import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DEFAULT_EVENT_QUEUE',
      'EVENT_DISPATCH_JOB',
      'EVENT_QUEUE_ROUTES',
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
      'createLock',
      'createLoggedQueueFactory',
      'createQueueConnection',
      'createQueueDepthReader',
      'createRedisStore',
      'isEnvironment',
      'isKeySegment',
      'isQueueName',
      'isRedisPurpose',
      'isRedisStore',
      'normalizeRedisFailure',
      'parseRedisKey',
      'queueFor',
      'queuePrefix',
      'redisKey',
      'redisKeyPrefix',
      'redisSection',
    ]);
  });

  test('the testing entry exposes the in-memory store and the test queue harness only', () => {
    expect(Object.keys(testing)).toEqual(['createMemoryRedisStore', 'createTestQueueHarness']);
  });
});
