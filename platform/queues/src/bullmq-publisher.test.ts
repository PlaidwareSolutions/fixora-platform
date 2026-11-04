import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  type QueueConstructor,
  type QueueFactory,
  type QueueLike,
  createBullmqEventPublisher,
  createLoggedQueueFactory,
} from './bullmq-publisher.js';
import { createQueueConnection } from './queue-connection.js';

const ID = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e001';
const envelope = {
  event_id: ID,
  event_type: 'fixora.customer_identity.consent_granted',
  event_version: 1,
} as unknown as EventEnvelope;
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});

/** A scripted queue factory: records what is created and added, fails on request. */
function fakeQueues(failure?: Error, held: ReadonlySet<string> = new Set()) {
  const created: { name: string; prefix: string }[] = [];
  const added: { queue: string; name: string; data: unknown; jobId: string }[] = [];
  const closed: string[] = [];
  const factory: QueueFactory = (name, options) => {
    created.push({ name, prefix: options.prefix });
    const queue: QueueLike = {
      add: (jobName, data, opts) => {
        if (failure !== undefined) return Promise.reject(failure);
        added.push({ queue: name, name: jobName, data, jobId: opts.jobId });
        return Promise.resolve({ id: opts.jobId });
      },
      getJob: (jobId) => {
        if (failure !== undefined) return Promise.reject(failure);
        return Promise.resolve(held.has(jobId) ? { id: jobId } : undefined);
      },
      close: () => {
        closed.push(name);
        return Promise.resolve();
      },
    };
    return queue;
  };
  return { factory, created, added, closed };
}

describe('createBullmqEventPublisher over a scripted queue', () => {
  const connection = createQueueConnection({
    config: { REDIS_URL: new SecretValue('redis://127.0.0.1:1') },
    logger,
  });

  test('opens the routed queue once under the environment prefix and adds the envelope with the event id as job id', async () => {
    const queues = fakeQueues();
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'staging',
      logger,
      createQueue: queues.factory,
    });
    await publisher.publish(envelope);
    await publisher.publish({
      ...envelope,
      event_id: '0f6a9a3e-6c2b-4f0e-9b1a-00000000e002',
    });
    expect(queues.created).toEqual([{ name: 'core-jobs', prefix: 'fixora:staging:queue' }]);
    expect(queues.added.map((a) => [a.queue, a.name, a.jobId])).toEqual([
      ['core-jobs', 'event.dispatch', ID],
      ['core-jobs', 'event.dispatch', '0f6a9a3e-6c2b-4f0e-9b1a-00000000e002'],
    ]);
    expect(queues.added[0]?.data).toBe(envelope);
    expect(publisher.queueNameFor('fixora.commerce.payment_captured')).toBe('core-jobs');
    await publisher.close();
    await publisher.close();
    expect(queues.closed).toEqual(['core-jobs']);
    await expect(publisher.publish(envelope)).rejects.toThrow(TypeError);
  });

  test('hasJob (FIX-EVT-003B) is true while Redis holds the job in any state and false once it is gone; a Redis failure is an error, never false', async () => {
    const held = fakeQueues(undefined, new Set([ID]));
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: held.factory,
    });
    await expect(publisher.hasJob(envelope)).resolves.toBe(true);
    await expect(
      publisher.hasJob({ ...envelope, event_id: '0f6a9a3e-6c2b-4f0e-9b1a-00000000e002' }),
    ).resolves.toBe(false);
    await expect(publisher.hasJob({ event_id: 'bad', event_type: 'x' } as never)).rejects.toThrow(
      TypeError,
    );
    await publisher.close();
    await expect(publisher.hasJob(envelope)).rejects.toThrow(TypeError);
    const failing = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: fakeQueues(new Error('ECONNREFUSED 10.0.0.9:6379')).factory,
    });
    const error = await failing.hasJob(envelope).catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('REDIS_UNAVAILABLE');
    expect(JSON.stringify(error)).not.toContain('10.0.0.9');
    await failing.close();
  });

  test('a queue failure is QUEUE_PUBLISH_FAILED with the cause kept off the wire; a bad envelope or connection is a TypeError', async () => {
    const failing = fakeQueues(new Error('ECONNREFUSED 10.0.0.9:6379'));
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: failing.factory,
    });
    const error = await publisher.publish(envelope).catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('QUEUE_PUBLISH_FAILED');
    expect(isAppError(error) && error.retryable).toBe(true);
    expect(JSON.stringify(error)).not.toContain('10.0.0.9');
    await expect(
      publisher.publish({ event_id: 'evt-1', event_type: 'x' } as never),
    ).rejects.toThrow(TypeError);
    await expect(publisher.publish({ event_id: ID, event_type: '' } as never)).rejects.toThrow(
      TypeError,
    );
    expect(() =>
      createBullmqEventPublisher({ connection: {} as never, environment: 'development', logger }),
    ).toThrow(TypeError);
    expect(() =>
      createBullmqEventPublisher({ connection, environment: 'test' as never, logger }),
    ).toThrow(TypeError);
    await publisher.close();
    await connection.close();
  });

  test('the production factory attaches an error listener that reports through the logger, and availability follows the connection state', async () => {
    const sink = createMemorySink();
    const log = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink,
    });
    const listeners: ((error: unknown) => void)[] = [];
    const FakeQueue = class {
      constructor(
        readonly name: string,
        readonly options: { readonly connection: unknown; readonly prefix: string },
      ) {}
      add() {
        return Promise.resolve({});
      }
      close() {
        return Promise.resolve();
      }
      on(_event: 'error', listener: (error: unknown) => void) {
        listeners.push(listener);
        return this;
      }
    } as unknown as QueueConstructor;
    const fresh = createQueueConnection({
      config: { REDIS_URL: new SecretValue('redis://127.0.0.1:1') },
      logger: log,
    }); // the shared one above was closed by the previous test
    const factory = createLoggedQueueFactory(log, FakeQueue);
    const queue = factory('core-jobs', {
      connection: fresh.client,
      prefix: 'fixora:development:queue',
    });
    expect(queue).toBeInstanceOf(FakeQueue);
    expect(listeners).toHaveLength(1);
    listeners[0]?.(new Error('connect ECONNREFUSED 10.0.0.9:6379'));
    expect(sink.records.at(-1)).toMatchObject({
      message: 'queue error',
      queue: 'core-jobs',
      error_code: 'QUEUE_PUBLISH_FAILED',
    });
    expect(JSON.stringify(sink.records)).not.toContain('10.0.0.9');
    const publisher = createBullmqEventPublisher({
      connection: fresh,
      environment: 'development',
      logger,
      createQueue: factory,
    });
    expect(publisher.isAvailable()).toBe(true); // a lazy connection that never tried is not known to be down
    await publisher.close();
    await fresh.close();
    expect(publisher.isAvailable()).toBe(false); // closed
  });
});
