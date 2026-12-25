import { AppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  FINISHED_JOB_BATCH,
  type FinishedJobQueueFactory,
  createFinishedJobCleaner,
} from './finished-jobs.js';
import type { QueueConnection } from './queue-connection.js';

const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const connection = { client: {}, close: () => Promise.resolve() } as unknown as QueueConnection;
const never = new AbortController().signal;
const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => String(i));
const cleanerWith = (createQueue: FinishedJobQueueFactory) =>
  createFinishedJobCleaner({ connection, environment: 'staging', logger, createQueue });

describe('createFinishedJobCleaner (G-PROD-005-1)', () => {
  test('asks every approved queue for both ended states under the environment prefix, a full batch again', async () => {
    const asked: string[] = [];
    let closed = 0;
    let full = 2;
    const cleaner = cleanerWith((name, options) => ({
      clean: (graceMs, limit, state) => {
        asked.push(`${options.prefix} ${name} ${state} ${String(graceMs)}`);
        expect(limit).toBe(FINISHED_JOB_BATCH);
        if (name !== 'core-jobs' || state !== 'completed' || full === 0) {
          return Promise.resolve(ids(1));
        }
        full -= 1;
        return Promise.resolve(ids(FINISHED_JOB_BATCH));
      },
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    }));
    expect(await cleaner.clean(500, never)).toBe(2 * FINISHED_JOB_BATCH + 8);
    const line = (name: string, state: string) => `fixora:staging:queue ${name} ${state} 500`;
    expect(asked).toEqual([
      line('core-jobs', 'completed'),
      line('core-jobs', 'completed'),
      line('core-jobs', 'completed'),
      line('core-jobs', 'failed'),
      ...['ai-media', 'notifications', 'payments'].flatMap((name) => [
        line(name, 'completed'),
        line(name, 'failed'),
      ]),
    ]);
    await cleaner.close();
    await cleaner.close();
    expect(closed).toBe(4);
    await expect(cleaner.clean(500, never)).rejects.toThrow(TypeError);
  });

  test('a stop ends it between two commands and answers what was removed', async () => {
    const stop = new AbortController();
    let commands = 0;
    const cleaner = cleanerWith(() => ({
      clean: () => {
        commands += 1;
        if (commands === 2) stop.abort();
        return Promise.resolve(ids(FINISHED_JOB_BATCH));
      },
      close: () => Promise.resolve(),
    }));
    expect(await cleaner.clean(500, stop.signal)).toBe(2 * FINISHED_JOB_BATCH);
    expect(commands).toBe(2);
  });

  test('a failed command is REDIS_COMMAND_FAILED, and its queue is opened afresh the next time', async () => {
    let opened = 0;
    let closed = 0;
    const cleaner = cleanerWith(() => {
      opened += 1;
      const broken = opened === 1;
      return {
        clean: () =>
          broken ? Promise.reject(new Error('Connection is closed.')) : Promise.resolve([]),
        close: () => {
          closed += 1;
          return Promise.resolve();
        },
      };
    });
    const error: unknown = await cleaner.clean(500, never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('REDIS_COMMAND_FAILED');
    expect(closed).toBe(1);
    expect(await cleaner.clean(500, never)).toBe(0);
    expect(opened).toBe(5);
  });

  test('a misconfiguration and an age that is not a positive whole number are refused', async () => {
    const create = (options: object) => () =>
      createFinishedJobCleaner({ connection, environment: 'staging', logger, ...options });
    expect(create({ connection: {} })).toThrow(TypeError);
    expect(create({ environment: 'test' })).toThrow(TypeError);
    expect(create({ logger: {} })).toThrow(TypeError);
    const cleaner = cleanerWith(() => {
      throw new Error('no queue may be opened');
    });
    for (const age of [0, -1, 1.5, Number.NaN]) {
      await expect(cleaner.clean(age, never)).rejects.toThrow(TypeError);
    }
  });
});
