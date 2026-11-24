import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { type ObjectStore, createR2ObjectStore } from '@fixora/platform-storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type LocalObjectStore,
  startLocalObjectStore,
} from '../../test-support/local-object-store.js';
import { heifHeader, jpegHeader, pngHeader } from '../../test-support/photo-headers.js';
import { type StubTools, createStubTools } from '../../test-support/stub-ffmpeg.js';
import { checkToolkit, findTool } from './binaries.js';
import { audioArgs, frameArgs, probeArgs } from './ffmpeg-args.js';
import {
  type FfmpegMediaToolkit,
  type FfmpegToolkitOptions,
  createFfmpegMediaToolkit,
} from './ffmpeg-toolkit.js';

/**
 * FIX-DIAG-009 security review M3a: every control of the real toolkit that does not need a real
 * decoder, proved in every run (CI included) with stand-in binaries selected through the same
 * resolution code, a loopback bucket reached through the real R2 adapter, and the real runner.
 */
const BUCKET = 'fixora-test-private';
const CASE = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const VIDEO_KEY = `diagnostics/${CASE}/original/00000000-0000-4000-8000-000000000001`;
const TYPES = ['image/jpeg', 'image/png', 'image/heic', 'video/mp4', 'video/quicktime'];
const SETTINGS: FfmpegToolkitOptions['settings'] = {
  videoCodecs: ['h264', 'hevc'],
  audioCodecs: ['aac', 'opus'],
  maxVideoLongEdge: 1920,
  maxVideoShortEdge: 1080,
  maxImagePixels: 100_000_000,
  frameCount: 8,
  frameMaxEdgePixels: 1280,
  maxDerivedBytes: 1_024,
};
const BOUNDS = { decoders: ['h264', 'hevc', 'aac', 'opus'], maxPixels: 2_073_600 };

