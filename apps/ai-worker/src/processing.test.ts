import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigError, SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { MediaProcessingConfiguration } from './media/processing-config.js';
import { REAL_FFMPEG, TOOL_DIR } from './test-support/test-media.js';
import { createStubTools } from './test-support/stub-ffmpeg.js';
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
    audioCodecs: ['aac', 'opus'],
    maxVideoLongEdge: 1920,
    maxVideoShortEdge: 1080,
    maxImagePixels: 100_000_000,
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
  toolDir: undefined,
};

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
    const error = await composeMediaFromConfiguration(
      { ...PROCESSING, toolDir: join(workRoot, 'empty-bin') },
      { logger, workRoot },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const finding = (error as ConfigError).findings[0];
    expect(finding).toMatchObject({
      code: 'CONFIG_INVALID',
      section: 'diagnosisProcessingSwitch',
      key: 'DIAGNOSIS_PROCESSING',
    });
    expect(finding?.message).toMatch(/missing ffmpeg, ffprobe/);
    expect(finding?.message).toMatch(/RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg/);
    expect(finding?.message).not.toContain(workRoot);
  });

  test('the temp directories of a crashed run are removed first, and nothing else', async () => {
    await mkdir(join(workRoot, 'fixora-media-left-by-a-crash'));
    await mkdir(join(workRoot, 'unrelated'));
    await composeMediaFromConfiguration(
      { ...PROCESSING, toolDir: join(workRoot, 'empty-bin') },
      { logger, workRoot },
    ).catch(() => undefined);
    expect((await readdir(workRoot)).sort()).toEqual(['unrelated']);
  });

  test('review m6: a tool that fails its self-test refuses the start, naming the step', async () => {
    const tools = createStubTools();
    try {
      tools.set({ mode: 'fail', tool: 'ffmpeg' });
      const error = await composeMediaFromConfiguration(
        { ...PROCESSING, toolDir: tools.dir },
        { logger, workRoot },
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings[0]?.message).toMatch(
        /failed its self-test at frames \(clip\); FFmpeg 5\.1 or later/,
      );
      // the stand-in passes it: the start goes on
      tools.set({ mode: 'ok' });
      const composed = await composeMediaFromConfiguration(
        { ...PROCESSING, toolDir: tools.dir },
        { logger, workRoot },
      );
      expect(composed.analysis).toEqual({ mode: 'route-only' });
    } finally {
      tools.remove();
    }
  }, 60_000);

  test.skipIf(!REAL_FFMPEG)(
    'with FFmpeg: route-only orchestration on ai-media, no provider anywhere in the composition',
    async () => {
      const composed = await composeMediaFromConfiguration(
        { ...PROCESSING, toolDir: TOOL_DIR },
        { logger, workRoot },
      );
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
    // starts the real FFmpeg binaries; the default 5 s is too tight on a loaded CI runner
    30_000,
  );
});
