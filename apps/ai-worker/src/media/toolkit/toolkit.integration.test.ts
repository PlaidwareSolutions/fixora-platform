import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { type ObjectStore, createR2ObjectStore } from '@fixora/platform-storage';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  type LocalObjectStore,
  startLocalObjectStore,
} from '../../test-support/local-object-store.js';
import {
  FFMPEG_ON_PATH,
  FFPROBE_ON_PATH,
  REAL_FFMPEG,
  type TestMediaName,
  makeTestMedia,
} from '../../test-support/test-media.js';
import type { MediaToolkit } from '../ports.js';
import { checkToolkit } from './binaries.js';
import { type FfmpegToolkitOptions, createFfmpegMediaToolkit } from './ffmpeg-toolkit.js';
import { MOV_DEMUXER } from './probe-rules.js';

/**
 * FIX-DIAG-009 acceptance criterion 5 and plan section 3: the real FFmpeg toolkit against a real
 * binary and a loopback stand-in of the private bucket reached through the real R2 adapter. Runs
 * where `ffmpeg` and `ffprobe` are on `PATH`; elsewhere it is skipped with that reason (plan H-1:
 * whether CI provides FFmpeg). No network: every link is the loopback bucket's.
 */
const BUCKET = 'fixora-test-private';
const CASE = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

