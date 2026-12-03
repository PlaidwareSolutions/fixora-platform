import { describe, expect, test } from 'vitest';

import {
  REDIS_PURPOSES,
  assertRedisKey,
  isKeySegment,
  isRedisPurpose,
  parseRedisKey,
  redisKey,
  redisKeyPrefix,
} from './keys.js';

describe('the key namespace (Data Architecture section 20)', () => {
  test('builds fixora:{environment}:{purpose}:{entity}:{id}[:{version}] and parses it back', () => {
    const key = redisKey('staging', {
      purpose: 'cache',
      entity: 'technician-profile',
      id: 'tech-42',
    });
    expect(key).toBe('fixora:staging:cache:technician-profile:tech-42');
    const versioned = redisKey('production', {
      purpose: 'cache',
      entity: 'policy',
      id: 'p1',
      version: 'v2',
    });
    expect(versioned).toBe('fixora:production:cache:policy:p1:v2');
    expect(parseRedisKey(versioned)).toEqual({
      environment: 'production',
      purpose: 'cache',
      entity: 'policy',
      id: 'p1',
      version: 'v2',
    });
    expect(parseRedisKey(key)).toEqual({
      environment: 'staging',
      purpose: 'cache',
      entity: 'technician-profile',
      id: 'tech-42',
    });
    expect(redisKeyPrefix('development', 'queue')).toBe('fixora:development:queue');
  });

  test('refuses anything outside the grammar before any command', () => {
    expect(() => redisKey('test' as never, { purpose: 'cache', entity: 'a', id: 'b' })).toThrow(
      TypeError,
    );
    expect(() =>
      redisKey('development', { purpose: 'billing' as never, entity: 'a', id: 'b' }),
    ).toThrow(TypeError);
    for (const bad of ['', 'Upper', 'has:colon', 'has space', '-leading', 'x'.repeat(129)]) {
      expect(
        () => redisKey('development', { purpose: 'cache', entity: bad, id: 'b' }),
        bad,
      ).toThrow(TypeError);
      expect(
        () => redisKey('development', { purpose: 'cache', entity: 'a', id: bad }),
        bad,
      ).toThrow(TypeError);
      expect(isKeySegment(bad), bad).toBe(false);
    }
    expect(() =>
      redisKey('development', { purpose: 'cache', entity: 'a', id: 'b', version: 'V1' }),
    ).toThrow(TypeError);
    for (const foreign of [
      'session:42',
      'fixora:cache:a:b',
      'fixora:development:billing:a:b',
      'fixora:development:cache:a',
      'fixora:development:cache:a:b:c:d',
      'other:development:cache:a:b',
      42,
    ]) {
      expect(parseRedisKey(foreign as never), String(foreign)).toBeNull();
      expect(() => {
        assertRedisKey(foreign, 'test');
      }, String(foreign)).toThrow(TypeError);
    }
    expect(() => {
      assertRedisKey('fixora:development:lock:job:1', 'test');
    }).not.toThrow();
  });

  test('every purpose is non-authoritative, owned, and either TTL-required or BullMQ-managed', () => {
    expect(Object.keys(REDIS_PURPOSES).sort()).toEqual([
      'cache',
      'fanout',
      'lock',
      'presence',
      'queue',
      'rate-limit',
      'session',
    ]);
    for (const [name, spec] of Object.entries(REDIS_PURPOSES)) {
      expect(spec.authoritative, name).toBe(false);
      expect(spec.owner.length, name).toBeGreaterThan(10);
      expect(['required', 'managed-by-bullmq'], name).toContain(spec.ttl);
      expect(Object.isFrozen(spec), name).toBe(true);
      expect(isRedisPurpose(name)).toBe(true);
    }
    expect(REDIS_PURPOSES.queue.ttl).toBe('managed-by-bullmq');
    expect(isRedisPurpose('billing')).toBe(false);
    expect(Object.isFrozen(REDIS_PURPOSES)).toBe(true);
  });
});
