import type { MediaLimits } from '@fixora/domain-diagnosis-ai/application';
import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { optionalStorageSection } from '@fixora/platform-storage';
import { describe, expect, test } from 'vitest';

import {
  PROCESSING_SETTING_KEYS,
  diagnosisProcessingSection,
  diagnosisProcessingSwitchSection,
  mediaProcessingFrom,
} from './processing-config.js';

/**
 * FIX-DIAG-009 plan D-1, D-4, D-5 and section 4 (the configuration matrix): off unless switched on;
 * all-or-none in every state; on needs storage, settings, limits and no provider; refusals name
 * keys, never values.
 */
const RUNTIME = {
  APP_ENV: 'staging',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-ai-worker',
  SERVICE_VERSION: 'test',
};
const STORAGE = {
  R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  R2_BUCKET: 'fixora-staging-private',
  R2_ACCESS_KEY: 'fixture-access-value',
  R2_SECRET_KEY: 'fixture-secret-value',
  STORAGE_SIGNED_URL_TTL_SECONDS: '900',
};
const SETTINGS: Record<(typeof PROCESSING_SETTING_KEYS)[number], string> = {
  DIAGNOSIS_PROCESSING_CONCURRENCY: '1',
  DIAGNOSIS_PROCESSING_MAX_ATTEMPTS: '10',
  DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS: '5000',
  DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS: '120000',
  DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS: '900000',
  DIAGNOSIS_PROCESSING_JOB_RETENTION_MS: '86400000',
  DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS: '180000',
  DIAGNOSIS_PROCESSING_READ_LINK_SECONDS: '600',
  DIAGNOSIS_PROCESSING_FRAME_COUNT: '8',
  DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS: '1280',
  DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE: '1920',
  DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE: '1080',
  DIAGNOSIS_PROCESSING_VIDEO_CODECS: 'h264,hevc',
  DIAGNOSIS_PROCESSING_AUDIO_CODECS: 'aac,opus',
  DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS: '100000000',
  DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES: '8388608',
};
const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4'],
  maxSizeBytes: 524_288_000,
  maxAssetsPerCase: 13,
  maxDurationSeconds: 60,
};

function resolve(
  env: Record<string, string>,
  options: { limits?: MediaLimits | null; aiProvider?: string; environment?: string } = {},
) {
  const { config } = loadServerConfig({
    source: { ...RUNTIME, ...env },
    sections: [optionalStorageSection, diagnosisProcessingSection],
  });
  return mediaProcessingFrom({
    environment: options.environment ?? 'staging',
    processing: config.diagnosisProcessing,
    storage: config.storage,
    limits: options.limits === undefined ? LIMITS : options.limits,
    aiProvider: options.aiProvider ?? 'none',
  });
}

function refusal(work: () => unknown): ConfigError {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).not.toContain('fixture-secret-value');
    expect(text).not.toContain('fixture-access-value');
    return error as ConfigError;
  }
  throw new Error('expected a ConfigError');
}
const keys = (error: ConfigError) => error.findings.map((f) => `${f.code} ${f.key}`);

/** What the start-up loads while the switch is in a given state (review M5). */
function switchOf(env: Record<string, string>) {
  return loadServerConfig({
    source: { ...RUNTIME, ...env },
    sections: [diagnosisProcessingSwitchSection],
  }).config.diagnosisProcessingSwitch.DIAGNOSIS_PROCESSING;
}

describe('the switch section (review M5): the only key read while processing is off', () => {
  test('unset or off whatever else is present, partial or malformed; only off and on are values', () => {
    expect(switchOf({})).toBeUndefined();
    expect(
      switchOf({
        DIAGNOSIS_PROCESSING: 'off',
        R2_ACCOUNT_ID: 'NOT-HEX',
        DIAGNOSIS_PROCESSING_CONCURRENCY: 'many',
      }),
    ).toBe('off');
    expect(() => switchOf({ DIAGNOSIS_PROCESSING: 'yes' })).toThrow(ConfigError);
  });
});

