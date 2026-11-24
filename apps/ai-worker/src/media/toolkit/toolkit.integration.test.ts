import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
import { jpegHeader, pngHeader } from '../../test-support/photo-headers.js';
import {
  FFMPEG,
  FFPROBE,
  REAL_FFMPEG,
  TOOL_DIR,
  type TestMediaName,
  makeTestMedia,
} from '../../test-support/test-media.js';
import { checkToolkit } from './binaries.js';
import {
  type FfmpegMediaToolkit,
  type FfmpegToolkitOptions,
  createFfmpegMediaToolkit,
} from './ffmpeg-toolkit.js';
import { sniffImage } from './image-header.js';

/**
 * FIX-DIAG-009 acceptance criterion 5, security review M1, M4, m1, m2, m6: the real toolkit against
 * a real FFmpeg and a loopback stand-in of the private bucket reached through the real R2 adapter,
 * including crafted inputs (built in the test from FFmpeg's own test sources, never third-party
 * media). Runs where `ffmpeg` and `ffprobe` are in the fixed system directories (or the explicit
 * local-development directory); elsewhere it is skipped with that reason. The controls that need no
 * decoder are proved in every run by `toolkit-stub.test.ts`.
 */
const BUCKET = 'fixora-test-private';
const CASE = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const TYPES = ['image/jpeg', 'image/png', 'image/heic', 'video/mp4', 'video/quicktime'];
const SETTINGS: FfmpegToolkitOptions['settings'] = {
  videoCodecs: ['h264', 'hevc'],
  audioCodecs: ['aac', 'opus'],
  maxVideoLongEdge: 1920,
  maxVideoShortEdge: 1080,
  maxImagePixels: 100_000_000,
  frameCount: 8,
  frameMaxEdgePixels: 320,
  maxDerivedBytes: 8_388_608,
};
const UNSUPPORTED = { ok: false, reason: 'MEDIA_UNSUPPORTED' };
type Name = TestMediaName | 'jpegBomb' | 'pngBomb';

