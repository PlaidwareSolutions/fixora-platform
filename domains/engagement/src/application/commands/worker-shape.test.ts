import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { createEngagementWorker, validateDeliverySettings } from '../../contracts/application.js';

/**
 * FIX-ENG-004 review M-4: the Engagement worker offers exactly three scheduled jobs; the erasure pass
 * is a plain function, so no composition can schedule it by listing the worker's jobs. It may be
 * scheduled only after the owner decides OD-ENG-004-02, together with Identity's pass (runbook gate).
 */
describe('the Engagement worker shape', () => {
  test('three scheduled jobs (the third forwards unsubscribe opt-outs, FIX-ENG-007 D-11), and the erasure pass is not one', () => {
    const settings = validateDeliverySettings(
      { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 },
      {
        maxAttempts: 3,
        settingsVersion: 1,
        backoffBaseMs: 60_000,
        backoffMaxMs: 900_000,
        staleSentAfterMs: 900_000,
      },
    );
    const worker = createEngagementWorker({
      database: { transaction: () => Promise.reject(new Error('no database')) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 't',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      outbox: { append: () => Promise.resolve() } as never,
      jobs: settings.jobs,
      retry: settings.retry,
    });
    const jobs = Object.values(worker).filter(
      (v): v is { name: string; run: unknown } =>
        typeof v === 'object' && v !== null && 'run' in v && 'intervalMs' in v,
    );
    expect(jobs.map((j) => j.name).sort()).toEqual([
      'engagement-marketing-opt-out-forward',
      'engagement-retry-delivery',
      'engagement-send-notification',
    ]);
    expect(typeof worker.runErasureHardDeletePass).toBe('function');
    expect('intervalMs' in worker.runErasureHardDeletePass).toBe(false);
  });
});
