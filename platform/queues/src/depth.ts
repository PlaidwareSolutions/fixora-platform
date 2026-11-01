import type { AppEnvironment } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

import { REDIS_COMMAND_FAILED } from './errors.js';
import type { QueueConnection } from './queue-connection.js';
import { QUEUE_NAMES, type QueueName, queuePrefix } from './topology.js';

/** The job states a depth reading counts (FIX-OBS-003, decision D4): BullMQ's own names. */
export const QUEUE_JOB_STATES = Object.freeze(['waiting', 'active', 'delayed', 'failed'] as const);
export type QueueJobState = (typeof QUEUE_JOB_STATES)[number];

/** One approved queue's job counts at the moment of the reading. */
export interface QueueDepth {
  readonly queue: QueueName;
  readonly counts: Readonly<Record<QueueJobState, number>>;
}

/** What the reader needs from a queue; the BullMQ `Queue` satisfies it, a test stand-in too. */
export interface QueueCounter {
  getJobCounts(...states: QueueJobState[]): Promise<Record<string, number>>;
  close(): Promise<void>;
}

export type QueueCounterFactory = (
  name: QueueName,
  options: { readonly connection: Redis; readonly prefix: string },
) => QueueCounter;

export interface QueueDepthReaderOptions {
  readonly connection: QueueConnection;
  readonly environment: AppEnvironment;
  /** Queue-level errors BullMQ emits are logged here as `REDIS_COMMAND_FAILED`, never printed raw. */
  readonly logger: Logger;
  /** The queue constructor; BullMQ's `Queue` by default, a stand-in under test. */
  readonly createQueue?: QueueCounterFactory;
}

export interface QueueDepthReader {
  /** The counts of every approved queue, in `QUEUE_NAMES` order. A failure is `REDIS_COMMAND_FAILED`. */
  read(): Promise<readonly QueueDepth[]>;
  close(): Promise<void>;
}

function count(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError('readQueueDepth: a job count is not a non-negative integer');
  }
  return value;
}

/**
 * The depth of the approved queues (FIX-OBS-003, decision D4; Initial Deployment Specification
 * section 47, worker queue depth): BullMQ's job counts per state for each queue under the
 * `fixora:{environment}:queue` prefix, read through the adapter that already owns BullMQ. Each queue
 * is opened on first read and kept until `close()`; the queue connection is the caller's and is not
 * closed here. Read-only; no threshold lives here.
 */
export function createQueueDepthReader(options: QueueDepthReaderOptions): QueueDepthReader {
  if (
    !isRecord(options) ||
    !isRecord(options.connection) ||
    typeof options.connection.close !== 'function'
  ) {
    throw new TypeError('createQueueDepthReader: connection must be a QueueConnection');
  }
  if (options.createQueue !== undefined && typeof options.createQueue !== 'function') {
    throw new TypeError('createQueueDepthReader: createQueue must be a function');
  }
  if (!isRecord(options.logger) || typeof options.logger.warn !== 'function') {
    throw new TypeError('createQueueDepthReader: logger must be a Logger');
  }
  const prefix = queuePrefix(options.environment); // refuses a bad environment
  const { connection, logger } = options;
  const createQueue: QueueCounterFactory =
    options.createQueue ??
    ((name, queueOptions) => {
      const queue = new Queue(name, queueOptions);
      queue.on('error', (error: unknown) => {
        logger.warn('queue error', {
          queue: name,
          ...describeError(new AppError(REDIS_COMMAND_FAILED, { cause: error })),
        });
      });
      return queue;
    });
  const queues = new Map<QueueName, QueueCounter>();
  let closed = false;
  const queue = (name: QueueName): QueueCounter => {
    const existing = queues.get(name);
    if (existing !== undefined) return existing;
    const created = createQueue(name, { connection: connection.client, prefix });
    queues.set(name, created);
    return created;
  };
  return Object.freeze({
    async read() {
      if (closed) throw new TypeError('read: the queue depth reader is closed');
      try {
        return Object.freeze(
          await Promise.all(
            QUEUE_NAMES.map(async (name) => {
              const raw = await queue(name).getJobCounts(...QUEUE_JOB_STATES);
              const counts = Object.fromEntries(
                QUEUE_JOB_STATES.map((state) => [state, count(raw[state])]),
              ) as Record<QueueJobState, number>;
              return Object.freeze({ queue: name, counts: Object.freeze(counts) });
            }),
          ),
        );
      } catch (error) {
        throw new AppError(REDIS_COMMAND_FAILED, { cause: error });
      }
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
