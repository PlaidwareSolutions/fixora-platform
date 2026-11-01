import { describe, expect, test } from 'vitest';

import { createCache } from './cache.js';
import { createLock } from './lock.js';
import { isRedisStore } from './store.js';
import { createMemoryRedisStore } from './testing.js';

function clock(start = 1_000_000) {
  let current = start;
  return { now: () => current, advance: (ms: number) => (current += ms) };
}

describe('the in-memory store', () => {
  test('honours TTL, onlyIfAbsent and compare-and-delete, and refuses keys outside the namespace', async () => {
    const time = clock();
    const store = createMemoryRedisStore({ now: time.now });
    const key = 'fixora:development:cache:thing:1';
    expect(await store.setWithTtl(key, 'a', 1_000)).toBe(true);
    expect(await store.setWithTtl(key, 'b', 1_000, { onlyIfAbsent: true })).toBe(false);
    expect(await store.get(key)).toBe('a');
    expect(store.ttlOf(key)).toBe(1_000);
    time.advance(999);
    expect(await store.get(key)).toBe('a');
    time.advance(1);
    expect(await store.get(key)).toBeNull();
    expect(store.keys()).toEqual([]);
    expect(await store.setWithTtl(key, 'c', 500, { onlyIfAbsent: true })).toBe(true);
    expect(await store.deleteIfValue(key, 'other')).toBe(false);
    expect(await store.deleteIfValue(key, 'c')).toBe(true);
    expect(await store.delete(key)).toBe(false);
    await expect(store.get('session:42')).rejects.toThrow(TypeError);
    await expect(store.setWithTtl(key, 'x', 0)).rejects.toThrow(TypeError);
    await expect(store.setWithTtl(key, 'x', 1.5)).rejects.toThrow(TypeError);
    await expect(store.setWithTtl(key, 7 as never, 100)).rejects.toThrow(TypeError);
    await expect(store.ping()).resolves.toBeUndefined();
    await store.close();
    await expect(store.get(key)).rejects.toThrow(TypeError); // closed stores serve nothing
    await expect(store.setWithTtl(key, 'z', 10)).rejects.toThrow(TypeError);
    await expect(store.ping()).rejects.toThrow(TypeError);
  });
});

describe('the in-memory counter (FIX-SEC-002, decision D10)', () => {
  test('counts from 1 with the given TTL, keeps the window fixed and starts again after expiry', async () => {
    const time = clock();
    const store = createMemoryRedisStore({ now: time.now });
    const key = 'fixora:development:rate-limit:bucket:digest';
    expect(await store.incrementWithTtl(key, 1_000)).toEqual({ count: 1, ttlMs: 1_000 });
    time.advance(400);
    expect(await store.incrementWithTtl(key, 1_000)).toEqual({ count: 2, ttlMs: 600 }); // the expiry is not extended
    expect(await store.get(key)).toBe('2');
    time.advance(600);
    expect(await store.incrementWithTtl(key, 5_000)).toEqual({ count: 1, ttlMs: 5_000 });
    expect(store.ttlOf(key)).toBe(5_000);
  });

  test('refuses bad arguments and a non-integer value, and serves nothing once closed', async () => {
    const store = createMemoryRedisStore();
    const key = 'fixora:development:rate-limit:bucket:digest';
    await expect(store.incrementWithTtl('counter', 10)).rejects.toThrow(TypeError);
    await expect(store.incrementWithTtl(key, 0)).rejects.toThrow(TypeError);
    await expect(store.incrementWithTtl(key, 1.5)).rejects.toThrow(TypeError);
    expect(store.keys()).toEqual([]);
    await store.setWithTtl(key, 'not-a-number', 1_000);
    await expect(store.incrementWithTtl(key, 1_000)).rejects.toMatchObject({
      code: 'REDIS_COMMAND_FAILED',
    });
    expect(await store.get(key)).toBe('not-a-number');
    // a counter below 1 after the increment is refused, as the adapter refuses to report it
    await store.setWithTtl(key, '-1', 1_000);
    await expect(store.incrementWithTtl(key, 1_000)).rejects.toMatchObject({
      code: 'REDIS_COMMAND_FAILED',
    });
    await store.setWithTtl(key, '41', 1_000);
    expect((await store.incrementWithTtl(key, 1_000)).count).toBe(42);
    await store.close();
    await expect(store.incrementWithTtl(key, 1_000)).rejects.toThrow(TypeError);
  });

  test('isRedisStore requires the counter', () => {
    const store = createMemoryRedisStore();
    expect(isRedisStore(store)).toBe(true);
    expect(isRedisStore({ ...store, incrementWithTtl: undefined })).toBe(false);
  });
});