describe('the FFmpeg media toolkit with stand-in binaries (no real FFmpeg needed)', () => {
  let tools!: StubTools;
  let bucket!: LocalObjectStore;
  let store!: ObjectStore;
  let workRoot = '';
  let keyCount = 1;

  const put = (bytes: Uint8Array): string => {
    keyCount += 1;
    const key = `diagnostics/${CASE}/original/00000000-0000-4000-8000-${String(keyCount).padStart(12, '0')}`;
    bucket.put(key, bytes, 'application/octet-stream');
    return key;
  };
  const source = (key: string) => ({
    key,
    readUrl: store.signRead({ key, expiresInSeconds: 60 }).url,
  });
  const call = (ms = 20_000) => ({ signal: AbortSignal.timeout(ms) });
  const toolkit = (over: Partial<FfmpegToolkitOptions> = {}): FfmpegMediaToolkit =>
    createFfmpegMediaToolkit({
      binaries: { ffmpeg: join(tools.dir, 'ffmpeg'), ffprobe: join(tools.dir, 'ffprobe') },
      sourceOrigin: bucket.endpoint,
      fetch,
      limits: { allowedContentTypes: TYPES, maxSizeBytes: 100_000, maxDurationSeconds: 60 },
      settings: SETTINGS,
      workRoot,
      ...over,
    });
  const codeOf = (error: unknown) => (isAppError(error) ? error.code : String(error));

  beforeAll(async () => {
    tools = createStubTools();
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
    bucket.put(VIDEO_KEY, new Uint8Array(4_000).fill(1), 'video/mp4');
    workRoot = await mkdtemp(join(tmpdir(), 'fixora-stub-toolkit-'));
  });
  afterAll(async () => {
    tools.remove();
    await bucket.close();
    await rm(workRoot, { recursive: true, force: true });
  });
  beforeEach(() => {
    tools.set({ mode: 'ok' });
    tools.clear();
  });
  // no temp directory survives a call, whatever its outcome
  afterEach(async () => {
    expect(await readdir(workRoot)).toEqual([]);
  });

  test('review m3: the tools come from the explicit directory or fixed system directories, never PATH or node_modules', async () => {
    expect(await findTool('ffmpeg', tools.dir)).toBe(join(tools.dir, 'ffmpeg'));
    const path = process.env.PATH;
    process.env.PATH = tools.dir;
    try {
      const found = await findTool('ffmpeg', undefined);
      expect(found === undefined || found.startsWith('/usr/')).toBe(true);
    } finally {
      process.env.PATH = path;
    }
    await expect(findTool('ffmpeg', join(tools.dir, 'node_modules', '.bin'))).rejects.toThrow(
      TypeError,
    );
    await expect(findTool('ffmpeg', 'relative/bin')).rejects.toThrow(TypeError);
    expect(
      await checkToolkit({ toolDir: join(workRoot, 'none'), decoders: ['h264'], timeoutMs: 5_000 }),
    ).toEqual({ ok: false, missing: ['ffmpeg', 'ffprobe'] });
  });

  test('the start-up check reads the version and the components through the real runner', async () => {
    const check = await checkToolkit({
      toolDir: tools.dir,
      decoders: ['h264', 'hevc', 'aac', 'opus'],
      timeoutMs: 10_000,
    });
    expect(check).toMatchObject({ ok: true, version: '9.9-stub' });
    expect(
      await checkToolkit({ toolDir: tools.dir, decoders: ['vp9'], timeoutMs: 10_000 }),
    ).toEqual({ ok: false, missing: ['decoder vp9'] });
  });

  test('the exact argv of the probe, the frames and the audio runs; an empty environment; the call directory', async () => {
    const kit = toolkit();
    expect(await kit.probe(source(VIDEO_KEY), call())).toEqual({
      ok: true,
      kind: 'video',
      durationSeconds: 4,
    });
    const frames = await kit.extractFrames(source(VIDEO_KEY), call());
    expect(frames).toHaveLength(3);
    const audio = await kit.extractAudio(source(VIDEO_KEY), call());
    expect(audio?.contentType).toBe('audio/wav');
    const runs = tools.runs();
    expect(runs.map((r) => r.tool)).toEqual(['ffprobe', 'ffprobe', 'ffmpeg', 'ffprobe', 'ffmpeg']);
    const [probe, , framesRun, , audioRun] = runs;
    expect(probe?.argv).toEqual(probeArgs(BOUNDS));
    expect(framesRun?.argv).toEqual(
      frameArgs({
        bounds: BOUNDS,
        maxDurationSeconds: 60,
        durationSeconds: 4,
        frameCount: 8,
        maxEdgePixels: 1280,
        maxOutputBytes: 8 * 1_024,
      }),
    );
    expect(audioRun?.argv).toEqual(
      audioArgs({ bounds: BOUNDS, maxDurationSeconds: 60, maxOutputBytes: 1_024 }),
    );
    for (const run of runs) {
      // macOS may add its own launcher variable; nothing of the worker's environment is passed
      expect(run.env.filter((key) => !key.startsWith('__CF'))).toEqual([]);
      expect(run.cwd).toContain('fixora-media-');
      expect(run.argv.join(' ')).not.toContain(CASE);
    }
  });

  test('M1, M4: photos are judged from their headers and never reach the tools', async () => {
    const kit = toolkit();
    expect(await kit.probe(source(put(jpegHeader(4032, 3024))), call())).toEqual({
      ok: true,
      kind: 'image',
      durationSeconds: null,
    });
    expect(await kit.probe(source(put(pngHeader(640, 480))), call())).toMatchObject({
      ok: true,
      kind: 'image',
    });
    // dimension bombs, refused before anything could decode them
    for (const bomb of [jpegHeader(65_535, 65_535), pngHeader(100_000, 100_000)]) {
      expect(await kit.probe(source(put(bomb)), call())).toEqual({
        ok: false,
        reason: 'MEDIA_UNSUPPORTED',
      });
    }
    // HEIC: verified by its container signature, kept as uploaded, never decoded
    expect(await kit.probe(source(put(heifHeader('heic', ['mif1', 'heic']))), call())).toEqual({
      ok: true,
      kind: 'image',
      durationSeconds: null,
      keptAsUploaded: true,
    });
    // a photo type the decision does not allow, or a header that cannot be read
    expect(
      await toolkit({
        limits: {
          allowedContentTypes: ['video/mp4'],
          maxSizeBytes: 100_000,
          maxDurationSeconds: 60,
        },
      }).probe(source(put(heifHeader('heic', ['heic']))), call()),
    ).toEqual({ ok: false, reason: 'MEDIA_UNSUPPORTED' });
    expect(
      await kit.probe(source(put(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))), call()),
    ).toEqual({ ok: false, reason: 'MEDIA_CORRUPT' });
    expect(tools.runs()).toEqual([]);
    // an extraction is never asked of a photo; if it is, it fails, still without a tool run
    await expect(kit.extractFrames(source(put(jpegHeader(10, 10))), call())).rejects.toMatchObject({
      code: 'AI_MEDIA_TOOL_FAILED',
    });
    expect(tools.runs()).toEqual([]);
  });

  test('a link of another origin is refused before any request; a redirect is never followed', async () => {
    const kit = toolkit();
    const gets = bucket.requests('GET');
    const foreign = {
      key: VIDEO_KEY,
      readUrl: new SecretValue(`http://127.0.0.2:9/${BUCKET}/${VIDEO_KEY}?X-Amz-Signature=abc`),
    };
    expect(codeOf(await kit.probe(foreign, call()).catch((e: unknown) => e))).toBe(
      'AI_MEDIA_SOURCE_REFUSED',
    );
    expect(bucket.requests('GET')).toBe(gets);
    bucket.redirectReads(true);
    try {
      expect(codeOf(await kit.probe(source(VIDEO_KEY), call()).catch((e: unknown) => e))).toBe(
        'AI_MEDIA_SOURCE_UNAVAILABLE',
      );
    } finally {
      bucket.redirectReads(false);
    }
    expect(bucket.requests('GET')).toBe(gets + 1);
    expect(tools.runs()).toEqual([]);
  });

  test('the size limit: announced and streamed, the tool is never run', async () => {
    const small = toolkit({
      limits: { allowedContentTypes: TYPES, maxSizeBytes: 1_000, maxDurationSeconds: 60 },
    });
    expect(await small.probe(source(VIDEO_KEY), call())).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    bucket.omitLength(true);
    try {
      expect(await small.probe(source(VIDEO_KEY), call())).toEqual({
        ok: false,
        reason: 'MEDIA_UNSUPPORTED',
      });
    } finally {
      bucket.omitLength(false);
    }
    expect(tools.runs()).toEqual([]);
  });

  test('the step timeout kills the tool: a stable code, the process gone, no file left', async () => {
    tools.set({ mode: 'hang', tool: 'ffprobe' });
    const started = Date.now();
    const error = await toolkit()
      .probe(source(VIDEO_KEY), call(500))
      .catch((e: unknown) => e);
    expect(codeOf(error)).toBe('AI_MEDIA_STEP_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(10_000);
    const pid = tools.runs()[0]?.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  test('bounded output, and the error mapping of a probe and an extraction', async () => {
    const kit = toolkit();
    tools.set({ mode: 'flood', tool: 'ffprobe' });
    expect(await kit.probe(source(VIDEO_KEY), call())).toEqual({
      ok: false,
      reason: 'MEDIA_CORRUPT',
    });
    tools.set({
      mode: 'fail',
      tool: 'ffprobe',
      stderr: "[mpeg4 @ 0x1] Codec (mpeg4) not on whitelist 'h264,hevc,aac,opus'",
    });
    expect(await kit.probe(source(VIDEO_KEY), call())).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    tools.set({ mode: 'fail', tool: 'ffprobe', stderr: 'moov atom not found' });
    expect(await kit.probe(source(VIDEO_KEY), call())).toEqual({
      ok: false,
      reason: 'MEDIA_CORRUPT',
    });
    tools.set({ mode: 'fail', tool: 'ffmpeg' });
    expect(
      codeOf(await kit.extractFrames(source(VIDEO_KEY), call()).catch((e: unknown) => e)),
    ).toBe('AI_MEDIA_TOOL_FAILED');
    tools.set({ mode: 'big-frames', tool: 'ffmpeg' });
    expect(
      codeOf(await kit.extractFrames(source(VIDEO_KEY), call()).catch((e: unknown) => e)),
    ).toBe('AI_MEDIA_OUTPUT_TOO_LARGE');
    tools.set({ mode: 'no-frames', tool: 'ffmpeg' });
    expect(await kit.extractFrames(source(VIDEO_KEY), call())).toEqual([]);
  });

  test('review m5: a file-system failure carries no path in its message', async () => {
    const lost = join(workRoot, 'does-not-exist');
    const error = await toolkit({ workRoot: lost })
      .probe(source(VIDEO_KEY), call())
      .catch((e: unknown) => e);
    expect(codeOf(error)).toBe('AI_MEDIA_TOOL_FAILED');
    expect(`${(error as Error).message} ${JSON.stringify(error)}`).not.toContain(workRoot);
    expect((error as Error).cause).toBeUndefined();
  });

  test('review m6: the self-test runs the real command lines on the embedded clip and names the failing step', async () => {
    await expect(toolkit().selfTest(AbortSignal.timeout(20_000))).resolves.toBeUndefined();
    expect(tools.runs().map((r) => r.tool)).toEqual([
      'ffprobe',
      'ffprobe',
      'ffmpeg',
      'ffprobe',
      'ffmpeg',
    ]);
    tools.set({ mode: 'fail', tool: 'ffmpeg' });
    await expect(toolkit().selfTest(AbortSignal.timeout(20_000))).rejects.toThrow(
      'the media tool self-test failed at frames',
    );
  });
});
