import type { AppEnvironment } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import type { Logger } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

import { observeQueueErrors } from './bullmq-publisher.js';
import { REDIS_COMMAND_FAILED } from './errors.js';
import type { QueueConnection } from './queue-connection.js';
import { QUEUE_NAMES, type QueueName, queuePrefix } from './topology.js';

/** The two states a job ends in; only these are ever removed here. */
export const FINISHED_JOB_STATES = Object.freeze(['completed', 'failed'] as const);
export type FinishedJobState = (typeof FINISHED_JOB_STATES)[number];

/** Jobs removed by one command, so a large backlog never blocks Redis. */
export const FINISHED_JOB_BATCH = 1_000;

/** What the cleaner needs from a queue; the BullMQ `Queue` satisfies it, a test stand-in too. */
export interface FinishedJobQueue {
  /** Removes jobs in `state` that finished more than `graceMs` ago; answers their ids. */
  clean(graceMs: number, limit: number, state: FinishedJobState): Promise<readonly string[]>;
  close(): Promise<void>;
}

export type FinishedJobQueueFactory = (
  name: QueueName,
  options: { readonly connection: Redis; readonly prefix: string },
) => FinishedJobQueue;

export interface FinishedJobCleanerOptions {
  readonly connection: QueueConnection;
  readonly environment: AppEnvironment;
  /** Queue-level errors BullMQ emits are logged here as `REDIS_COMMAND_FAILED`, never printed raw. */
  readonly logger: Logger;
  /** Test-only: a prefix replacing `fixora:{environment}:queue`, so a suite runs under its own. */
  readonly prefix?: string;
  /** The queue constructor; BullMQ's `Queue` by default, a stand-in under test. */
  readonly createQueue?: FinishedJobQueueFactory;
}

export interface FinishedJobCleaner {
  /**
   * Removes the completed and failed jobs of every approved queue that finished more than `maxAgeMs`
   * ago, and answers how many. Stops between commands once `signal` aborts. Failure is
   * `REDIS_COMMAND_FAILED`; what was removed stays removed, and a repeat goes on from there.
   */
  clean(maxAgeMs: number, signal: AbortSignal): Promise<number>;
  close(): Promise<void>;
}

/**
 * The age limit of finished jobs (G-PROD-005-1; owner decision of 2026-12-24: a finished job may keep an
 * account id for at most 30 days). A finished job holds its whole event. BullMQ applies a worker's own
 * retention (`removeOnComplete`, `removeOnFail`) only when another job of that queue finishes, so on a
 * queue with no traffic, or no worker, an old job would stay. This asks every approved queue itself. Waiting,
 * delayed and active jobs are never touched, and `platform.job_failures` is not Redis: the records a
 * person has to handle are unaffected. The connection is the caller's and is not closed here.
 */
export function createFinishedJobCleaner(options: FinishedJobCleanerOptions): FinishedJobCleaner {
  if (
    !isRecord(options) ||
    !isRecord(options.connection) ||
    typeof options.connection.close !== 'function'
  ) {
    throw new TypeError('createFinishedJobCleaner: connection must be a QueueConnection');
  }
  if (!isRecord(options.logger) || typeof options.logger.warn !== 'function') {
    throw new TypeError('createFinishedJobCleaner: logger must be a Logger');
  }
  const environmentPrefix = queuePrefix(options.environment); // refuses a bad environment
  const prefix = options.prefix ?? environmentPrefix;
  const { connection, logger } = options;
  const createQueue: FinishedJobQueueFactory =
    options.createQueue ??
    ((name, queueOptions) =>
      observeQueueErrors(new Queue(name, queueOptions), name, logger, REDIS_COMMAND_FAILED));
  const queues = new Map<QueueName, FinishedJobQueue>();
  let closed = false;
  const queue = (name: QueueName): FinishedJobQueue => {
    const existing = queues.get(name);
    if (existing !== undefined) return existing;
    const created = createQueue(name, { connection: connection.client, prefix });
    queues.set(name, created);
    return created;
  };
  return Object.freeze({
    async clean(maxAgeMs: number, signal: AbortSignal) {
      if (closed) throw new TypeError('clean: the finished-job cleaner is closed');
      if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) {
        throw new TypeError('clean: maxAgeMs must be a positive integer');
      }
      let removed = 0;
      for (const name of QUEUE_NAMES) {
        for (const state of FINISHED_JOB_STATES) {
          let last = FINISHED_JOB_BATCH;
          while (last >= FINISHED_JOB_BATCH) {
            if (signal.aborted) return removed;
            const opened = queue(name);
            try {
              last = (await opened.clean(maxAgeMs, FINISHED_JOB_BATCH, state)).length;
            } catch (error) {
              // a BullMQ queue whose first connect failed keeps that failure: the next call opens a
              // fresh one (as the depth reader does)
              if (queues.get(name) === opened) queues.delete(name);
              void opened.close().catch(() => undefined);
              throw new AppError(REDIS_COMMAND_FAILED, { cause: error });
            }
            removed += last;
          }
        }
      }
      return removed;
    },
    async close() {
      if (closed) return;
      closed = true;
      const open = [...queues.values()];
      queues.clear();
      await Promise.allSettled(open.map((q) => q.close()));
    },
  });
}
