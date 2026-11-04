import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createBullmqEventPublisher } from './bullmq-publisher.js';
import { redisSection } from './config.js';
import {
  type EventJob,
  type EventJobWorkerSettings,
  createEventJobWorker,
} from './event-worker.js';
import { type QueueConnection, createQueueConnection } from './queue-connection.js';
import { createTestQueueHarness, type TestQueueHarness } from './test-queue-harness.js';

/**
 * FIX-ID-004 D8 against a real Redis: the event job worker hands each published `event.dispatch`
 * job to `process` with attempt 1; a failing attempt is delayed and delivered again with the next
 * attempt number; the last attempt's failure reaches `onExhausted` once and completes the job; a
 * job that outlives the timeout fails with `EVENT_CONSUMER_TIMEOUT` and counts as an attempt; and
 * an aborted signal stops consumption. Everything lives under a run-specific prefix.
 */

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') throw new Error('REDIS_URL must name a Redis server');
  const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}`);
  return outcome.value;
}

const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
  level: 'debug',
});
const SETTINGS: EventJobWorkerSettings = {
  concurrency: 2,
  maxAttempts: 3,
  backoffBaseMs: 50,
  backoffMaxMs: 100,
  jobTimeoutMs: 400,
  jobRetentionMs: 60_000,
};

const envelope = (eventType: string) =>
  ({
    event_id: randomUUID(),
    event_type: eventType,
  }) as unknown as EventEnvelope;

async function until(check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('FIX-ID-004 event job worker against a real Redis', () => {
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;

  beforeAll(() => {
    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
    harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `id004-${randomUUID().slice(0, 8)}`,
    });
  });

  afterAll(async () => {
    await harness?.close();
    expect(await harness?.remainingKeys()).toEqual([]);
    await connection?.close();
  });

  test('retries with back-off, records exhaustion once, times out a hung attempt and stops on abort', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    const seen: { type: string; attempt: number; final: boolean }[] = [];
    const exhausted: { type: string; attempt: number; code: string | undefined }[] = [];
    const worker = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: SETTINGS,
      prefix: harness.prefix,
      process(job: EventJob) {
        const type = (job.data as { event_type: string }).event_type;
        seen.push({ type, attempt: job.attempt, final: job.final });
        if (type === 'ok') return Promise.resolve();
        if (type === 'second' && job.attempt >= 2) return Promise.resolve();
        if (type === 'hang') return new Promise(() => undefined);
        return Promise.reject(new Error('handler failed'));
      },
      onExhausted(job, error) {
        exhausted.push({
          type: (job.data as { event_type: string }).event_type,
          attempt: job.attempt,
          code: isAppError(error) ? error.code : undefined,
        });
        return Promise.resolve();
      },
    });
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    for (const type of ['ok', 'second', 'always', 'hang']) await publisher.publish(envelope(type));
    await until(
      () => exhausted.length === 2 && seen.some((s) => s.type === 'second' && s.attempt === 2),
    );
    const attempts = (type: string) => seen.filter((s) => s.type === type).map((s) => s.attempt);
    expect(attempts('ok')).toEqual([1]);
    expect(attempts('second')).toEqual([1, 2]);
    expect(attempts('always')).toEqual([1, 2, 3]);
    expect(attempts('hang')).toEqual([1, 2, 3]);
    expect(seen.filter((s) => s.final).map((s) => s.attempt)).toEqual([3, 3]);
    expect(exhausted.sort((a, b) => a.type.localeCompare(b.type))).toEqual([
      { type: 'always', attempt: 3, code: undefined },
      { type: 'hang', attempt: 3, code: 'EVENT_CONSUMER_TIMEOUT' },
    ]);
    const counts = await harness.counts('core-jobs');
    expect(counts.completed).toBe(4);
    expect(counts.failed).toBe(0);
    controller.abort();
    await running;
    await publisher.publish(envelope('ok'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(attempts('ok')).toEqual([1]);
    await publisher.close();
  });

  test('review A: when the failure record cannot be written the job is not completed; it is delivered again and recorded once the store is back', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    let storeDown = true;
    let deliveries = 0;
    const recorded: string[] = [];
    const worker = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: { ...SETTINGS, maxAttempts: 1 },
      prefix: harness.prefix,
      process(job) {
        // the first test's last publication (after its abort) may still be waiting: not ours
        if ((job.data as { event_type: string }).event_type === 'lost-without-fix') deliveries += 1;
        return Promise.reject(new Error('handler failed'));
      },
      onExhausted(job) {
        if (storeDown) return Promise.reject(new Error('postgres is down'));
        if ((job.data as { event_type: string }).event_type === 'lost-without-fix') {
          recorded.push(job.id);
        }
        return Promise.resolve();
      },
    });
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    await publisher.publish(envelope('lost-without-fix'));
    await until(() => deliveries >= 2);
    // two deliveries failed to record, and the job is still in the queue, not completed
    const during = await harness.counts('core-jobs');
    expect(during.delayed).toBeGreaterThanOrEqual(1);
    expect(during.failed).toBe(0);
    expect(recorded).toEqual([]);
    storeDown = false;
    await until(() => recorded.length === 1);
    await until(async () => (await harness?.counts('core-jobs'))?.delayed === 0);
    expect((await harness.counts('core-jobs')).failed).toBe(0);
    expect(recorded).toHaveLength(1);
    controller.abort();
    await running;
    await publisher.close();
  });
});
