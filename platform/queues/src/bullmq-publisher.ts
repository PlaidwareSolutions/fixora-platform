import type { EventEnvelope } from '@fixora/event-types';
import type { AppEnvironment } from '@fixora/platform-config';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import { type Logger, describeError } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';
import { type Job, Queue } from 'bullmq';
import type { Redis } from 'ioredis';

import { QUEUE_PUBLISH_FAILED, normalizeRedisFailure } from './errors.js';
import type { QueueConnection } from './queue-connection.js';
import { MAX_STALLED_COUNT } from './event-worker.js';
import { EVENT_DISPATCH_JOB, type QueueName, queuePrefix, queuesFor } from './topology.js';

/** The two things the publisher needs from a queue; the BullMQ `Queue` satisfies it, a test stand-in too. */
export interface QueueLike {
  add(name: string, data: unknown, options: { readonly jobId: string }): Promise<unknown>;
  /** The BullMQ job with this id in any state, or `undefined` when Redis holds none (FIX-EVT-003B). */
  getJob(jobId: string): Promise<unknown>;
  close(): Promise<void>;
}

export type QueueFactory = (
  name: QueueName,
  options: { readonly connection: Redis; readonly prefix: string },
) => QueueLike;

export interface BullmqEventPublisherOptions {
  readonly connection: QueueConnection;
  readonly environment: AppEnvironment;
  /** Queue-level errors BullMQ emits are logged here as `QUEUE_PUBLISH_FAILED`, never printed raw. */
  readonly logger: Logger;
  /** The queue constructor; BullMQ's `Queue` by default, a stand-in under test. */
  readonly createQueue?: QueueFactory;
}

/** A job that ended as failed in Redis: nobody takes it again. Names and numbers, never a payload. */
export interface FailedQueueJob {
  /** How often it was started, at least 1. */
  readonly attempts: number;
  /** Whether it lost its worker more often than the stall limit allows. */
  readonly stalled: boolean;
  readonly failedAt: Date;
}

