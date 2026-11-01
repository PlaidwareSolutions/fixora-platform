import { AppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { type QueueCounter, QUEUE_JOB_STATES, createQueueDepthReader } from './depth.js';
import type { QueueConnection } from './queue-connection.js';

const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const connection = { client: {}, close: () => Promise.resolve() } as unknown as QueueConnection;

describe('createQueueDepthReader (FIX-OBS-003 D4)', () => {
  test('reads each approved queue under the environment prefix, opening each once, missing states as 0', async () => {
    const opened: { name: string; prefix: string; closed: boolean }[] = [];
    const reader = createQueueDepthReader({
      connection,
      environment: 'staging',
      logger,
      createQueue: (name, options) => {
        const entry = { name, prefix: options.prefix, closed: false };
        opened.push(entry);
        const counter: QueueCounter = {
          getJobCounts: (...states) => {
            expect(states).toEqual([...QUEUE_JOB_STATES]);
            return Promise.resolve(name === 'core-jobs' ? { waiting: 3, failed: 1 } : {});
          },
          close: () => {
            entry.closed = true;
            return Promise.resolve();
          },
        };
        return counter;
      },
    });
    const first = await reader.read();
    await reader.read();
    expect(first[0]).toEqual({
      queue: 'core-jobs',
      counts: {
        waiting: 3,
        prioritized: 0,
        'waiting-children': 0,
        active: 0,
        delayed: 0,
        failed: 1,
      },
    });
    expect(first.map((d) => d.queue)).toEqual([
      'core-jobs',
      'ai-media',
      'notifications',
      'payments',
    ]);
    expect(opened.map((o) => o.prefix)).toEqual(Array(4).fill('fixora:staging:queue'));
    await reader.close();
    expect(opened.every((o) => o.closed)).toBe(true);
    await expect(reader.read()).rejects.toThrow(TypeError);
  });

  test('a failed or malformed reading is REDIS_COMMAND_FAILED; a misconfiguration is refused', async () => {
    const failing = (counts: () => Promise<Record<string, number>>) =>
      createQueueDepthReader({
        connection,
        environment: 'development',
        logger,
        createQueue: () => ({ getJobCounts: counts, close: () => Promise.resolve() }),
      });
    for (const reader of [
      failing(() => Promise.reject(new Error('READONLY host 10.0.0.9'))),
      failing(() => Promise.resolve({ waiting: -1 })),
    ]) {
      const error: unknown = await reader.read().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('REDIS_COMMAND_FAILED');
    }
    expect(() =>
      createQueueDepthReader({ connection: {} as never, environment: 'staging', logger }),
    ).toThrow(TypeError);
    expect(() =>
      createQueueDepthReader({ connection, environment: 'test' as never, logger }),
    ).toThrow(TypeError);
    expect(() =>
      createQueueDepthReader({ connection, environment: 'staging', logger: {} as never }),
    ).toThrow(TypeError);
  });

  test('a queue whose read failed is closed and opened afresh on the next read', async () => {
    let opened = 0;
    let closed = 0;
    const reader = createQueueDepthReader({
      connection,
      environment: 'staging',
      logger,
      createQueue: (name) => {
        opened += 1;
        const broken = name === 'core-jobs' && opened === 1; // its first connect failed for good
        return {
          getJobCounts: () =>
            broken ? Promise.reject(new Error('Connection is closed.')) : Promise.resolve({}),
          close: () => {
            closed += 1;
            return Promise.resolve();
          },
        };
      },
    });
    await expect(reader.read()).rejects.toThrow(AppError);
    expect(closed).toBe(1);
    expect(await reader.read()).toHaveLength(4);
    expect(opened).toBe(5); // four, then core-jobs once more
  });
});