describe.skipIf(!REAL_FFMPEG)('the FFmpeg media toolkit (real binary, loopback bucket)', () => {
  let bucket: LocalObjectStore | undefined;
  let store: ObjectStore | undefined;
  let media: ReturnType<typeof makeTestMedia>;
  let workRoot = '';
  const keys = new Map<TestMediaName, string>();

  const local = (): LocalObjectStore => {
    if (bucket === undefined) throw new Error('no bucket');
    return bucket;
  };

  function toolkit(over: Partial<FfmpegToolkitOptions> = {}): MediaToolkit {
    return createFfmpegMediaToolkit({
      binaries: { ffmpeg: FFMPEG_ON_PATH ?? '', ffprobe: FFPROBE_ON_PATH ?? '' },
      sourceOrigin: local().endpoint,
      fetch,
      limits: {
        allowedContentTypes: [
          'image/jpeg',
          'image/png',
          'image/heic',
          'video/mp4',
          'video/quicktime',
        ],
        maxSizeBytes: 524_288_000,
        maxDurationSeconds: 60,
      },
      settings: {
        videoCodecs: ['h264', 'hevc'],
        maxVideoPixels: 2_073_600,
        frameCount: 8,
        frameMaxEdgePixels: 320,
        maxDerivedBytes: 8_388_608,
      },
      workRoot,
      ...over,
    });
  }

  const source = (name: TestMediaName) => {
    const key = keys.get(name) ?? '';
    if (store === undefined) throw new Error('no store');
    return { key, readUrl: store.signRead({ key, expiresInSeconds: 60 }).url };
  };
  const call = () => ({ signal: AbortSignal.timeout(60_000) });

  beforeAll(async () => {
    media = makeTestMedia();
    bucket = await startLocalObjectStore(BUCKET);
    store = createR2ObjectStore({
      settings: {
        accountId: '0123456789abcdef0123456789abcdef',
        bucket: BUCKET,
        accessKeyId: new SecretValue('test-access-key'),
        secretAccessKey: new SecretValue('test-secret-key'),
        signedUrlTtlSeconds: 900,
      },
      endpoint: bucket.endpoint,
    });
    workRoot = await mkdtemp(join(tmpdir(), 'fixora-toolkit-test-'));
    let n = 0;
    for (const [name, bytes] of Object.entries(media ?? {})) {
      n += 1;
      const key = `diagnostics/${CASE}/original/00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      keys.set(name as TestMediaName, key);
      bucket.put(key, bytes, 'application/octet-stream');
    }
  }, 180_000);

  afterAll(async () => {
    await bucket?.close();
    await rm(workRoot, { recursive: true, force: true });
  });

  // plan section 3: no temp directory survives a call, whatever its outcome
  afterEach(async () => {
    expect(await readdir(workRoot)).toEqual([]);
  });

  test('the image carries what the toolkit needs: both binaries, the demuxers, H.264 and the two encoders', async () => {
    const check = await checkToolkit({
      pathValue: process.env.PATH,
      demuxers: [MOV_DEMUXER, 'jpeg_pipe', 'png_pipe'],
      videoCodecs: ['h264'],
      timeoutMs: 20_000,
    });
    expect(check.ok).toBe(true);
    const missing = await checkToolkit({
      pathValue: process.env.PATH,
      demuxers: ['no_such_demuxer'],
      videoCodecs: ['no_such_codec'],
      timeoutMs: 20_000,
    });
    expect(missing).toEqual({
      ok: false,
      missing: ['demuxer no_such_demuxer', 'decoder no_such_codec'],
    });
  });

  test('probe: an MP4 and a QuickTime H.264 video are videos with their length; JPEG and PNG are images, whatever was declared', async () => {
    const kit = toolkit();
    const video = await kit.probe(source('video'), call());
    expect(video).toMatchObject({ ok: true, kind: 'video' });
    if (video.ok) expect(video.durationSeconds).toBeCloseTo(4, 0);
    expect(await kit.probe(source('quicktime'), call())).toMatchObject({ ok: true, kind: 'video' });
    expect(await kit.probe(source('jpeg'), call())).toEqual({
      ok: true,
      kind: 'image',
      durationSeconds: null,
    });
    expect(await kit.probe(source('png'), call())).toMatchObject({ ok: true, kind: 'image' });
  });

  test('probe: a 70-second video reports its length (the pipeline refuses it as MEDIA_TOO_LONG)', async () => {
    const long = await toolkit().probe(source('long'), call());
    expect(long).toMatchObject({ ok: true, kind: 'video' });
    if (long.ok) expect(long.durationSeconds).toBeGreaterThan(60);
  });

  test('probe: another codec, above 1080p, a container outside the list, a truncated or random file are rejected with a stable reason', async () => {
    const kit = toolkit();
    expect(await kit.probe(source('mpeg4'), call())).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    expect(await kit.probe(source('above1080p'), call())).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    // the Matroska demuxer is not on the whitelist: no allowed reader can open it
    expect(await kit.probe(source('matroska'), call())).toEqual({
      ok: false,
      reason: 'MEDIA_CORRUPT',
    });
    expect(await kit.probe(source('corrupt'), call())).toEqual({
      ok: false,
      reason: 'MEDIA_CORRUPT',
    });
  });

  test('frames: JPEG key frames, at most the count, each fitting the edge and the byte bound', async () => {
    const frames = await toolkit().extractFrames(source('video'), call());
    expect(frames.length).toBeGreaterThanOrEqual(1);
    expect(frames.length).toBeLessThanOrEqual(8);
    for (const frame of frames) {
      expect(frame.contentType).toBe('image/jpeg');
      expect([...frame.bytes.slice(0, 2)]).toEqual([0xff, 0xd8]);
      expect(frame.bytes.byteLength).toBeLessThanOrEqual(8_388_608);
    }
    const few = await toolkit({
      settings: {
        videoCodecs: ['h264'],
        maxVideoPixels: 2_073_600,
        frameCount: 2,
        frameMaxEdgePixels: 320,
        maxDerivedBytes: 8_388_608,
      },
    }).extractFrames(source('video'), call());
    expect(few.length).toBeLessThanOrEqual(2);
  });

  test('audio: the track as mono 16 kHz WAV; a video with none gives null', async () => {
    const kit = toolkit();
    const track = await kit.extractAudio(source('video'), call());
    expect(track?.contentType).toBe('audio/wav');
    expect(Buffer.from(track?.bytes.slice(0, 4) ?? []).toString('latin1')).toBe('RIFF');
    // 16 kHz mono 16-bit: 32,000 bytes a second, about 4 seconds plus the header
    expect(track?.bytes.byteLength).toBeGreaterThan(100_000);
    expect(track?.bytes.byteLength).toBeLessThan(200_000);
    expect(await kit.extractAudio(source('silent'), call())).toBeNull();
  });

  test('an object larger than the size limit is not read to the end and is rejected at probe', async () => {
    const kit = toolkit({
      limits: {
        allowedContentTypes: ['video/mp4'],
        maxSizeBytes: 1_000,
        maxDurationSeconds: 60,
      },
    });
    expect(await kit.probe(source('video'), call())).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    await expect(kit.extractFrames(source('video'), call())).rejects.toMatchObject({
      code: 'AI_MEDIA_TOOL_FAILED',
    });
  });

  test('an object that does not announce its length is cut off at the size limit while it streams', async () => {
    const kit = toolkit({
      limits: {
        allowedContentTypes: ['video/mp4'],
        maxSizeBytes: 20_000,
        maxDurationSeconds: 60,
      },
    });
    local().omitLength(true);
    try {
      expect(await kit.probe(source('video'), call())).toEqual({
        ok: false,
        reason: 'MEDIA_UNSUPPORTED',
      });
    } finally {
      local().omitLength(false);
    }
  });

  test('a derived object over its bound fails the step with a stable code', async () => {
    const kit = toolkit({
      settings: {
        videoCodecs: ['h264'],
        maxVideoPixels: 2_073_600,
        frameCount: 8,
        frameMaxEdgePixels: 320,
        maxDerivedBytes: 100,
      },
    });
    await expect(kit.extractFrames(source('video'), call())).rejects.toMatchObject({
      code: 'AI_MEDIA_OUTPUT_TOO_LARGE',
    });
  });

  test('a link to any other origin is refused before any request; a failing read is retryable; neither error names the key or link', async () => {
    const kit = toolkit();
    const before = local().requests('GET');
    const foreign = {
      key: keys.get('video') ?? '',
      readUrl: new SecretValue('http://127.0.0.2:9/fixora-test-private/x?X-Amz-Signature=abc'),
    };
    const refused = await kit.probe(foreign, call()).catch((e: unknown) => e);
    expect(isAppError(refused) && refused.code).toBe('AI_MEDIA_SOURCE_REFUSED');
    expect(local().requests('GET')).toBe(before);
    local().failReads(1);
    const failed = await kit.probe(source('video'), call()).catch((e: unknown) => e);
    expect(isAppError(failed) && failed.code).toBe('AI_MEDIA_SOURCE_UNAVAILABLE');
    for (const error of [refused, failed]) {
      const text = `${(error as Error).message} ${JSON.stringify(error)}`;
      expect(text).not.toContain(CASE);
      expect(text).not.toContain('X-Amz');
      expect(text).not.toContain(workRoot);
    }
  });

  test('an abort (the step timeout) stops the call as AI_MEDIA_STEP_TIMEOUT and leaves no file', async () => {
    const controller = new AbortController();
    const running = toolkit().extractFrames(source('long'), { signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 5);
    const error = await running.catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('AI_MEDIA_STEP_TIMEOUT');
  });
});

test.runIf(!REAL_FFMPEG)(
  'the FFmpeg toolkit suite is skipped: ffmpeg or ffprobe is not on PATH',
  () => {
    expect(REAL_FFMPEG).toBe(false);
  },
);