describe('mediaProcessingFrom (the switch on: the configuration matrix)', () => {
  test('everything set: the settings of the media jobs, the toolkit and the store', () => {
    const configured = resolve({ ...STORAGE, ...SETTINGS });
    expect(configured.worker).toEqual({
      concurrency: 1,
      maxAttempts: 10,
      backoffBaseMs: 5_000,
      backoffMaxMs: 120_000,
      jobTimeoutMs: 900_000,
      jobRetentionMs: 86_400_000,
    });
    expect(configured.pipeline).toEqual({ stepTimeoutMs: 180_000, readLinkSeconds: 600 });
    expect(configured.toolkit).toEqual({
      videoCodecs: ['h264', 'hevc'],
      audioCodecs: ['aac', 'opus'],
      maxVideoLongEdge: 1920,
      maxVideoShortEdge: 1080,
      maxImagePixels: 100_000_000,
      frameCount: 8,
      frameMaxEdgePixels: 1280,
      maxDerivedBytes: 8_388_608,
    });
    expect(configured.storage.bucket).toBe('fixora-staging-private');
    expect(configured.limits).toBe(LIMITS);
    expect(configured.toolDir).toBeUndefined();
  });

  test('review m7: production is refused, Production stays unchanged (founder round 20 D-3)', () => {
    const error = refusal(() =>
      resolve({ ...STORAGE, ...SETTINGS }, { environment: 'production' }),
    );
    expect(keys(error)).toEqual(['CONFIG_INVALID DIAGNOSIS_PROCESSING']);
  });

  test('a partial storage set names the absent keys (the seal not yet done)', () => {
    const manifestOnly = {
      R2_ACCOUNT_ID: STORAGE.R2_ACCOUNT_ID,
      R2_BUCKET: STORAGE.R2_BUCKET,
      STORAGE_SIGNED_URL_TTL_SECONDS: '900',
    };
    expect(keys(refusal(() => resolve({ ...manifestOnly, ...SETTINGS })))).toEqual([
      'CONFIG_MISSING R2_ACCESS_KEY',
      'CONFIG_MISSING R2_SECRET_KEY',
    ]);
  });

  test('missing settings and storage are each named', () => {
    const partial: Record<string, string> = { ...SETTINGS };
    delete partial.DIAGNOSIS_PROCESSING_FRAME_COUNT;
    delete partial.DIAGNOSIS_PROCESSING_AUDIO_CODECS;
    expect(keys(refusal(() => resolve({ ...STORAGE, ...partial })))).toEqual([
      'CONFIG_MISSING DIAGNOSIS_PROCESSING_FRAME_COUNT',
      'CONFIG_MISSING DIAGNOSIS_PROCESSING_AUDIO_CODECS',
    ]);
    expect(keys(refusal(() => resolve({})))).toEqual([
      'CONFIG_MISSING R2_ACCOUNT_ID',
      'CONFIG_MISSING R2_BUCKET',
      'CONFIG_MISSING R2_ACCESS_KEY',
      'CONFIG_MISSING R2_SECRET_KEY',
      'CONFIG_MISSING STORAGE_SIGNED_URL_TTL_SECONDS',
      ...PROCESSING_SETTING_KEYS.map((key) => `CONFIG_MISSING ${key}`),
    ]);
  });

  test('m3 (a): without the media limits the start is refused, so the worker never meets LIMITS_NOT_SET', () => {
    expect(keys(refusal(() => resolve({ ...STORAGE, ...SETTINGS }, { limits: null })))).toEqual([
      'CONFIG_MISSING DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES',
      'CONFIG_MISSING DIAGNOSIS_MEDIA_MAX_SIZE_BYTES',
      'CONFIG_MISSING DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE',
      'CONFIG_MISSING DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS',
    ]);
  });

  test('D-5: a provider selected is refused: processing composes no AI provider', () => {
    const error = refusal(() =>
      resolve({ ...STORAGE, ...SETTINGS }, { aiProvider: 'a-selected-provider' }),
    );
    expect(keys(error)).toEqual(['CONFIG_INVALID DIAGNOSIS_AI_PROVIDER']);
    expect(error.findings[0]?.message).toMatch(/OD-W2-09/);
  });

  test('the cross-field rules, the edges, the codec lists and the tool directory', () => {
    const on = { ...STORAGE, ...SETTINGS };
    const one = (extra: Record<string, string>) =>
      keys(refusal(() => resolve({ ...on, ...extra })));
    expect(one({ DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS: '1000' })).toEqual([
      'CONFIG_INVALID DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS',
    ]);
    expect(one({ DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS: '899999' })).toEqual([
      'CONFIG_INVALID DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS',
    ]);
    expect(one({ DIAGNOSIS_PROCESSING_READ_LINK_SECONDS: '901' })).toEqual([
      'CONFIG_INVALID DIAGNOSIS_PROCESSING_READ_LINK_SECONDS',
    ]);
    expect(one({ DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE: '1921' })).toEqual([
      'CONFIG_INVALID DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE',
    ]);
    for (const codecs of ['h264,h264', 'H264', 'h264;rm', 'h264,']) {
      expect(one({ DIAGNOSIS_PROCESSING_VIDEO_CODECS: codecs })).toEqual([
        'CONFIG_INVALID DIAGNOSIS_PROCESSING_VIDEO_CODECS',
      ]);
    }
    expect(one({ DIAGNOSIS_PROCESSING_AUDIO_CODECS: 'aac aac' })).toEqual([
      'CONFIG_INVALID DIAGNOSIS_PROCESSING_AUDIO_CODECS',
    ]);
    for (const dir of ['relative/bin', '/repo/node_modules/.bin', '/opt/../bin']) {
      expect(one({ DIAGNOSIS_PROCESSING_TOOL_DIR: dir })).toEqual([
        'CONFIG_INVALID DIAGNOSIS_PROCESSING_TOOL_DIR',
      ]);
    }
    expect(resolve({ ...on, DIAGNOSIS_PROCESSING_TOOL_DIR: '/opt/homebrew/bin' }).toolDir).toBe(
      '/opt/homebrew/bin',
    );
  });

  test('review m14: one job at once only; a bound outside its section refuses at load', () => {
    expect(() =>
      resolve({ ...STORAGE, ...SETTINGS, DIAGNOSIS_PROCESSING_CONCURRENCY: '2' }),
    ).toThrow(ConfigError);
  });
});
