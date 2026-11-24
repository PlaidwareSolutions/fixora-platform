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

  /** The input options every run carries before `-i`, written out literally (review m-D). */
  const IN = [
    '-threads',
    '1',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    'mov,mp4,m4a,3gp,3g2,mj2',
    '-codec_whitelist',
    'h264,hevc,aac,opus',
    '-max_pixels',
    '2088960',
    '-enable_drefs',
    '0',
  ];
  const INVENTORY = ['-nostdin', '-hide_banner', '-loglevel', 'info', ...IN, '-i', 'input'];
  const STREAMS = [
    '-v',
    'error',
    '-hide_banner',
    ...IN,
    '-print_format',
    'json',
    '-show_entries',
    'format=format_name,duration:stream=index,codec_type,codec_name,width,height,duration:stream_disposition=attached_pic',
    '-i',
    'input',
  ];
  const PACKETS = [
    '-v',
    'error',
    '-hide_banner',
    ...IN,
    '-select_streams',
    'V:0',
    '-show_entries',
    'packet=pts_time,duration_time',
    '-print_format',
    'csv=p=0',
    '-i',
    'input',
  ];
  const DECODING = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', ...IN];
  const STRIPPED = ['-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact'];

  test('m-D: the exact argv of every run, written out; an empty environment; the call directory', async () => {
    const kit = toolkit();
    expect(await kit.probe(source(VIDEO_KEY), call())).toEqual({
      ok: true,
      kind: 'video',
      durationSeconds: 4,
    });
    expect(await kit.extractFrames(source(VIDEO_KEY), call())).toHaveLength(3);
    expect((await kit.extractAudio(source(VIDEO_KEY), call()))?.contentType).toBe('audio/wav');
    const runs = tools.runs();
    const prepare = [
      ['ffmpeg', INVENTORY],
      ['ffprobe', STREAMS],
      ['ffprobe', PACKETS],
    ];
    expect(runs.map((r) => [r.tool, r.argv])).toEqual([
      ...prepare,
      ...prepare,
      [
        'ffmpeg',
        [
          ...DECODING,
          '-filter_threads',
          '1',
          '-skip_frame',
          'nokey',
          '-t',
          '60',
          '-i',
          'input',
          '-map',
          '0:V:0',
          '-an',
          '-sn',
          '-dn',
          ...STRIPPED,
          '-flags:v',
          '+bitexact',
          '-vf',
          "select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.500)',scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease",
          '-fps_mode',
          'vfr',
          '-frames:v',
          '8',
          '-fs',
          '8192',
          '-c:v',
          'mjpeg',
          '-q:v',
          '4',
          '-f',
          'image2',
          'frame-%03d.jpg',
        ],
      ],
      ...prepare,
      [
        'ffmpeg',
        [
          ...DECODING,
          '-t',
          '60',
          '-i',
          'input',
          '-map',
          '0:1',
          '-vn',
          '-sn',
          '-dn',
          ...STRIPPED,
          '-flags:a',
          '+bitexact',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-fs',
          '1024',
          '-c:a',
          'pcm_s16le',
          '-f',
          'wav',
          'audio.wav',
        ],
      ],
    ]);
    for (const run of runs) {
      // macOS may add its own launcher variable; nothing of the worker's environment is passed
      expect(run.env.filter((key) => !key.startsWith('__CF'))).toEqual([]);
      expect(run.cwd).toContain('fixora-media-');
      expect(run.argv.join(' ')).not.toContain(CASE);
    }
  });

  test('M-A: an audio track whose decoder is not accepted is ignored: a stream copy of the video and the accepted track is probed and extracted', async () => {
    tools.set({
      mode: 'ok',
      inventory: [
        '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), 640x360 (default)',
        '  Stream #0:1[0x2](und): Audio: pcm_s16le (sowt / 0x74776F73), 44100 Hz (default)',
        '  Stream #0:2[0x3](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz',
        '',
      ].join('\n'),
    });
    expect(await toolkit().probe(source(VIDEO_KEY), call())).toMatchObject({ ok: true });
    const runs = tools.runs();
    expect(runs[1]?.argv).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      ...IN,
      '-i',
      'input',
      '-map',
      '0:V:0',
      '-map',
      '0:2',
      '-c',
      'copy',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-fs',
      '100000',
      '-f',
      'mov',
      'clean.mov',
    ]);
    expect(runs[2]?.argv.at(-1)).toBe('clean.mov');
    expect(runs[3]?.argv.at(-1)).toBe('clean.mov');
  });

  test('M-A: a cover picture or a video codec off the list in the inventory refuses before any probe', async () => {
    for (const line of [
      '  Stream #0:2[0x0]: Video: mjpeg (Baseline), 64x64, 90k tbn (attached pic)',
      '  Stream #0:2[0x3]: Video: vp9, 640x360',
      '  Stream #0:2[0x3]: Subtitle: mov_text (tx3g / 0x67337874)',
    ]) {
      tools.clear();
      tools.set({
        mode: 'ok',
        inventory: `  Stream #0:0[0x1]: Video: h264 (High), 640x360\n${line}\n`,
      });
      expect(await toolkit().probe(source(VIDEO_KEY), call())).toEqual({
        ok: false,
        reason: 'MEDIA_UNSUPPORTED',
      });
      expect(tools.runs().map((r) => r.tool)).toEqual(['ffmpeg']);
    }
  });

  test('m-C: a packet listing past its bound is a video too long, not a corrupt one', async () => {
    tools.set({ mode: 'flood', tool: 'ffprobe' });
    // the flood answers both probes: the stream probe (1 MiB) refuses first as corrupt
    expect(await toolkit().probe(source(VIDEO_KEY), call())).toEqual({
      ok: false,
      reason: 'MEDIA_CORRUPT',
    });
    tools.set({ mode: 'ok', packets: '0.1,0.04\n'.repeat(500_000) });
    expect(await toolkit().probe(source(VIDEO_KEY), call())).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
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
    // three clips (the clip with audio, then 1080x1920 portrait in H.264 and HEVC)
    expect(tools.runs().filter((r) => r.argv.includes('mjpeg'))).toHaveLength(3);
    tools.set({ mode: 'fail', tool: 'ffmpeg' });
    await expect(toolkit().selfTest(AbortSignal.timeout(20_000))).rejects.toThrow(
      'the media tool self-test failed at frames (clip)',
    );
  }, 60_000);
});
