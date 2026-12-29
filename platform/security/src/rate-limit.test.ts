import { createHash } from 'node:crypto';

import { isAppError } from '@fixora/platform-errors';
import type { RedisStore } from '@fixora/platform-queues';
import { createMemoryRedisStore } from '@fixora/platform-queues/testing';
import { describe, expect, test } from 'vitest';

import { type RateLimitRule, createRateLimiter } from './rate-limit.js';

function clock(start = 1_000_000) {
  let current = start;
  return { now: () => current, advance: (ms: number) => (current += ms) };
}

const ALICE = { provider: 'fake', subject: 'alice@example.test' };
const BOB = { provider: 'fake', subject: 'bob' };

function setup(rules: Record<string, RateLimitRule> = { writes: { limit: 3, windowMs: 10_000 } }) {
  const time = clock();
  const store = createMemoryRedisStore({ now: time.now });
  const limiter = createRateLimiter({ store, environment: 'development', rules });
  return { time, store, limiter };
}

describe('createRateLimiter (FIX-SEC-002, decision D11)', () => {
  test('allows requests 1..N, limits N+1 with the whole seconds left, and starts again after the window', async () => {
    const { time, limiter } = setup();
    for (let i = 0; i < 3; i += 1) {
      expect(await limiter.hit('writes', ALICE)).toEqual({ outcome: 'allowed' });
    }
    time.advance(2_500);
    expect(await limiter.hit('writes', ALICE)).toEqual({
      outcome: 'limited',
      retryAfterSeconds: 8, // 7.5 s left, rounded up
    });
    time.advance(7_499);
    expect(await limiter.hit('writes', ALICE)).toEqual({
      outcome: 'limited',
      retryAfterSeconds: 1,
    }); // never 0
    time.advance(1);
    expect(await limiter.hit('writes', ALICE)).toEqual({ outcome: 'allowed' });
  });

  test('isolates buckets and identities, and an identity differing only around the separator', async () => {
    const { limiter } = setup({
      writes: { limit: 1, windowMs: 1_000 },
      reads: { limit: 1, windowMs: 1_000 },
    });
    expect(limiter.buckets).toEqual(['writes', 'reads']);
    expect((await limiter.hit('writes', ALICE)).outcome).toBe('allowed');
    expect((await limiter.hit('writes', ALICE)).outcome).toBe('limited');
    expect((await limiter.hit('reads', ALICE)).outcome).toBe('allowed');
    expect((await limiter.hit('writes', BOB)).outcome).toBe('allowed');
    expect(
      (await limiter.hit('writes', { provider: 'other', subject: ALICE.subject })).outcome,
    ).toBe('allowed');
    // Without the separator 'fakea' + 'lice@example.test' would collide with ALICE.
    expect(
      (await limiter.hit('writes', { provider: 'fakea', subject: 'lice@example.test' })).outcome,
    ).toBe('allowed');
  });

  test('the key is the namespaced SHA-256 digest of provider, NUL, subject; never the raw identity', async () => {
    const { store, limiter } = setup();
    await limiter.hit('writes', ALICE);
    const digest = createHash('sha256').update('fake\0alice@example.test').digest('hex');
    expect(store.keys()).toEqual([`fixora:development:rate-limit:writes:${digest}`]);
    expect(store.ttlOf(store.keys()[0] ?? '')).toBe(10_000);
    expect(store.keys().join()).not.toContain('alice');
  });

  test('remaining says how many more are let through, and counts nothing', async () => {
    const { time, store, limiter } = setup();
    expect(await limiter.remaining('writes', ALICE)).toBe(3);
    expect(store.keys()).toEqual([]);
    await limiter.hit('writes', ALICE);
    for (let i = 0; i < 5; i += 1) expect(await limiter.remaining('writes', ALICE)).toBe(2);
    for (let i = 0; i < 4; i += 1) await limiter.hit('writes', ALICE);
    expect(await limiter.remaining('writes', ALICE)).toBe(0); // never below
    expect(await limiter.remaining('writes', BOB)).toBe(3);
    time.advance(10_000);
    expect(await limiter.remaining('writes', ALICE)).toBe(3);
    await expect(limiter.remaining('other', ALICE)).rejects.toThrow(TypeError);
    await expect(limiter.remaining('writes', { provider: '', subject: 'x' })).rejects.toThrow(
      TypeError,
    );
  });

  test('remaining fails closed: no number when the count cannot be read', async () => {
    const base = createMemoryRedisStore();
    const over = (get: RedisStore['get']) =>
      createRateLimiter({
        store: { ...base, get },
        environment: 'staging',
        rules: { writes: { limit: 5, windowMs: 1_000 } },
      }).remaining('writes', ALICE);
    await expect(over(() => Promise.reject(new Error('gone')))).rejects.toMatchObject({
      code: 'RATE_LIMIT_UNAVAILABLE',
    });
    for (const value of ['', 'x', '-1', '0', '1.5', undefined]) {
      await expect(over(() => Promise.resolve(value as never))).rejects.toMatchObject({
        code: 'RATE_LIMIT_UNAVAILABLE',
      });
    }
  });

  test('fails closed: a store failure or an unusable answer is RATE_LIMIT_UNAVAILABLE with the cause, never allowed', async () => {
    const base = createMemoryRedisStore();
    const cause = new Error('connection lost');
    const failing: RedisStore = { ...base, incrementWithTtl: () => Promise.reject(cause) };
    const limiter = createRateLimiter({
      store: failing,
      environment: 'staging',
      rules: { writes: { limit: 5, windowMs: 1_000 } },
    });
    const error: unknown = await limiter.hit('writes', ALICE).catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('RATE_LIMIT_UNAVAILABLE');
    expect((error as Error).cause).toBe(cause);
    expect(JSON.stringify(error)).not.toContain('alice');
    for (const answer of [undefined, {}, { count: 0, ttlMs: 10 }, { count: 1, ttlMs: -1 }]) {
      const odd = createRateLimiter({
        store: { ...base, incrementWithTtl: () => Promise.resolve(answer as never) },
        environment: 'staging',
        rules: { writes: { limit: 5, windowMs: 1_000 } },
      });
      await expect(odd.hit('writes', ALICE)).rejects.toMatchObject({
        code: 'RATE_LIMIT_UNAVAILABLE',
      });
    }
    // a closed store is a composition fault, not an outage: it stays a TypeError
    const closed = createMemoryRedisStore();
    await closed.close();
    const misComposed = createRateLimiter({
      store: closed,
      environment: 'staging',
      rules: { writes: { limit: 5, windowMs: 1_000 } },
    });
    await expect(misComposed.hit('writes', ALICE)).rejects.toBeInstanceOf(TypeError);
  });

  test('refuses invalid options at construction and unknown buckets or malformed identities per call', async () => {
    const store = createMemoryRedisStore();
    const rule = { limit: 1, windowMs: 1_000 };
    const make = (options: unknown) => () => createRateLimiter(options as never);
    expect(make(undefined)).toThrow(TypeError);
    expect(make({ store: {}, environment: 'development', rules: { a: rule } })).toThrow(TypeError);
    expect(make({ store, environment: 'test', rules: { a: rule } })).toThrow(TypeError);
    expect(make({ store, environment: 'development', rules: {} })).toThrow(TypeError);
    expect(make({ store, environment: 'development', rules: { 'Bad:Bucket': rule } })).toThrow(
      TypeError,
    );
    for (const bad of [
      { limit: 0, windowMs: 1_000 },
      { limit: 1.5, windowMs: 1_000 },
      { limit: 1, windowMs: 0 },
      { limit: 1, windowMs: '1000' },
      { limit: 1 },
      null,
    ]) {
      expect(make({ store, environment: 'development', rules: { a: bad } })).toThrow(TypeError);
    }
    const limiter = createRateLimiter({ store, environment: 'development', rules: { a: rule } });
    expect(Object.isFrozen(limiter)).toBe(true);
    await expect(limiter.hit('b', ALICE)).rejects.toThrow(TypeError);
    for (const identity of [
      undefined,
      { provider: '', subject: 'x' },
      { provider: 'p', subject: '' },
      { provider: 'p\0q', subject: 'x' },
      { provider: 'p', subject: 7 },
    ]) {
      await expect(limiter.hit('a', identity as never)).rejects.toThrow(TypeError);
    }
    expect(store.keys()).toEqual([]);
  });
});