describe.skipIf(!REAL_FFMPEG)('the FFmpeg media toolkit (real binary, loopback bucket)', () => {
  let bucket: LocalObjectStore | undefined;
  let store: ObjectStore | undefined;
  let media: ReturnType<typeof makeTestMedia>;
  let workRoot = '';
  let fifoDir = '';
  const keys = new Map<Name, string>();

  const local = (): LocalObjectStore => {
    if (bucket === undefined) throw new Error('no bucket');
    return bucket;
  };
  function toolkit(over: Partial<FfmpegToolkitOptions> = {}): FfmpegMediaToolkit {
    return createFfmpegMediaToolkit({
      binaries: { ffmpeg: FFMPEG ?? '', ffprobe: FFPROBE ?? '' },
      sourceOrigin: local().endpoint,
      fetch,
      limits: { allowedContentTypes: TYPES, maxSizeBytes: 524_288_000, maxDurationSeconds: 60 },
      settings: SETTINGS,
      workRoot,
      ...over,
    });
  }
  const source = (name: Name) => {
    const key = keys.get(name) ?? '';
    if (store === undefined) throw new Error('no store');
    return { key, readUrl: store.signRead({ key, expiresInSeconds: 60 }).url };
  };
  const call = () => ({ signal: AbortSignal.timeout(60_000) });
  const codeOf = (error: unknown) => (isAppError(error) ? error.code : String(error));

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
    fifoDir = await mkdtemp(join(tmpdir(), 'fixora-fifo-'));
    const all: Record<string, Uint8Array> = {
      ...media,
      jpegBomb: jpegHeader(65_535, 65_535),
      pngBomb: pngHeader(100_000, 100_000),
    };
    let n = 0;
    for (const [name, bytes] of Object.entries(all)) {
      n += 1;
      const key = `diagnostics/${CASE}/original/00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      keys.set(name as Name, key);
      bucket.put(key, bytes, 'application/octet-stream');
    }
  }, 300_000);

  afterAll(async () => {
    await bucket?.close();
    await rm(workRoot, { recursive: true, force: true });
    await rm(fifoDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    expect(await readdir(workRoot)).toEqual([]);
  });

  test('the image carries what the toolkit needs, and the self-test passes on the real command lines', async () => {
    const check = await checkToolkit({
      toolDir: TOOL_DIR,
      decoders: ['h264', 'hevc', 'aac', 'opus'],
      timeoutMs: 20_000,
    });
    expect(check.ok).toBe(true);
    await expect(toolkit().selfTest(AbortSignal.timeout(30_000))).resolves.toBeUndefined();
  });

  test('accepted videos: MP4 with AAC, QuickTime, MP4 with Opus; a 70-second video reports its length', async () => {
    const kit = toolkit();
    const video = await kit.probe(source('video'), call());
    expect(video).toMatchObject({ ok: true, kind: 'video' });
    if (video.ok) expect(video.durationSeconds).toBeCloseTo(4, 0);
    expect(await kit.probe(source('quicktime'), call())).toMatchObject({ ok: true, kind: 'video' });
    expect(await kit.probe(source('opus'), call())).toMatchObject({ ok: true, kind: 'video' });
    const long = await kit.probe(source('long'), call());
    expect(long).toMatchObject({ ok: true });
    if (long.ok) expect(long.durationSeconds).toBeGreaterThan(60);
  });

  test('M1: a header that understates the length is not believed (the packets say 70 s)', async () => {
    const verdict = await toolkit().probe(source('understated'), call());
    expect(verdict).toMatchObject({ ok: true, kind: 'video' });
    if (verdict.ok) expect(verdict.durationSeconds).toBeGreaterThan(60);
  });

  test('M1: a codec off the list in an allowed container, above 1080p, a 3840x540 strip (m12), an attached picture, another container: unsupported', async () => {
    const kit = toolkit();
    for (const name of ['mpeg4', 'above1080p', 'wide540', 'cover', 'matroska'] as const) {
      expect(await kit.probe(source(name), call()), name).toEqual(UNSUPPORTED);
    }
  });

  test('M1: a container with no stream, a non-video file sent as video, a truncated file: corrupt', async () => {
    const kit = toolkit();
    for (const name of ['zeroStreams', 'notVideo', 'corrupt'] as const) {
      expect(await kit.probe(source(name), call()), name).toEqual({
        ok: false,
        reason: 'MEDIA_CORRUPT',
      });
    }
  });

  test('M1: a stream that grows past the pixel cap mid-way is never decoded beyond the cap', async () => {
    const kit = toolkit({ settings: { ...SETTINGS, frameMaxEdgePixels: 4_096 } });
    // the probe sees the first 320x240 parameters: the cap at decode time is what stops the rest
    expect(await kit.probe(source('resolutionChange'), call())).toMatchObject({ ok: true });
    const frames = await kit
      .extractFrames(source('resolutionChange'), call())
      .catch((e: unknown) => e);
    // the file has two key frames, at 0 s (320x240) and 2 s (2560x1440). FFmpeg keeps the output
    // size of the first frame, so the evidence is the count: with the cap the second key frame is
    // never decoded and only the first is kept (or the run fails); without it both would be
    if (Array.isArray(frames)) {
      expect(frames).toHaveLength(1);
      const header = sniffImage((frames as { bytes: Uint8Array }[])[0]?.bytes ?? new Uint8Array(0));
      expect(header).toMatchObject({ format: 'jpeg', width: 320, height: 240 });
    } else {
      expect(codeOf(frames)).toBe('AI_MEDIA_TOOL_FAILED');
    }
  });

  test('M1: an external reference is never opened (the positive control proves the file asks for one)', async () => {
    const reference = join(fifoDir, 'run');
    await mkdir(reference);
    await writeFile(join(reference, 'input'), media?.externalReference ?? new Uint8Array(0));
    expect(spawnSync('mkfifo', [join(reference, 'fifo')]).status).toBe(0);
    // positive control: with references enabled, ffprobe blocks opening the FIFO the file names
    const control = spawn(
      FFPROBE ?? '',
      [
        '-v',
        'quiet',
        '-protocol_whitelist',
        'file',
        '-enable_drefs',
        '1',
        '-show_streams',
        '-i',
        'input',
      ],
      { cwd: reference, stdio: 'ignore' },
    );
    const exited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, 3_000);
      control.on('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    control.kill('SIGKILL');
    expect(exited).toBe(false);
    // the toolkit's runs finish without opening it (a blocked open would hang to the timeout)
    const started = Date.now();
    const kit = toolkit();
    await kit.probe(source('externalReference'), call()).catch(() => undefined);
    await kit.extractFrames(source('externalReference'), call()).catch(() => undefined);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);

  test('frames: JPEG key frames of the video, at most the count, within the edge', async () => {
    const frames = await toolkit().extractFrames(source('video'), call());
    expect(frames.length).toBeGreaterThanOrEqual(1);
    expect(frames.length).toBeLessThanOrEqual(8);
    for (const frame of frames) {
      expect(frame.contentType).toBe('image/jpeg');
      const header = sniffImage(frame.bytes);
      expect(header).toMatchObject({ format: 'jpeg' });
      if (header !== undefined && 'width' in header) {
        expect(Math.max(header.width, header.height)).toBeLessThanOrEqual(320);
      }
    }
  });

  test('audio: mono 16 kHz WAV; a video with none gives null; an Opus track is read', async () => {
    const kit = toolkit();
    const track = await kit.extractAudio(source('video'), call());
    expect(Buffer.from(track?.bytes.slice(0, 4) ?? []).toString('latin1')).toBe('RIFF');
    expect(track?.bytes.byteLength).toBeGreaterThan(100_000);
    expect(track?.bytes.byteLength).toBeLessThan(200_000);
    expect(await kit.extractAudio(source('silent'), call())).toBeNull();
    expect((await kit.extractAudio(source('opus'), call()))?.contentType).toBe('audio/wav');
  });

  test('m2: no title, comment, location or encoder tag of the source reaches a derived object', async () => {
    const kit = toolkit();
    const frames = await kit.extractFrames(source('tagged'), call());
    const track = await kit.extractAudio(source('tagged'), call());
    const derived = [...frames.map((f) => f.bytes), track?.bytes ?? new Uint8Array(0)];
    expect(derived.length).toBeGreaterThan(1);
    for (const bytes of derived) {
      const text = Buffer.from(bytes).toString('latin1');
      expect(text).not.toContain('SECRET');
      expect(text).not.toContain('+29.7604');
      expect(text).not.toContain('Lavf');
      expect(text).not.toContain('Lavc');
    }
  });

  test('m1: the output stops at its byte bound on disk; the duration bound stops decoding', async () => {
    const tiny = toolkit({ settings: { ...SETTINGS, maxDerivedBytes: 100 } });
    expect(
      codeOf(await tiny.extractAudio(source('video'), call()).catch((e: unknown) => e)),
    ).toMatch(/AI_MEDIA_OUTPUT_TOO_LARGE|AI_MEDIA_TOOL_FAILED/);
    // the 70-second file under a 10-second limit: decoding stops at 10 s whatever the selection keeps
    const short = toolkit({
      limits: { allowedContentTypes: TYPES, maxSizeBytes: 524_288_000, maxDurationSeconds: 10 },
      settings: { ...SETTINGS, frameCount: 60 },
    });
    const frames = await short.extractFrames(source('long'), call());
    expect(frames.length).toBeGreaterThanOrEqual(1);
    // the long file has a key frame every 250 frames (10 s at 25 fps): within 10 s, one only
    expect(frames.length).toBeLessThanOrEqual(2);
  });

  test('M-A: LPCM only in a MOV: a video without derived audio; the probe still lists the streams', async () => {
    const kit = toolkit();
    expect(await kit.probe(source('pcmOnly'), call())).toMatchObject({ ok: true, kind: 'video' });
    expect((await kit.extractFrames(source('pcmOnly'), call())).length).toBeGreaterThanOrEqual(1);
    expect(await kit.extractAudio(source('pcmOnly'), call())).toBeNull();
  });

  test('M-A: AAC first and an AC-3 second track, and the reverse: the AAC track is the one extracted', async () => {
    const kit = toolkit();
    for (const name of ['aacThenAc3', 'ac3ThenAac'] as const) {
      expect(await kit.probe(source(name), call()), name).toMatchObject({
        ok: true,
        kind: 'video',
      });
      const track = await kit.extractAudio(source(name), call());
      expect(track?.contentType, name).toBe('audio/wav');
      expect(Buffer.from(track?.bytes.slice(0, 4) ?? []).toString('latin1'), name).toBe('RIFF');
    }
  });

  test('M-B: exactly 1920x1080 and 1080x1920, H.264 and HEVC, are probed and their frames decoded', async () => {
    const kit = toolkit({ settings: { ...SETTINGS, frameMaxEdgePixels: 1920 } });
    for (const name of [
      'landscapeH264',
      'portraitH264',
      'landscapeHevc',
      'portraitHevc',
    ] as const) {
      expect(await kit.probe(source(name), call()), name).toMatchObject({
        ok: true,
        kind: 'video',
      });
      const frames = await kit.extractFrames(source(name), call());
      expect(frames.length, name).toBeGreaterThanOrEqual(1);
      const header = sniffImage(frames[0]?.bytes ?? new Uint8Array(0));
      if (header !== undefined && 'width' in header) {
        expect(
          [header.width, header.height].sort((a, b) => a - b),
          name,
        ).toEqual([1080, 1920]);
      }
    }
  });

  test('M-B: just over either edge is refused by the probe rule', async () => {
    const kit = toolkit();
    for (const name of ['overLongEdge', 'overShortEdge'] as const) {
      expect(await kit.probe(source(name), call()), name).toEqual(UNSUPPORTED);
    }
  });

  test('m-C: a legitimate 30-minute video is reported with its length (too long for the pipeline), never corrupt', async () => {
    const verdict = await toolkit().probe(source('veryLong'), call());
    expect(verdict).toMatchObject({ ok: true, kind: 'video' });
    if (verdict.ok) expect(verdict.durationSeconds).toBeGreaterThan(1_700);
  });

  test('M4: photo dimension bombs are refused through the real toolkit, never decoded', async () => {
    const kit = toolkit();
    expect(await kit.probe(source('jpegBomb'), call())).toEqual(UNSUPPORTED);
    expect(await kit.probe(source('pngBomb'), call())).toEqual(UNSUPPORTED);
  });
});

test.runIf(!REAL_FFMPEG)(
  'the FFmpeg toolkit suite is skipped: ffmpeg or ffprobe is not in /usr/bin, /usr/local/bin or DIAGNOSIS_PROCESSING_TOOL_DIR',
  () => {
    expect(REAL_FFMPEG).toBe(false);
  },
);
