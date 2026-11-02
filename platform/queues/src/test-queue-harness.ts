import type { AppEnvironment } from '@fixora/platform-config';
import type { Logger } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { type Job, Queue, Worker } from 'bullmq';

import {
  createLoggedQueueFactory,
  type QueueFactory,
  observeQueueErrors,
} from './bullmq-publisher.js';
import { REDIS_COMMAND_FAILED } from './errors.js';
import { assertKeySegment } from './keys.js';
import type { QueueConnection } from './queue-connection.js';
import { QUEUE_NAMES, type QueueName, isQueueName, queuePrefix } from './topology.js';

/**
 * Test-only (lint forbids the `./testing` entry outside test files). A harness for a suite outside
 * this package that must see what the real BullMQ publisher put on a queue, without importing BullMQ
 * itself (the vendor SDK stays behind this package): the Wave 1 readiness proof uses it to take the
 * `event.dispatch` job the outbox dispatcher published and hand it to a test-only consumer. It is not
 * a consumer runner: nothing loops, nothing is scheduled, no processor is registered. A job is taken
 * by hand, exactly as BullMQ's manual-processing API takes it (waiting -> active under a lock token),
 * and then acknowledged (`complete`) or handed back unacknowledged (`release`), which is what a
 * worker that died after its effects committed leaves behind: the same job is delivered again.
 *
 * Everything lives under a run-specific prefix, `fixora:{environment}:queue:{run}`, so the harness can
 * share a Redis server with other suites; `close()` obliterates every approved queue under that
 * prefix and `remainingKeys()` lets the suite prove nothing of its run is left.
 */
export interface TestQueueJob {
  readonly id: string;
  readonly name: string;
  readonly data: unknown;
  /** How many times BullMQ has moved this job to active: 2 on a redelivery. */
  readonly attemptsStarted: number;
  /** Acknowledges the job: it moves to completed. */
  complete(): Promise<void>;
  /** Hands the job back unacknowledged (a lost acknowledgement): it moves to waiting and is delivered again. */
  release(): Promise<void>;
}

export interface TestQueueHarness {
  /** `fixora:{environment}:queue:{run}`. */
  readonly prefix: string;
  /** A `createQueue` for `createBullmqEventPublisher`: BullMQ's queue under the run prefix, errors logged. */
  readonly createQueue: QueueFactory;
  /** Takes the next waiting job of `queue` without blocking, or `undefined` when none waits. */
  takeNext(queue: QueueName): Promise<TestQueueJob | undefined>;
  /** BullMQ's job counts of `queue` under the run prefix. */
  counts(queue: QueueName): Promise<Readonly<Record<string, number>>>;
  /** The Redis keys still under the run prefix (the connection must be open). */
  remainingKeys(): Promise<readonly string[]>;
  /** Obliterates every approved queue under the run prefix and closes what the harness opened, once; not the connection. */
  close(): Promise<void>;
}

export interface TestQueueHarnessOptions {
  readonly connection: QueueConnection;
  readonly environment: AppEnvironment;
  readonly logger: Logger;
  /** A run-specific key segment, for example `wave1-1a2b3c4d`. */
  readonly run: string;
}

const LOCK_TOKEN = 'fixora-test-queue-harness';

export function createTestQueueHarness(options: TestQueueHarnessOptions): TestQueueHarness {
  if (
    !isRecord(options) ||
    !isRecord(options.connection) ||
    typeof options.connection.close !== 'function'
  ) {
    throw new TypeError('createTestQueueHarness: connection must be a QueueConnection');
  }
  if (!isRecord(options.logger) || typeof options.logger.warn !== 'function') {
    throw new TypeError('createTestQueueHarness: logger must be a Logger');
  }
  assertKeySegment(options.run, 'run', 'createTestQueueHarness');
  const prefix = `${queuePrefix(options.environment)}:${options.run}`;
  const { connection, logger } = options;
  const loggedQueue = createLoggedQueueFactory(logger);
  const queues = new Map<QueueName, Queue>();
  const workers = new Map<QueueName, Worker>();
  let tokens = 0;
  let closed = false;
  const assertOpen = (where: string): void => {
    if (closed) throw new TypeError(`${where}: the harness is closed`);
  };

  const queueOf = (name: QueueName): Queue => {
    const existing = queues.get(name);
    if (existing !== undefined) return existing;
    const created = observeQueueErrors(
      new Queue(name, { connection: connection.client, prefix }),
      name,
      logger,
      REDIS_COMMAND_FAILED,
    );
    queues.set(name, created);
    return created;
  };
  const workerOf = (name: QueueName): Worker => {
    const existing = workers.get(name);
    if (existing !== undefined) return existing;
    // no processor and no autorun: BullMQ's manual-processing mode, nothing loops or polls
    const created = observeQueueErrors(
      new Worker(name, null, { connection: connection.client, prefix, autorun: false }),
      name,
      logger,
      REDIS_COMMAND_FAILED,
    );
    workers.set(name, created);
    return created;
  };
  const assertQueue = (name: unknown, where: string): QueueName => {
    if (!isQueueName(name))
      throw new TypeError(`${where}: queue must be one of ${QUEUE_NAMES.join(', ')}`);
    return name;
  };
  const wrap = (job: Job, token: string): TestQueueJob => {
    let settled = false;
    const settle = (where: string): void => {
      if (settled) throw new TypeError(`${where}: the job was already completed or released`);
      settled = true;
    };
    return Object.freeze({
      id: job.id ?? '',
      name: job.name,
      data: job.data as unknown,
      attemptsStarted: job.attemptsStarted,
      async complete() {
        settle('complete');
        await job.moveToCompleted(null, token, false);
      },
      async release() {
        settle('release');
        await job.moveToWait(token);
      },
    });
  };

  const harness: TestQueueHarness = {
    prefix,
    createQueue: (name, queueOptions) =>
      loggedQueue(name, { connection: queueOptions.connection, prefix }),
    async takeNext(name) {
      assertOpen('takeNext');
      const queue = assertQueue(name, 'takeNext');
      tokens += 1;
      const token = `${LOCK_TOKEN}-${String(tokens)}`;
      const job = (await workerOf(queue).getNextJob(token, { block: false })) as Job | undefined;
      return job === undefined ? undefined : wrap(job, token);
    },
    async counts(name) {
      assertOpen('counts');
      const queue = assertQueue(name, 'counts');
      return Object.freeze(
        await queueOf(queue).getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
      );
    },
    async remainingKeys() {
      const found: string[] = [];
      let cursor = '0';
      do {
        const [next, keys] = await connection.client.scan(
          cursor,
          'MATCH',
          `${prefix}:*`,
          'COUNT',
          200,
        );
        cursor = next;
        found.push(...keys);
      } while (cursor !== '0');
      return Object.freeze([...new Set(found)].sort());
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const worker of workers.values()) await worker.close();
      workers.clear();
      for (const name of QUEUE_NAMES) await queueOf(name).obliterate({ force: true });
      for (const queue of queues.values()) await queue.close();
      queues.clear();
    },
  };
  return Object.freeze(harness);
}