/** The `EventPublisher` of `@fixora/platform-outbox` over BullMQ, plus the close the bootstrap calls. */
export interface EventQueuePublisher {
  /**
   * Adds the event's job to every queue its type routes to, or to the one `queue` named (the
   * redispatch sweep, for the queue that lost it; G-OPS-004-7). A queue outside the type's route is a
   * `TypeError`. A failure part way leaves the jobs already added; publishing again is safe, since a
   * queue ignores an id it holds.
   */
  publish(envelope: EventEnvelope, queue?: QueueName): Promise<void>;
  /** `false` while the connection is reconnecting or ended, so a dispatcher can skip a tick instead of burning attempts. */
  isAvailable(): boolean;
  /** The queues a given event type is published to, for assertions and operators. */
  queueNamesFor(eventType: string): readonly QueueName[];
  /**
   * Whether Redis still holds the job of `envelope` on `queue` in any state (waiting, delayed, active,
   * completed or failed within the retention): a read-only lookup by the event id. Each queue of the
   * event's route holds a job of its own, so the queue is always named. `false` is a lost
   * job (FIX-EVT-003B D1). A Redis failure is `REDIS_UNAVAILABLE` or `REDIS_COMMAND_FAILED`, never
   * `false`.
   */
  hasJob(envelope: EventEnvelope, queue: QueueName): Promise<boolean>;
  /**
   * The job of `envelope` on `queue` if it ended as failed, otherwise `undefined` (also when Redis
   * holds none). Read-only, with the errors of `hasJob`. Such a job is never delivered again, so its
   * failure record has to exist.
   */
  findFailedJob(envelope: EventEnvelope, queue: QueueName): Promise<FailedQueueJob | undefined>;
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertEnvelopeIdentity(
  envelope: unknown,
  where: string,
): asserts envelope is EventEnvelope {
  if (
    !isRecord(envelope) ||
    typeof envelope.event_id !== 'string' ||
    !UUID.test(envelope.event_id) ||
    typeof envelope.event_type !== 'string' ||
    envelope.event_type === ''
  ) {
    throw new TypeError(
      `${where}: envelope must carry a lower-case uuid event_id and an event_type`,
    );
  }
}

/** A minimal view of the BullMQ `Queue` constructor, injectable so the listener wiring is unit-testable. */
export type QueueConstructor = new (
  name: string,
  options: { readonly connection: Redis; readonly prefix: string },
) => QueueLike & { on(event: 'error', listener: (error: unknown) => void): unknown };

/**
 * The production queue factory: BullMQ's `Queue` with an `error` listener that reports through the
 * structured logger. Without a listener BullMQ prints the raw error to standard error (host and port
 * included) outside any log record.
 */
export function createLoggedQueueFactory(
  logger: Logger,
  QueueCtor: QueueConstructor = Queue,
): QueueFactory {
  return (name, options) =>
    observeQueueErrors(
      new QueueCtor(name, { connection: options.connection, prefix: options.prefix }),
      name,
      logger,
      QUEUE_PUBLISH_FAILED,
    );
}

/**
 * Reports a BullMQ queue's `error` events through the structured logger as `definition`, so they are
 * never printed raw (host and port included). Internal: the publisher and the depth reader share it.
 */
export function observeQueueErrors<
  Q extends { on(event: 'error', listener: (error: unknown) => void): unknown },
>(queue: Q, name: QueueName, logger: Logger, definition: ErrorDefinition): Q {
  queue.on('error', (error: unknown) => {
    logger.warn('queue error', {
      queue: name,
      ...describeError(new AppError(definition, { cause: error })),
    });
  });
  return queue;
}

/** Connection states in which a publish would only burn an attempt. */
const UNAVAILABLE_STATES: ReadonlySet<string> = new Set(['reconnecting', 'close', 'end']);

/** Refuses a queue the event's type is not routed to: a job there would have no reader. */
function assertRouted(envelope: EventEnvelope, queue: QueueName, where: string): void {
  if (!queuesFor(envelope.event_type).includes(queue)) {
    throw new TypeError(`${where}: the queue is not on the route of the event type`);
  }
}

/**
 * Publishes a validated envelope as one `event.dispatch` job on each queue its type routes to, with
 * the event id as the job id: BullMQ ignores an id it already holds, so the outbox dispatcher's
 * republish after an interrupted tick is a no-op (FIX-EVT-003, decisions D3 and D5). A queue is
 * opened on first use under the `fixora:{environment}:queue` prefix. Any failure is
 * `QUEUE_PUBLISH_FAILED` with the cause attached and never serialised.
 */
export function createBullmqEventPublisher(
  options: BullmqEventPublisherOptions,
): EventQueuePublisher {
  if (
    !isRecord(options) ||
    !isRecord(options.connection) ||
    typeof options.connection.close !== 'function'
  ) {
    throw new TypeError('createBullmqEventPublisher: connection must be a QueueConnection');
  }
  if (options.createQueue !== undefined && typeof options.createQueue !== 'function') {
    throw new TypeError('createBullmqEventPublisher: createQueue must be a function');
  }
  if (!isRecord(options.logger) || typeof options.logger.warn !== 'function') {
    throw new TypeError('createBullmqEventPublisher: logger must be a Logger');
  }
  const prefix = queuePrefix(options.environment); // refuses a bad environment
  const createQueue = options.createQueue ?? createLoggedQueueFactory(options.logger);
  const { connection } = options;
  const queues = new Map<QueueName, QueueLike>();
  let closed = false;
  const queue = (name: QueueName): QueueLike => {
    const existing = queues.get(name);
    if (existing !== undefined) return existing;
    const created = createQueue(name, { connection: connection.client, prefix });
    queues.set(name, created);
    return created;
  };
  const publisher: EventQueuePublisher = {
    queueNamesFor: (eventType) => queuesFor(eventType),
    isAvailable: () => !closed && !UNAVAILABLE_STATES.has(connection.client.status),
    async publish(envelope, only) {
      if (closed) throw new TypeError('publish: the publisher is closed');
      assertEnvelopeIdentity(envelope, 'publish');
      if (only !== undefined) assertRouted(envelope, only, 'publish');
      const names = only === undefined ? queuesFor(envelope.event_type) : [only];
      try {
        for (const name of names) {
          await queue(name).add(EVENT_DISPATCH_JOB, envelope, { jobId: envelope.event_id });
        }
      } catch (error) {
        throw new AppError(QUEUE_PUBLISH_FAILED, { cause: error });
      }
    },
    async hasJob(envelope, on) {
      if (closed) throw new TypeError('hasJob: the publisher is closed');
      assertEnvelopeIdentity(envelope, 'hasJob');
      assertRouted(envelope, on, 'hasJob');
      try {
        const job = await queue(on).getJob(envelope.event_id);
        return job !== undefined && job !== null;
      } catch (error) {
        throw normalizeRedisFailure(error);
      }
    },
    async findFailedJob(envelope, on) {
      if (closed) throw new TypeError('findFailedJob: the publisher is closed');
      assertEnvelopeIdentity(envelope, 'findFailedJob');
      assertRouted(envelope, on, 'findFailedJob');
      try {
        const job = (await queue(on).getJob(envelope.event_id)) as Job | null | undefined;
        if (job === undefined || job === null || (await job.getState()) !== 'failed') {
          return undefined;
        }
        return Object.freeze({
          attempts: Math.max(job.attemptsStarted, 1),
          stalled: job.stalledCounter > MAX_STALLED_COUNT,
          failedAt: new Date(job.finishedOn ?? job.timestamp),
        });
      } catch (error) {
        throw normalizeRedisFailure(error);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      const open = [...queues.values()];
      queues.clear();
      await Promise.allSettled(open.map((q) => q.close()));
    },
  };
  return Object.freeze(publisher);
}
