import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'KEY_SEGMENT',
      'MAX_SEGMENT_LENGTH',
      'REDIS_COMMAND_FAILED',
      'REDIS_ERRORS',
      'REDIS_KEY_PREFIX',
      'REDIS_PURPOSES',
      'REDIS_UNAVAILABLE',
      'assertEnvironment',
      'assertKeySegment',
      'assertRedisKey',
      'assertTtl',
      'createCache',
      'createLock',
      'createRedisStore',
      'isEnvironment',
      'isKeySegment',
      'isRedisPurpose',
      'isRedisStore',
      'normalizeRedisFailure',
      'parseRedisKey',
      'redisKey',
      'redisKeyPrefix',
      'redisSection',
    ]);
  });

  test('the testing entry exposes the in-memory store only', () => {
    expect(Object.keys(testing)).toEqual(['createMemoryRedisStore']);
  });
});
