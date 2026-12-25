import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { createBullmqEventPublisher } from './bullmq-publisher.js';
import { redisSection } from './config.js';
import { type EventJob, createEventJobWorker } from './event-worker.js';
import { createQueueConnection } from './queue-connection.js';
import { createTestQueueHarness } from './test-queue-harness.js';
import { type TestRedisState, createTestRedisProxy } from './test-redis-proxy.js';

/**
 * G-PROD-004-6 against a real Redis behind a proxy: a stop never waits for a Redis that is away,
 * and changes nothing while Redis answers. The time limit only tells "stops" from "never stops"; it
 * is not a measurement.
 */
const NEVER_MS = 15_000;

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') throw new Error('REDIS_URL must name a Redis server');
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}`);
  return outcome.value;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await pause(20);
  }
}

const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
});
/** The warnings that the connections were ended because Redis did not answer. */
const endings = (): number =>
  sink.records.filter((r) => r.message.startsWith('redis did not answer during the stop')).length;

describe('G-PROD-004-6 a stopping queue consumer and Redis', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    sink.clear();
  });

  async function consumer(process: (job: EventJob) => Promise<void>, first: TestRedisState) {
    const proxy = await createTestRedisProxy(redisUrl());
    cleanups.push(() => proxy.close());
    await proxy.become(first);
    // straight to Redis, past the proxy: publishes, reads and cleans up
    const direct = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    const harness = createTestQueueHarness({
      connection: direct,
      environment: 'development',
      logger,
      run: `stop-${randomUUID().slice(0, 8)}`,
    });
    cleanups.push(
      () => direct.close(),
      () => harness.close(),
    );
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(proxy.url) },
      logger,
    });
    const controller = new AbortController();
    connection.endOnStop(controller.signal);
    const worker = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: {
        concurrency: 1,
        maxAttempts: 3,
        backoffBaseMs: 50,
        backoffMaxMs: 100,
        jobTimeoutMs: 8_000,
        jobRetentionMs: 60_000,
      },
      prefix: harness.prefix,
      process,
      onExhausted: () => Promise.resolve(),
    });
    const publisher = createBullmqEventPublisher({
      connection: direct,
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    // the end of the consumer, in the order both workers use: the consumer, then the connection
    const ended = worker
      .run(controller.signal)
      .catch(() => undefined)
      .then(() => connection.close())
      .then(() => 'stopped');
    return {
      proxy,
      connection,
      harness,
      publish: () => {
        const event = { event_id: randomUUID(), event_type: 'stop' };
        return publisher.publish(event as unknown as EventEnvelope);
      },
      abort: () => {
        controller.abort();
      },
      ended: () => Promise.race([ended, pause(NEVER_MS).then(() => 'still running')]),
    };
  }

  test.each(['down', 'silent'] as const)(
    'stops when Redis was %s from the start',
    async (state) => {
      const running = await consumer(() => Promise.resolve(), state);
      await pause(500);
      running.abort();
      expect(await running.ended()).toBe('stopped');
      await until(() => running.connection.client.status === 'end');
      expect(endings()).toBe(1);
    },
    30_000,
  );

  test.each(['down', 'silent'] as const)(
    'stops when Redis went %s while it ran',
    async (state) => {
      let seen = 0;
      const running = await consumer(() => {
        seen += 1;
        return Promise.resolve();
      }, 'up');
      await running.publish();
      await until(() => seen === 1);
      await running.proxy.become(state);
      await pause(1_000);
      running.abort();
      expect(await running.ended()).toBe('stopped');
      await until(() => running.connection.client.status === 'end');
    },
    30_000,
  );

  test('stops when Redis comes back during the stop', async () => {
    const running = await consumer(() => Promise.resolve(), 'down');
    await pause(500);
    running.abort();
    await pause(700);
    await running.proxy.become('up');
    expect(await running.ended()).toBe('stopped');
  }, 30_000);

  test.each([
    { name: 'while Redis answers, a job longer than the limit', work: () => pause(3_500) },
    {
      name: 'the process itself is busy for longer than the limit while Redis answers: the job',
      work: async () => {
        await pause(700);
        const from = performance.now();
        while (performance.now() - from < 2_600);
        await pause(600);
      },
    },
    {
      name: 'Redis is away for a moment during the stop: a job in progress',
      work: () => pause(3_500),
      away: 300,
    },
  ])(
    '$name still finishes and is acknowledged once',
    async ({ work, away }) => {
      let runs = 0;
      let finished = 0;
      const running = await consumer(async () => {
        runs += 1;
        await work();
        finished += 1;
      }, 'up');
      await running.publish();
      await until(() => runs === 1);
      running.abort();
      if (away !== undefined) {
        await pause(500);
        await running.proxy.become('down');
        await pause(away);
        await running.proxy.become('up');
      }
      expect(await running.ended()).toBe('stopped');
      expect(endings()).toBe(0);
      expect([runs, finished]).toEqual([1, 1]);
      expect(await running.harness.counts('core-jobs')).toMatchObject({
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
      });
    },
    30_000,
  );

  test('what waits on a copy of a lost connection fails after the stop signal, before anybody closes it', async () => {
    const proxy = await createTestRedisProxy(redisUrl());
    cleanups.push(() => proxy.close());
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(proxy.url) },
      logger,
    });
    cleanups.push(() => connection.close());
    const copy = connection.client.duplicate();
    copy.on('error', () => undefined);
    const controller = new AbortController();
    connection.endOnStop(controller.signal);
    await copy.ping();
    await proxy.become('down');
    const waiting = copy.ping().then(
      () => 'answered',
      () => 'failed',
    );
    // before the signal a lost connection is tried again without end: nothing fails
    expect(await Promise.race([waiting, pause(3_000).then(() => 'waiting')])).toBe('waiting');
    let planned = 0;
    copy.on('reconnecting', () => {
      planned += 1;
    });
    controller.abort();
    expect(await Promise.race([waiting, pause(NEVER_MS).then(() => 'waiting')])).toBe('failed');
    await until(() => copy.status === 'end');
    // an ended copy does not come back, and the log says once why it was ended
    planned = 0;
    await pause(1_500);
    expect([copy.status, planned, endings()]).toEqual(['end', 0, 1]);
  }, 30_000);

  test('a copy that is ended between two attempts ends, also when Redis comes back', async () => {
    const proxy = await createTestRedisProxy(redisUrl());
    cleanups.push(() => proxy.close());
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(proxy.url) },
      logger,
    });
    cleanups.push(() => connection.close());
    const copy = connection.client.duplicate();
    copy.on('error', () => undefined);
    const controller = new AbortController();
    connection.endOnStop(controller.signal);
    await Promise.all([copy.ping(), connection.client.ping()]);
    await proxy.become('down');
    const waiting = copy.ping().then(
      () => 'answered',
      () => 'failed',
    );
    await until(() => copy.status === 'reconnecting');
    controller.abort();
    // as BullMQ does when a consumer closes
    copy.disconnect();
    await proxy.become('up');
    expect(await Promise.race([waiting, pause(NEVER_MS).then(() => 'waiting')])).toBe('failed');
    await until(() => copy.status === 'end' && connection.client.status === 'ready');
    expect(endings()).toBe(0);
  }, 30_000);
});