describe('createCache', () => {
  test('writes every entry with the configured TTL under the cache namespace and invalidates', async () => {
    const time = clock();
    const store = createMemoryRedisStore({ now: time.now });
    const cache = createCache(store, {
      environment: 'development',
      entity: 'technician-profile',
      ttlMs: 30_000,
      version: 'v1',
    });
    expect(cache.keyFor('tech-1')).toBe('fixora:development:cache:technician-profile:tech-1:v1');
    expect(await cache.get('tech-1')).toBeNull();
    await cache.set('tech-1', '{"name":"fixture"}');
    expect(await cache.get('tech-1')).toBe('{"name":"fixture"}');
    expect(store.ttlOf(cache.keyFor('tech-1'))).toBe(30_000);
    time.advance(30_000);
    expect(await cache.get('tech-1')).toBeNull();
    await cache.set('tech-2', 'x');
    expect(await cache.invalidate('tech-2')).toBe(true);
    expect(await cache.invalidate('tech-2')).toBe(false);
    expect(Object.isFrozen(cache)).toBe(true);
  });

  test('refuses a missing TTL, a bad entity, a non-string value and a bad store before any command', async () => {
    const store = createMemoryRedisStore();
    expect(() =>
      createCache(store, { environment: 'development', entity: 'a', ttlMs: undefined as never }),
    ).toThrow(TypeError);
    expect(() =>
      createCache(store, { environment: 'development', entity: 'a', ttlMs: -1 }),
    ).toThrow(TypeError);
    expect(() =>
      createCache(store, { environment: 'development', entity: 'Bad Entity', ttlMs: 10 }),
    ).toThrow(TypeError);
    expect(() =>
      createCache({} as never, { environment: 'development', entity: 'a', ttlMs: 10 }),
    ).toThrow(TypeError);
    const cache = createCache(store, { environment: 'development', entity: 'a', ttlMs: 10 });
    await expect(cache.set('1', { not: 'a string' } as never)).rejects.toThrow(TypeError);
    await expect(cache.set('has:colon', 'x')).rejects.toThrow(TypeError);
    await expect(cache.get('has:colon')).rejects.toThrow(TypeError);
    await expect(cache.invalidate('has:colon')).rejects.toThrow(TypeError);
    expect(() => cache.keyFor('has:colon')).toThrow(TypeError);
    expect(store.keys()).toEqual([]);
  });
});

describe('createLock', () => {
  test('one holder at a time; the lease expires on its own; only the holder can release', async () => {
    const time = clock();
    const store = createMemoryRedisStore({ now: time.now });
    const tokens = ['token-a', 'token-b', 'token-c'];
    const lock = createLock(store, {
      environment: 'development',
      entity: 'recalculation',
      leaseMs: 5_000,
      generateToken: () => tokens.shift() ?? 'token-x',
    });
    const first = await lock.acquire('home-1');
    expect(first).toMatchObject({ acquired: true, token: 'token-a' });
    const second = await lock.acquire('home-1');
    expect(second).toEqual({ acquired: false });
    expect(await lock.acquire('home-2')).toMatchObject({ acquired: true, token: 'token-c' });
    if (!first.acquired) throw new Error('unreachable');
    // a foreign release is a no-op: the key still holds token-a
    expect(await store.deleteIfValue(lock.keyFor('home-1'), 'token-b')).toBe(false);
    expect(await first.release()).toBe(true);
    expect(await first.release()).toBe(false);
    const third = await lock.acquire('home-1');
    expect(third.acquired).toBe(true);
    time.advance(5_000); // the lease expired: the holder no longer holds anything
    if (!third.acquired) throw new Error('unreachable');
    expect(await third.release()).toBe(false);
    expect(await lock.acquire('home-1')).toMatchObject({ acquired: true });
  });

  test('refuses a missing lease, a bad token source and a bad store before any command', async () => {
    const store = createMemoryRedisStore();
    expect(() =>
      createLock(store, { environment: 'development', entity: 'a', leaseMs: 0 }),
    ).toThrow(TypeError);
    expect(() =>
      createLock(store, {
        environment: 'development',
        entity: 'a',
        leaseMs: 10,
        generateToken: 'x' as never,
      }),
    ).toThrow(TypeError);
    expect(() =>
      createLock({} as never, { environment: 'development', entity: 'a', leaseMs: 10 }),
    ).toThrow(TypeError);
    const lock = createLock(store, {
      environment: 'development',
      entity: 'a',
      leaseMs: 10,
      generateToken: () => '',
    });
    await expect(lock.acquire('1')).rejects.toThrow(TypeError);
    expect(store.keys()).toEqual([]);
  });
});
