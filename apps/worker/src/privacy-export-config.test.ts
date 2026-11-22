import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { systemActorId } from '@fixora/platform-events';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  PRIVACY_EXPORT_CLEANUP_BATCH,
  PRIVACY_EXPORT_CLEANUP_JOB_NAME,
  createExportCleanupJob,
  privacyExportIncomplete,
  privacyExportJobSection,
  privacyExportJobSettingsFrom,
} from './privacy-export-config.js';

const base = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};
const load = (extra: Record<string, string>) =>
  loadServerConfig({ source: { ...base, ...extra }, sections: [privacyExportJobSection] }).config
    .privacy_export_job;
const refused = (work: () => unknown): ConfigError => {
  try {
    work();
  } catch (caught) {
    expect(caught).toBeInstanceOf(ConfigError);
    return caught as ConfigError;
  }
  throw new Error('expected a ConfigError');
};

describe('privacyExportJobSection (FIX-ID-006 Part C activation)', () => {
  test('both keys give the cadence; neither gives none', () => {
    expect(
      privacyExportJobSettingsFrom(
        load({
          PRIVACY_EXPORT_JOB_INTERVAL_MS: '300000',
          PRIVACY_EXPORT_JOB_RUN_BOUND_MS: '60000',
        }),
      ),
    ).toEqual({ intervalMs: 300_000, runBoundMs: 60_000 });
    expect(privacyExportJobSettingsFrom(load({}))).toBeUndefined();
  });

  test('one key alone, or a bound not below the interval, is refused by key', () => {
    expect(
      refused(() =>
        privacyExportJobSettingsFrom(load({ PRIVACY_EXPORT_JOB_INTERVAL_MS: '300000' })),
      ).findings.map((f) => f.key),
    ).toEqual(['PRIVACY_EXPORT_JOB_RUN_BOUND_MS']);
    expect(
      refused(() =>
        privacyExportJobSettingsFrom(load({ PRIVACY_EXPORT_JOB_RUN_BOUND_MS: '60000' })),
      ).findings.map((f) => f.key),
    ).toEqual(['PRIVACY_EXPORT_JOB_INTERVAL_MS']);
    expect(
      refused(() =>
        privacyExportJobSettingsFrom(
          load({
            PRIVACY_EXPORT_JOB_INTERVAL_MS: '60000',
            PRIVACY_EXPORT_JOB_RUN_BOUND_MS: '60000',
          }),
        ),
      ).findings.map((f) => [f.code, f.key]),
    ).toEqual([['CONFIG_INVALID', 'PRIVACY_EXPORT_JOB_RUN_BOUND_MS']]);
  });

  test('an incomplete export names one key per missing part', () => {
    expect(
      privacyExportIncomplete(['settings', 'job', 'storage']).findings.map((f) => [
        f.section,
        f.key,
      ]),
    ).toEqual([
      ['privacy_export', 'PRIVACY_EXPORT_FAIL_AFTER_MS'],
      ['privacy_export_job', 'PRIVACY_EXPORT_JOB_INTERVAL_MS'],
      ['storage', 'R2_BUCKET'],
    ]);
  });
});

describe('createExportCleanupJob', () => {
  const settings = { intervalMs: 300_000, runBoundMs: 60_000 };
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });
  const context = (over: Partial<{ aborted: boolean; bound: boolean }> = {}) => {
    const controller = new AbortController();
    if (over.aborted === true) controller.abort();
    return {
      signal: controller.signal,
      correlationId: '00000000-0000-4000-8000-000000000001',
      runBoundMs: settings.runBoundMs,
      boundReached: () => over.bound === true,
    };
  };

  test('carries the cadence and runs exactly one pass as the registered cleanup actor', async () => {
    const calls: { actor: unknown; batchSize: number; hasSignal: boolean }[] = [];
    const job = createExportCleanupJob({
      settings,
      logger,
      runPass: (options) => {
        calls.push({
          actor: options.actor,
          batchSize: options.batchSize,
          hasSignal: options.signal instanceof AbortSignal,
        });
        // a pass that keeps reporting work (the re-sweep of cleaned requests does) must not loop the run
        return Promise.resolve({ examined: 20, deleted: 20, retained: 0 });
      },
    });
    expect([job.name, job.intervalMs, job.runBoundMs]).toEqual([
      PRIVACY_EXPORT_CLEANUP_JOB_NAME,
      300_000,
      60_000,
    ]);
    expect(await job.run(context())).toEqual({
      outcome: 'succeeded',
      summary: { examined: 20, deleted: 20, retained: 0 },
    });
    expect(calls).toEqual([
      {
        actor: { type: 'system', id: systemActorId('customer-identity.export-cleanup') },
        batchSize: PRIVACY_EXPORT_CLEANUP_BATCH,
        hasSignal: true,
      },
    ]);
  });

  test('requests a storage failure kept make the run partial', async () => {
    const job = createExportCleanupJob({
      settings,
      logger,
      runPass: () => Promise.resolve({ examined: 5, deleted: 2, retained: 3 }),
    });
    expect(await job.run(context())).toEqual({
      outcome: 'partial',
      summary: { examined: 5, deleted: 2, retained: 3 },
    });
  });

  test('a stopped scheduler or a used bound runs no pass; a stop during the pass is interrupted; a thrown pass is failed with its code only', async () => {
    let calls = 0;
    const counting = createExportCleanupJob({
      settings,
      logger,
      runPass: () => {
        calls += 1;
        return Promise.resolve({ examined: 0, deleted: 0, retained: 0 });
      },
    });
    expect((await counting.run(context({ aborted: true }))).outcome).toBe('interrupted');
    expect((await counting.run(context({ bound: true }))).outcome).toBe('interrupted');
    expect(calls).toBe(0);

    const controller = new AbortController();
    const stoppedMidway = createExportCleanupJob({
      settings,
      logger,
      runPass: () => {
        controller.abort();
        return Promise.resolve({ examined: 4, deleted: 1, retained: 3 });
      },
    });
    expect(await stoppedMidway.run({ ...context(), signal: controller.signal })).toEqual({
      outcome: 'interrupted',
      summary: { examined: 4, deleted: 1, retained: 3 },
    });

    const sink = createMemorySink();
    const failing = createExportCleanupJob({
      settings,
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink,
      }),
      runPass: () =>
        Promise.reject(
          Object.assign(new Error('secret-ish detail'), { code: 'PROVIDER_REJECTED' }),
        ),
    });
    expect(await failing.run(context())).toEqual({
      outcome: 'failed',
      summary: { examined: 0, deleted: 0, retained: 0 },
    });
    expect(sink.records.at(-1)).toMatchObject({ error_code: 'PROVIDER_REJECTED' });
    expect(JSON.stringify(sink.records)).not.toContain('secret-ish detail');
  });
});
