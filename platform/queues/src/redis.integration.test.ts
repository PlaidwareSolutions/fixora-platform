import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createCache } from './cache.js';
import { redisSection } from './config.js';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { createBullmqEventPublisher } from './bullmq-publisher.js';
import { createQueueDepthReader } from './depth.js';
import { createRedisStore } from './ioredis-store.js';
import { createQueueConnection } from './queue-connection.js';
import { redisKey } from './keys.js';
import { createLock } from './lock.js';
import type { RedisStore } from './store.js';

/**
 * Real Redis proof of FIX-DATA-005 against the server named by `REDIS_URL`. Fails closed: no
 * variable, an invalid URL or an unreachable server fails the suite; nothing is skipped. The suite
 * writes only keys whose entity carries this run's identifier and deletes exactly those; it never
 * flushes anything.
 */
const UNSET =
  'REDIS_URL must name a Redis server (redis://...); the FIX-DATA-005 integration suite fails closed without it';

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * A TTL long enough for the round trips that read the key while it must still be there (400 ms
 * did not always hold three on a slow runner); its end is awaited, not slept through.
 */
const SHORT_TTL_MS = 1_500;
const RUN = `data005-${randomUUID().slice(0, 8)}`;
const ENTITY = `${RUN}-probe`;
const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});

