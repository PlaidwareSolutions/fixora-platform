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

  test('carries the cadence and runs passes as the registered cleanup actor until nothing is left', async () => {
    const calls: { actor: unknown; batchSize: number }[] = [];
    const passes = [
      { examined: 20, deleted: 20, retained: 0 },
      { examined: 3, deleted: 3, retained: 0 },
      { examined: 0, deleted: 0, retained: 0 },
    ];
    const job = createExportCleanupJob({
      settings,
      logger,
      runPass: (options) => {
        calls.push({ actor: options.actor, batchSize: options.batchSize });
        return Promise.resolve(
          passes[calls.length - 1] ?? { examined: 0, deleted: 0, retained: 0 },
        );
      },
    });
    expect([job.name, job.intervalMs, job.runBoundMs]).toEqual([
      PRIVACY_EXPORT_CLEANUP_JOB_NAME,
      300_000,
      60_000,
    ]);
    const result = await job.run(context());
    expect(result).toEqual({
      outcome: 'succeeded',
      summary: { examined: 23, deleted: 23, retained: 0 },
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({
      actor: { type: 'system', id: systemActorId('customer-identity.export-cleanup') },
      batchSize: PRIVACY_EXPORT_CLEANUP_BATCH,
    });
  });

  test('rows a storage failure kept end the run as partial, without spinning', async () => {
    let calls = 0;
    const job = createExportCleanupJob({
      settings,
      logger,
      runPass: () => {
        calls += 1;
        return Promise.resolve({ examined: 5, deleted: 0, retained: 5 });
      },
    });
    expect(await job.run(context())).toEqual({
      outcome: 'partial',
      summary: { examined: 5, deleted: 0, retained: 5 },
    });
    expect(calls).toBe(1);
  });

  test('a stopped scheduler or a used bound runs no pass; a thrown pass is a failed run', async () => {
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
    const failing = createExportCleanupJob({
      settings,
      logger,
      runPass: () => Promise.reject(new Error('storage down')),
    });
    expect(await failing.run(context())).toEqual({
      outcome: 'failed',
      summary: { examined: 0, deleted: 0, retained: 0 },
    });
  });
});
