import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigError, SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { MediaProcessingConfiguration } from './media/processing-config.js';
import { findOnPath } from './media/toolkit/binaries.js';
import { composeMediaFromConfiguration } from './processing.js';

/**
 * FIX-DIAG-009 plan D-4, D-5, D-7: the switched-on composition composes route-only orchestration and
 * no provider, refuses the start when FFmpeg is not in the image (naming what is missing, never a
 * path), and removes the temp directories a crashed run left.
 */
const PROCESSING: MediaProcessingConfiguration = {
  worker: {
    concurrency: 1,
    maxAttempts: 10,
    backoffBaseMs: 5_000,
    backoffMaxMs: 120_000,
    jobTimeoutMs: 900_000,
    jobRetentionMs: 86_400_000,
  },
  pipeline: { stepTimeoutMs: 20_000, readLinkSeconds: 600 },
  toolkit: {
    videoCodecs: ['h264', 'hevc'],
    maxVideoPixels: 2_073_600,
    frameCount: 8,
    frameMaxEdgePixels: 1280,
    maxDerivedBytes: 8_388_608,
  },
  storage: {
    accountId: '0123456789abcdef0123456789abcdef',
    bucket: 'fixora-staging-private',
    accessKeyId: new SecretValue('fixture-access-value'),
    secretAccessKey: new SecretValue('fixture-secret-value'),
    signedUrlTtlSeconds: 900,
  },
  limits: {
    allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic', 'video/mp4', 'video/quicktime'],
    maxSizeBytes: 524_288_000,
    maxAssetsPerCase: 13,
    maxDurationSeconds: 60,
  },
};

const ffmpeg = await findOnPath('ffmpeg', process.env.PATH);

describe('composeMediaFromConfiguration', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-ai-worker', service_version: 'test', environment: 'staging' },
    sink,
  });
  let workRoot = '';
  beforeAll(async () => {
    workRoot = await mkdtemp(join(tmpdir(), 'fixora-compose-test-'));
  });
  afterAll(async () => {
    await rm(workRoot, { recursive: true, force: true });
  });

  test('FFmpeg not in the image: the start is refused, naming both binaries and no path', async () => {
    const error = await composeMediaFromConfiguration(PROCESSING, {
      logger,
      pathValue: join(workRoot, 'empty-bin'),
      workRoot,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const finding = (error as ConfigError).findings[0];
    expect(finding).toMatchObject({
      code: 'CONFIG_INVALID',
      section: 'diagnosisProcessing',
      key: 'DIAGNOSIS_PROCESSING',
    });
    expect(finding?.message).toMatch(/missing ffmpeg, ffprobe/);
    expect(finding?.message).toMatch(/RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg/);
    expect(finding?.message).not.toContain(workRoot);
  });

  test('the temp directories of a crashed run are removed first, and nothing else', async () => {
    await mkdir(join(workRoot, 'fixora-media-left-by-a-crash'));
    await mkdir(join(workRoot, 'unrelated'));
    await composeMediaFromConfiguration(PROCESSING, { logger, pathValue: '', workRoot }).catch(
      () => undefined,
    );
    expect((await readdir(workRoot)).sort()).toEqual(['unrelated']);
  });

  test.skipIf(ffmpeg === undefined)(
    'with FFmpeg: route-only orchestration on ai-media, no provider anywhere in the composition',
    async () => {
      const composed = await composeMediaFromConfiguration(PROCESSING, {
        logger,
        pathValue: process.env.PATH,
        workRoot,
      });
      expect(composed.analysis).toEqual({ mode: 'route-only' });
      expect(composed.queue).toBe('ai-media');
      expect(composed.worker).toBe(PROCESSING.worker);
      expect(composed.pipeline).toBe(PROCESSING.pipeline);
      expect(composed.transcription).toBeUndefined();
      expect(composed.store.bucket).toBe('fixora-staging-private');
      const line = sink.records.find((r) => r.message === 'fixora-ai-worker media toolkit');
      expect(line).toMatchObject({ queue: 'ai-media' });
      expect(JSON.stringify(sink.records)).not.toContain('fixture-secret-value');
      expect(JSON.stringify(sink.records)).not.toContain('/');
    },
  );
});