describe('FIX-DATA-005 Redis foundation against a real Redis', () => {
  let store: RedisStore | undefined;
  const written: string[] = [];
  const s = (): RedisStore => {
    if (store === undefined) throw new Error('store not initialised');
    return store;
  };
  /** Waits until the key has expired on its own (bounded), so the next read sees it gone. */
  const untilGone = async (k: string): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while ((await s().get(k)) !== null) {
      if (Date.now() > deadline) throw new Error(`${k} never expired`);
      await sleep(50);
    }
  };
  const key = (id: string, purpose: 'cache' | 'lock' | 'rate-limit' = 'cache') => {
    const k = redisKey('development', { purpose, entity: ENTITY, id });
    written.push(k);
    return k;
  };

  beforeAll(async () => {
    store = createRedisStore({ config: { REDIS_URL: new SecretValue(redisUrl()) }, logger });
    await store.ping(); // unreachable server: rejects here, explicitly, as REDIS_UNAVAILABLE
  });

  afterAll(async () => {
    try {
      for (const k of new Set(written)) await store?.delete(k);
    } finally {
      await store?.close();
    }
  });

  test('round trips a value with its TTL, honours onlyIfAbsent and expires the key on its own', async () => {
    const k = key('ttl');
    expect(await s().setWithTtl(k, 'one', SHORT_TTL_MS)).toBe(true);
    expect(await s().setWithTtl(k, 'two', SHORT_TTL_MS, { onlyIfAbsent: true })).toBe(false);
    expect(await s().get(k)).toBe('one');
    await untilGone(k);
    expect(await s().setWithTtl(k, 'three', 400, { onlyIfAbsent: true })).toBe(true);
    expect(await s().delete(k)).toBe(true);
    expect(await s().delete(k)).toBe(false);
  });

  test('compare-and-delete removes the key only while it holds exactly the value', async () => {
    const k = key('cad');
    await s().setWithTtl(k, 'mine', 5_000);
    expect(await s().deleteIfValue(k, 'yours')).toBe(false);
    expect(await s().get(k)).toBe('mine');
    expect(await s().deleteIfValue(k, 'mine')).toBe(true);
    expect(await s().get(k)).toBeNull();
    expect(await s().deleteIfValue(k, 'mine')).toBe(false);
  });

  test('the cache primitive keeps its entries under the namespace with the configured TTL', async () => {
    const cache = createCache(s(), {
      environment: 'development',
      entity: ENTITY,
      ttlMs: SHORT_TTL_MS,
      version: 'v1',
    });
    written.push(cache.keyFor('c1'));
    await cache.set('c1', '{"fixture":true}');
    expect(await cache.get('c1')).toBe('{"fixture":true}');
    expect(cache.keyFor('c1')).toBe(`fixora:development:cache:${ENTITY}:c1:v1`);
    await untilGone(cache.keyFor('c1'));
    expect(await cache.get('c1')).toBeNull();
  });

  test('the lease lock admits one holder, refuses a foreign release, and expires by itself', async () => {
    const lock = createLock(s(), {
      environment: 'development',
      entity: ENTITY,
      leaseMs: SHORT_TTL_MS,
    });
    written.push(lock.keyFor('l1'));
    const first = await lock.acquire('l1');
    expect(first.acquired).toBe(true);
    expect((await lock.acquire('l1')).acquired).toBe(false);
    if (!first.acquired) throw new Error('unreachable');
    expect(await s().deleteIfValue(lock.keyFor('l1'), 'not-the-token')).toBe(false);
    expect(await first.release()).toBe(true);
    expect(await first.release()).toBe(false);
    const second = await lock.acquire('l1');
    expect(second.acquired).toBe(true);
    await untilGone(lock.keyFor('l1')); // the lease expires on its own
    if (!second.acquired) throw new Error('unreachable');
    expect(await second.release()).toBe(false);
    expect((await lock.acquire('l1')).acquired).toBe(true);
  });

  test('FIX-SEC-002: 200 concurrent increments answer 1..200 exactly once each under one fixed expiry', async () => {
    const k = key('counter', 'rate-limit');
    const results = await Promise.all(
      Array.from({ length: 200 }, () => s().incrementWithTtl(k, 60_000)),
    );
    const byCount = [...results].sort((a, b) => a.count - b.count);
    expect(byCount.map((r) => r.count)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    // One expiry, set by the first increment: the remaining lifetime never grows with the count.
    for (const [index, result] of byCount.entries()) {
      expect(result.ttlMs).toBeGreaterThan(50_000);
      expect(result.ttlMs).toBeLessThanOrEqual(byCount[index - 1]?.ttlMs ?? 60_000);
    }
    expect(await s().get(k)).toBe('200');
  });

  test('FIX-SEC-002: the counter starts again after its window and repairs a counter without an expiry', async () => {
    const k = key('window', 'rate-limit');
    expect(await s().incrementWithTtl(k, SHORT_TTL_MS)).toMatchObject({ count: 1 });
    expect(await s().incrementWithTtl(k, SHORT_TTL_MS)).toMatchObject({ count: 2 });
    await untilGone(k);
    expect(await s().incrementWithTtl(k, SHORT_TTL_MS)).toMatchObject({ count: 1 });
    const repaired = key('repair', 'rate-limit');
    const raw = new Redis(redisUrl(), { lazyConnect: true, maxRetriesPerRequest: 1 });
    try {
      await raw.set(repaired, '5'); // written outside the port, without a TTL
      expect(await raw.pttl(repaired)).toBe(-1);
      const result = await s().incrementWithTtl(repaired, 5_000);
      expect(result).toEqual({ count: 6, ttlMs: 5_000 });
      const pttl = await raw.pttl(repaired);
      expect(pttl).toBeGreaterThan(0);
      expect(pttl).toBeLessThanOrEqual(5_000);
    } finally {
      raw.disconnect();
    }
  });

  test('a key outside the namespace never reaches the server, and an unreachable server is REDIS_UNAVAILABLE', async () => {
    await expect(s().get(`session:${RUN}`)).rejects.toThrow(TypeError);
    const downSink = createMemorySink();
    const down = createRedisStore({
      config: { REDIS_URL: new SecretValue('redis://127.0.0.1:1') },
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: downSink,
        level: 'debug',
      }),
      commandTimeoutMs: 2_000,
    });
    try {
      const started = Date.now();
      await expect(down.ping()).rejects.toMatchObject({
        code: 'REDIS_UNAVAILABLE',
        retryable: true,
      });
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      await down.close();
    }
    const text = JSON.stringify(downSink.records);
    expect(downSink.records.some((record) => record.message === 'redis connection error')).toBe(
      true,
    );
    expect(text).not.toContain('127.0.0.1:1');
  });

  test('FIX-EVT-003: the publisher adds one event.dispatch job per event id under the queue prefix; a duplicate is a no-op', async () => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    const prefix = `fixora:development:queue:${RUN}`; // a run-specific prefix so the shared server keeps only this run's keys
    const opened: Queue[] = [];
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: (name) => {
        const queue = new Queue(name, { connection: connection.client, prefix });
        opened.push(queue);
        return queue;
      },
    });
    const eventId = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e500';
    const envelope = {
      event_id: eventId,
      event_type: 'fixora.customer_identity.consent_granted',
      event_version: 1,
      payload: { fixture: true },
    } as never;
    try {
      await publisher.publish(envelope);
      await publisher.publish(envelope);
      const queue = opened[0];
      if (queue === undefined) throw new Error('no queue opened');
      const job = await queue.getJob(eventId);
      expect(job?.name).toBe('event.dispatch');
      expect(job?.data).toEqual(envelope);
      expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
    } finally {
      for (const queue of opened) await queue.obliterate({ force: true });
      await publisher.close();
      await connection.close();
    }
  });

  test('FIX-OBS-003: the depth reader counts waiting, prioritized and delayed jobs per approved queue', async () => {
    const NONE = {
      waiting: 0,
      prioritized: 0,
      'waiting-children': 0,
      active: 0,
      delayed: 0,
      failed: 0,
    };
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    const prefix = `fixora:development:queue:${RUN}-depth`;
    const opened: Queue[] = [];
    const reader = createQueueDepthReader({
      connection,
      environment: 'development',
      logger,
      createQueue: (name) => {
        const queue = new Queue(name, { connection: connection.client, prefix });
        opened.push(queue);
        return queue;
      },
    });
    const writer = new Queue('core-jobs', { connection: connection.client, prefix });
    try {
      await writer.add('event.dispatch', { fixture: true }, { jobId: `${RUN}-now` });
      await writer.add(
        'event.dispatch',
        { fixture: true },
        { jobId: `${RUN}-urgent`, priority: 1 },
      );
      await writer.add(
        'event.dispatch',
        { fixture: true },
        { jobId: `${RUN}-later`, delay: 60_000 },
      );
      const depth = await reader.read();
      expect(depth).toEqual([
        { queue: 'core-jobs', counts: { ...NONE, waiting: 1, prioritized: 1, delayed: 1 } },
        { queue: 'ai-media', counts: NONE },
        { queue: 'notifications', counts: NONE },
        { queue: 'payments', counts: NONE },
      ]);
    } finally {
      await writer.obliterate({ force: true });
      await writer.close();
      await reader.close();
      await connection.close();
    }
  });
});
