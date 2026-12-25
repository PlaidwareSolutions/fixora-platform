import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { Queue, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { redisSection } from './config.js';
import { createEventJobWorker } from './event-worker.js';
import { type FinishedJobState, createFinishedJobCleaner } from './finished-jobs.js';
import { type QueueConnection, createQueueConnection } from './queue-connection.js';
import { QUEUE_NAMES, type QueueName } from './topology.js';

/**
 * G-PROD-005-1 against the Redis named by `REDIS_URL`; fails closed without it. The queues are quiet:
 * nothing is added to them and nothing finishes on them after the old jobs are in place, which is the
 * case BullMQ's own retention leaves open. "Old" is a real finished job whose two finish times (the job's
 * and the set's score) are moved into the past. Everything lives under this run's own prefix.
 */
const DAY_MS = 86_400_000;
const LIMIT_MS = 29 * DAY_MS;
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const never = new AbortController().signal;

function redisUrl(): string {
  const outcome = redisSection.fields.REDIS_URL.spec.parse(process.env.REDIS_URL ?? '');
  if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}; the suite fails closed`);
  return outcome.value;
}

describe('G-PROD-005-1: finished jobs leave a quiet queue', () => {
  let connection: QueueConnection;
  let prefix = '';
  let queues: Map<QueueName, Queue>;
  const queue = (name: QueueName): Queue => {
    const found = queues.get(name);
    if (found === undefined) throw new Error(`no queue ${name}`);
    return found;
  };

  beforeAll(() => {
    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger,
    });
  });
  beforeEach(() => {
    prefix = `fixora:development:queue:gprod0051-${randomUUID().slice(0, 8)}`;
    queues = new Map(
      QUEUE_NAMES.map((name) => [name, new Queue(name, { connection: connection.client, prefix })]),
    );
  });
  afterEach(async () => {
    for (const each of queues.values()) {
      await each.obliterate({ force: true });
      await each.close();
    }
  });
  afterAll(async () => {
    await connection.close();
  });

  /** A job that really ended in `state`, `ageMs` ago, with `account` in its event. */
  async function finished(
    name: QueueName,
    state: FinishedJobState,
    ageMs: number,
    account: string,
  ): Promise<string> {
    const jobId = randomUUID();
    await queue(name).add('event.dispatch', { envelope: { actor_id: account } }, { jobId });
    const worker = new Worker(name, null, {
      connection: connection.client,
      prefix,
      autorun: false,
    });
    try {
      const job = await worker.getNextJob('test-token', { block: false });
      if (job.id !== jobId) throw new Error('the job was not taken');
      if (state === 'completed') await job.moveToCompleted(null, 'test-token', false);
      else await job.moveToFailed(new Error('it ended badly'), 'test-token', false);
    } finally {
      await worker.close();
    }
    const at = Date.now() - ageMs;
    await connection.client.hset(`${prefix}:${name}:${jobId}`, 'finishedOn', String(at));
    await connection.client.zadd(`${prefix}:${name}:${state}`, at, jobId);
    return jobId;
  }

  /** Every key and value the run holds in Redis, so that a leftover anywhere is seen. */
  async function everything(): Promise<string> {
    const found: string[] = [];
    let cursor = '0';
    do {
      const [next, keys] = await connection.client.scan(cursor, 'MATCH', `${prefix}:*`);
      cursor = next;
      for (const key of keys) {
        const type = await connection.client.type(key);
        const value: unknown =
          type === 'hash'
            ? await connection.client.hgetall(key)
            : type === 'zset'
              ? await connection.client.zrange(key, 0, -1)
              : type === 'list'
                ? await connection.client.lrange(key, 0, -1)
                : type === 'set'
                  ? await connection.client.smembers(key)
                  : type === 'stream'
                    ? await connection.client.xrange(key, '-', '+')
                    : type === 'string'
                      ? await connection.client.get(key)
                      : new Error(`unread type ${type}`);
        if (value instanceof Error) throw value;
        found.push(`${key} ${JSON.stringify(value)}`);
      }
    } while (cursor !== '0');
    return found.join('\n');
  }

  const cleaner = () =>
    createFinishedJobCleaner({ connection, environment: 'development', logger, prefix });

  test('completed and failed jobs past the limit go from all four queues, and nothing keeps the account id', async () => {
    const account = randomUUID();
    for (const name of QUEUE_NAMES) {
      await finished(name, 'completed', 30 * DAY_MS, account);
      await finished(name, 'failed', 30 * DAY_MS, account);
    }
    expect((await everything()).split(account)).toHaveLength(9); // eight jobs hold it
    const clean = cleaner();
    try {
      expect(await clean.clean(LIMIT_MS, never)).toBe(8);
      expect(await everything()).not.toContain(account);
      expect(await clean.clean(LIMIT_MS, never)).toBe(0);
    } finally {
      await clean.close();
    }
  });

  test('the gap this closes: a running worker with a shorter retention leaves the old job on a quiet queue', async () => {
    const old = await finished('core-jobs', 'completed', 31 * DAY_MS, randomUUID());
    const stop = new AbortController();
    const worker = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: {
        concurrency: 1,
        maxAttempts: 1,
        backoffBaseMs: 100,
        backoffMaxMs: 100,
        jobTimeoutMs: 1_000,
        jobRetentionMs: 60_000,
      },
      prefix,
      process: () => Promise.resolve(),
      onExhausted: () => Promise.resolve(),
    });
    const running = worker.run(stop.signal);
    const clean = cleaner();
    try {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await queue('core-jobs').getJob(old)).toBeDefined();
      expect(await clean.clean(LIMIT_MS, never)).toBe(1);
      expect(await queue('core-jobs').getJob(old)).toBeUndefined();
    } finally {
      await clean.close();
      stop.abort();
      await running;
    }
  });

  test('a job inside the limit stays, and waiting, delayed and active jobs stay whatever their age', async () => {
    const recent = [
      await finished('core-jobs', 'completed', 28 * DAY_MS, randomUUID()),
      await finished('core-jobs', 'failed', 28 * DAY_MS, randomUUID()),
    ];
    const timestamp = Date.now() - 60 * DAY_MS;
    const core = queue('core-jobs');
    await core.add('event.dispatch', {}, { jobId: 'taken', timestamp });
    const worker = new Worker('core-jobs', null, {
      connection: connection.client,
      prefix,
      autorun: false,
    });
    const clean = cleaner();
    try {
      expect((await worker.getNextJob('test-token', { block: false })).id).toBe('taken');
      await core.add('event.dispatch', {}, { jobId: 'waits', timestamp });
      await core.add('event.dispatch', {}, { jobId: 'later', timestamp, delay: 90 * DAY_MS });
      expect(await clean.clean(LIMIT_MS, never)).toBe(0);
      expect(
        await core.getJobCounts('completed', 'failed', 'waiting', 'delayed', 'active'),
      ).toEqual({ completed: 1, failed: 1, waiting: 1, delayed: 1, active: 1 });
      for (const id of recent) expect(await core.getJob(id)).toBeDefined();
    } finally {
      await clean.close();
      await worker.close();
    }
  });
});
