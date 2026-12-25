import { AppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { type FinishedJobCleaner, REDIS_COMMAND_FAILED } from '@fixora/platform-queues';
import { describe, expect, test } from 'vitest';

import {
  FINISHED_JOB_CLEANUP_SETTINGS,
  FINISHED_JOB_LIMIT_MS,
  createFinishedJobCleanupJob,
} from './finished-jobs.js';

const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
});

function runWith(
  clean: FinishedJobCleaner['clean'],
  { available = true, runBoundMs = 5_000, signal = new AbortController().signal } = {},
) {
  const job = createFinishedJobCleanupJob({
    cleaner: { clean },
    isAvailable: () => available,
    logger,
  });
  return job.run({ signal, correlationId: 'c', runBoundMs, boundReached: () => false });
}

describe('finished-job-cleanup (G-PROD-005-1)', () => {
  test('the age asked for, one interval and one run together stay inside the 30 days of the decision', async () => {
    const { intervalMs, runBoundMs, maxAgeMs } = FINISHED_JOB_CLEANUP_SETTINGS;
    expect(FINISHED_JOB_LIMIT_MS).toBe(2_592_000_000);
    expect(maxAgeMs + intervalMs + runBoundMs).toBeLessThan(FINISHED_JOB_LIMIT_MS);
    const ages: number[] = [];
    const result = await runWith((age) => {
      ages.push(age);
      return Promise.resolve(3);
    });
    expect(result).toEqual({ outcome: 'succeeded', summary: { removed: 3 } });
    expect(ages).toEqual([maxAgeMs]);
  });

  test('Redis unavailable: a failed run that sends no command', async () => {
    const result = await runWith(() => Promise.reject(new Error('must not be asked')), {
      available: false,
    });
    expect(result).toEqual({ outcome: 'failed', summary: { removed: 0 } });
  });

  test('a Redis that never answers ends the run at its bound, and at a stop', async () => {
    const silent = () => new Promise<number>(() => undefined);
    const interrupted = { outcome: 'interrupted', summary: { removed: null } };
    expect(await runWith(silent, { runBoundMs: 20 })).toEqual(interrupted);
    const stop = new AbortController();
    const running = runWith(silent, { signal: stop.signal });
    stop.abort();
    expect(await running).toEqual(interrupted);
  });

  test('a failed command is a failed run, logged by its code', async () => {
    const result = await runWith(() =>
      Promise.reject(new AppError(REDIS_COMMAND_FAILED, { cause: new Error('host 10.0.0.9') })),
    );
    expect(result).toEqual({ outcome: 'failed', summary: { removed: null } });
    expect(JSON.stringify(sink.records)).toContain('REDIS_COMMAND_FAILED');
  });
});
