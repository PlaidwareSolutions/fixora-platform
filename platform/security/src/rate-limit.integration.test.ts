import { createHash, randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { type RedisStore, createRedisStore, redisKey, redisSection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createRateLimiter } from './rate-limit.js';

/**
 * Real Redis proof of the FIX-SEC-002 rate limiter against the server named by `REDIS_URL`. Fails
 * closed: no variable, an invalid URL or an unreachable server fails the suite; nothing is skipped.
 * Counters live under this run's own bucket and are deleted afterwards; nothing is flushed.
 */
const UNSET =
  'REDIS_URL must name a Redis server (redis://...); the FIX-SEC-002 integration suite fails closed without it';

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BUCKET = `sec002-${randomUUID().slice(0, 8)}`;
const ALICE = { provider: 'fake', subject: 'alice' };
const BOB = { provider: 'fake', subject: 'bob' };
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
  level: 'debug',
});

/** The key the limiter writes, computed independently of it. */
function keyOf(identity: { provider: string; subject: string }): string {
  const digest = createHash('sha256')
    .update(`${identity.provider}\0${identity.subject}`)
    .digest('hex');
  return redisKey('development', { purpose: 'rate-limit', entity: BUCKET, id: digest });
}

describe('FIX-SEC-002 rate limiter against a real Redis', () => {
  const stores: RedisStore[] = [];
  const open = (): RedisStore => {
    const store = createRedisStore({ config: { REDIS_URL: new SecretValue(redisUrl()) }, logger });
    stores.push(store);
    return store;
  };

  beforeAll(async () => {
    await open().ping(); // unreachable server: rejects here, explicitly
  });

  afterAll(async () => {
    const [first] = stores;
    try {
      for (const identity of [ALICE, BOB]) await first?.delete(keyOf(identity));
    } finally {
      for (const store of stores) await store.close();
    }
  });

  test('refuses at N+1 with Retry-After, and allows again once the window has passed', async () => {
    const [store] = stores;
    if (store === undefined) throw new Error('store not opened');
    const limiter = createRateLimiter({
      store,
      environment: 'development',
      // a 600 ms window had to hold four hits and a read: a slow runner let it pass mid-test. The
      // window is wide enough for the round trips, and its end is awaited, not slept through
      rules: { [BUCKET]: { limit: 3, windowMs: 3_000 } },
    });
    for (let i = 0; i < 3; i += 1) {
      expect(await limiter.hit(BUCKET, ALICE)).toEqual({ outcome: 'allowed' });
    }
    const limited = await limiter.hit(BUCKET, ALICE);
    expect(limited).toMatchObject({ outcome: 'limited' });
    const retryAfter = limited.outcome === 'limited' ? limited.retryAfterSeconds : 0;
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(3);
    expect(await store.get(keyOf(ALICE))).toBe('4');
    const deadline = Date.now() + 10_000;
    while ((await store.get(keyOf(ALICE))) !== null) {
      if (Date.now() > deadline) throw new Error('the window never ended');
      await sleep(100);
    }
    expect(await limiter.hit(BUCKET, ALICE)).toEqual({ outcome: 'allowed' });
  });

  test('two limiters on separate connections (two replicas) count together', async () => {
    const rules = { [BUCKET]: { limit: 10, windowMs: 30_000 } };
    const first = createRateLimiter({ store: open(), environment: 'development', rules });
    const second = createRateLimiter({ store: open(), environment: 'development', rules });
    const decisions = await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? first : second).hit(BUCKET, BOB)),
    );
    expect(decisions.filter((d) => d.outcome === 'allowed')).toHaveLength(10);
    const limited = decisions.filter((d) => d.outcome === 'limited');
    expect(limited).toHaveLength(10);
    for (const decision of limited) {
      expect(decision).toMatchObject({ retryAfterSeconds: 30 });
    }
  });
});
