import { mkdtemp, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AppError, isAppError } from '@fixora/platform-errors';

import {
  AI_MEDIA_OUTPUT_TOO_LARGE,
  AI_MEDIA_SOURCE_REFUSED,
  AI_MEDIA_SOURCE_UNAVAILABLE,
  AI_MEDIA_STEP_TIMEOUT,
  AI_MEDIA_TOOL_FAILED,
} from '../errors.js';
import type {
  ExtractedObject,
  MediaSource,
  MediaToolkit,
  PortCall,
  ProbeResult,
} from '../ports.js';
import { type MediaToolBinaries, WORK_DIR_PREFIX } from './binaries.js';
import {
  AUDIO_FILE,
  CLEAN_FILE,
  FRAME_FILE,
  INPUT_FILE,
  type InputBounds,
  type RunInput,
  audioArgs,
  cleanCopyArgs,
  decodePixelCap,
  frameArgs,
  inventoryArgs,
  packetArgs,
  probeArgs,
} from './ffmpeg-args.js';
import { IMAGE_HEADER_BYTES, IMAGE_TYPE, sniffImage } from './image-header.js';
import {
  type ProbeRules,
  type ProbeVerdict,
  judgeProbe,
  parseInventory,
  planFromInventory,
  refusalOf,
} from './probe-rules.js';
import { runTool } from './run.js';
import {
  SELF_TEST_CLIP_BASE64,
  SELF_TEST_PORTRAIT_H264_BASE64,
  SELF_TEST_PORTRAIT_HEVC_BASE64,
} from './self-test-fixture.js';

/** The most the stream probe may print: a list of streams, never long for real media. */
const PROBE_OUTPUT_BYTES = 1_048_576;
/**
 * The most the packet probe may print: one short line per video packet (about 20 bytes), so about
 * 200,000 packets, more than an hour at 30 frames a second. Beyond it the video is far too long, and
 * it is refused as such, not as corrupt (review m-C).
 */
const PACKET_OUTPUT_BYTES = 4_194_304;
/** `ffmpeg` writes its outputs to files; it prints nothing on standard output. */
const RUN_OUTPUT_BYTES = 65_536;

/** The values one toolkit is built with; every number comes from configuration (plan D-14). */
export interface FfmpegToolkitOptions {
  readonly binaries: MediaToolBinaries;
  /** The origin every read link must have: the private store's (`r2EndpointOrigin`). */
  readonly sourceOrigin: string;
  /** The HTTP client of the download; the global `fetch` in a deployment. */
  readonly fetch: typeof fetch;
  /** The governed limits (OD-W2-02): types, the largest object, the longest video. */
  readonly limits: {
    readonly allowedContentTypes: readonly string[];
    readonly maxSizeBytes: number;
    readonly maxDurationSeconds: number | null;
  };
  readonly settings: {
    readonly videoCodecs: readonly string[];
    readonly audioCodecs: readonly string[];
    readonly maxVideoLongEdge: number;
    readonly maxVideoShortEdge: number;
    readonly maxImagePixels: number;
    readonly frameCount: number;
    readonly frameMaxEdgePixels: number;
    readonly maxDerivedBytes: number;
  };
  /** Where each call's temp directory is made; the system temp directory in a deployment. */
  readonly workRoot: string;
}

/** The real toolkit, and its start-up self-test (review m6). */
export interface FfmpegMediaToolkit extends MediaToolkit {
  /**
   * Runs the real probe, frame and audio command lines once on the embedded clip; rejects with a
   * fixed message naming the step that failed (an FFmpeg older than the options used fails here, at
   * start-up, not on every asset later).
   */
  selfTest(signal: AbortSignal): Promise<void>;
}

/** Read through a call, so a check after an earlier one is not narrowed away. */
const isAborted = (signal: AbortSignal): boolean => signal.aborted;

/**
 * Any failure that is not already one of ours becomes a fixed, path-free `AI_MEDIA_TOOL_FAILED`
 * (review m5): a Node file-system error names the temp path in its message, so it is never kept as
 * the cause either.
 */
async function pathFree<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isAppError(error)) throw error;
    throw new AppError(AI_MEDIA_TOOL_FAILED);
  }
}

/**
 * The real `MediaToolkit` (FIX-DIAG-009 plan D-7 to D-12, security review M1, M4, m1, m2, m5).
 *
 * Every call refuses a link that is not the private store's; downloads the object (no redirect,
 * stopped at the size limit) into a fresh `mkdtemp` directory; and removes the directory on every
 * path. A photo is judged from its header and never decoded. A video is probed and extracted by
 * FFmpeg under the input bounds of `ffmpeg-args.ts`. An abort of the call's signal (the step timeout)
 * kills the tool. Nothing it raises carries a key, a link, a path or the tool's own text.
 */
export function createFfmpegMediaToolkit(options: FfmpegToolkitOptions): FfmpegMediaToolkit {
  const { binaries, limits, settings } = options;
  for (const [name, value] of Object.entries({
    maxSizeBytes: limits.maxSizeBytes,
    maxVideoLongEdge: settings.maxVideoLongEdge,
    maxVideoShortEdge: settings.maxVideoShortEdge,
    maxImagePixels: settings.maxImagePixels,
    frameCount: settings.frameCount,
    frameMaxEdgePixels: settings.frameMaxEdgePixels,
    maxDerivedBytes: settings.maxDerivedBytes,
    maxDurationSeconds: limits.maxDurationSeconds ?? 0,
  })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`createFfmpegMediaToolkit: ${name} must be a positive integer`);
    }
  }
  const maxDurationSeconds = limits.maxDurationSeconds ?? 0;
  let origin: string;
  try {
    origin = new URL(options.sourceOrigin).origin;
  } catch {
    throw new TypeError('createFfmpegMediaToolkit: sourceOrigin must be a URL origin');
  }
  const rules: ProbeRules = {
    allowedContentTypes: limits.allowedContentTypes,
    videoCodecs: settings.videoCodecs,
    audioCodecs: settings.audioCodecs,
    maxLongEdge: settings.maxVideoLongEdge,
    maxShortEdge: settings.maxVideoShortEdge,
  };
  const bounds: InputBounds = Object.freeze({
    decoders: Object.freeze([...settings.videoCodecs, ...settings.audioCodecs]),
    maxPixels: decodePixelCap(settings.maxVideoLongEdge, settings.maxVideoShortEdge),
  });

  /** Runs `work` in a temp directory of its own; the directory is removed on every path. */
  async function inWorkDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = await pathFree(() => mkdtemp(join(options.workRoot, WORK_DIR_PREFIX)));
    try {
      return await pathFree(() => work(dir));
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Runs `work` on a local copy of the private object; `too-large` when it passes the limit. */
  async function withLocalCopy<T>(
    source: MediaSource,
    call: PortCall,
    work: (dir: string) => Promise<T>,
  ): Promise<T | 'too-large'> {
    let link: URL;
    try {
      link = new URL(source.readUrl.reveal());
    } catch {
      throw new AppError(AI_MEDIA_SOURCE_REFUSED);
    }
    if (link.origin !== origin) throw new AppError(AI_MEDIA_SOURCE_REFUSED);
    return inWorkDir(async (dir) => {
      const fetched = await download(link, join(dir, INPUT_FILE), call.signal);
      if (fetched === 'too-large') return 'too-large';
      return work(dir);
    });
  }

  async function download(
    link: URL,
    path: string,
    signal: AbortSignal,
  ): Promise<'stored' | 'too-large'> {
    if (signal.aborted) throw new AppError(AI_MEDIA_STEP_TIMEOUT);
    let response: Response;
    try {
      response = await options.fetch(link, {
        method: 'GET',
        headers: { 'accept-encoding': 'identity' },
        redirect: 'error',
        signal,
      });
    } catch {
      if (isAborted(signal)) throw new AppError(AI_MEDIA_STEP_TIMEOUT);
      throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE);
    }
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE);
    }
    const declared = response.headers.get('content-length');
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limits.maxSizeBytes) {
      await response.body.cancel().catch(() => undefined);
      return 'too-large';
    }
    // `wx`: the file is new in a directory only this call knows; 0600: only this process reads it
    const file = await open(path, 'wx', 0o600);
    let written = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        written += chunk.byteLength;
        if (written > limits.maxSizeBytes) {
          await response.body.cancel().catch(() => undefined);
          return 'too-large';
        }
        await file.write(chunk);
      }
    } catch (error) {
      if (isAborted(signal)) throw new AppError(AI_MEDIA_STEP_TIMEOUT);
      if (isAppError(error)) throw error;
      throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE);
    } finally {
      await file.close();
    }
    if (written === 0) throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE);
    return 'stored';
  }

  /** The leading bytes of the local copy, for the photo sniffer. */
  async function head(dir: string): Promise<Uint8Array> {
    const file = await open(join(dir, INPUT_FILE), 'r');
    try {
      const buffer = new Uint8Array(IMAGE_HEADER_BYTES);
      const { bytesRead } = await file.read(buffer, 0, IMAGE_HEADER_BYTES, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }

  /** A photo by its header (never decoded), else `undefined`: it is for FFmpeg to judge. */
  async function judgePhoto(dir: string): Promise<ProbeResult | undefined> {
    const image = sniffImage(await head(dir));
    if (image === undefined) return undefined;
    if (!limits.allowedContentTypes.includes(IMAGE_TYPE[image.format])) {
      return { ok: false, reason: 'MEDIA_UNSUPPORTED' };
    }
    if ('malformed' in image) return { ok: false, reason: 'MEDIA_CORRUPT' };
    // M4: verified by its container signature and kept as uploaded; no decoder is relied on
    if (image.format === 'heic') {
      return { ok: true, kind: 'image', durationSeconds: null, keptAsUploaded: true };
    }
    if (image.width * image.height > settings.maxImagePixels) {
      return { ok: false, reason: 'MEDIA_UNSUPPORTED' };
    }
    return { ok: true, kind: 'image', durationSeconds: null };
  }

  /** One ffprobe run on the chosen input; a refusal or a failure is the verdict to return. */
  async function ffprobe(
    dir: string,
    args: readonly string[],
    maxStdoutBytes: number,
    overflowReason: 'MEDIA_CORRUPT' | 'MEDIA_UNSUPPORTED',
    signal: AbortSignal,
  ): Promise<{ readonly stdout: string } | ProbeVerdict> {
    const outcome = await runTool({
      binary: binaries.ffprobe,
      args,
      cwd: dir,
      signal,
      maxStdoutBytes,
    });
    if (outcome.kind === 'aborted') throw new AppError(AI_MEDIA_STEP_TIMEOUT);
    if (outcome.kind === 'unstartable') throw new AppError(AI_MEDIA_TOOL_FAILED);
    if (outcome.kind === 'overflow') return { ok: false, reason: overflowReason };
    if (outcome.code !== 0) return { ok: false, reason: refusalOf(outcome.stderr) };
    return { stdout: outcome.stdout.toString('utf8') };
  }

  /**
   * The video's verdict and the file the extraction reads (review M-A, m-C): FFmpeg's own inventory
   * first (it lists an audio track whose decoder is not accepted, where ffprobe would refuse the whole
   * file); a file with such a track is probed and extracted from a stream copy of the video and its
   * first accepted audio track (nothing decoded by the copy); then the stream probe and the packet
   * probe of the video stream.
   */
  async function prepareVideo(
    dir: string,
    signal: AbortSignal,
  ): Promise<{ readonly verdict: ProbeVerdict; readonly input: RunInput }> {
    const listing = await runTool({
      binary: binaries.ffmpeg,
      args: inventoryArgs(bounds),
      cwd: dir,
      signal,
      maxStdoutBytes: RUN_OUTPUT_BYTES,
    });
    if (listing.kind === 'aborted') throw new AppError(AI_MEDIA_STEP_TIMEOUT);
    if (listing.kind === 'unstartable') throw new AppError(AI_MEDIA_TOOL_FAILED);
    let input: RunInput = INPUT_FILE;
    const streams = listing.kind === 'exited' ? parseInventory(listing.stderr) : undefined;
    if (streams !== undefined) {
      const plan = planFromInventory(streams, rules);
      if (plan.action === 'refuse') {
        return { verdict: { ok: false, reason: 'MEDIA_UNSUPPORTED' }, input };
      }
      if (plan.action === 'clean-copy') {
        try {
          await encode(
            dir,
            cleanCopyArgs({
              bounds,
              audioIndex: plan.audioIndex,
              maxOutputBytes: limits.maxSizeBytes,
            }),
            signal,
          );
        } catch (error) {
          if (isAppError(error) && error.code === AI_MEDIA_STEP_TIMEOUT.code) throw error;
          return { verdict: { ok: false, reason: 'MEDIA_CORRUPT' }, input };
        }
        input = CLEAN_FILE;
      }
    }
    const described = await ffprobe(
      dir,
      probeArgs(bounds, input),
      PROBE_OUTPUT_BYTES,
      'MEDIA_CORRUPT',
      signal,
    );
    if ('ok' in described) return { verdict: described, input };
    const packets = await ffprobe(
      dir,
      packetArgs(bounds, input),
      PACKET_OUTPUT_BYTES,
      'MEDIA_UNSUPPORTED',
      signal,
    );
    if ('ok' in packets) return { verdict: packets, input };
    return { verdict: judgeProbe(described.stdout, packets.stdout, rules), input };
  }

  async function probeVideo(dir: string, signal: AbortSignal): Promise<ProbeVerdict> {
    return (await prepareVideo(dir, signal)).verdict;
  }

  async function encode(dir: string, args: readonly string[], signal: AbortSignal): Promise<void> {
    const outcome = await runTool({
      binary: binaries.ffmpeg,
      args,
      cwd: dir,
      signal,
      maxStdoutBytes: RUN_OUTPUT_BYTES,
    });
    if (outcome.kind === 'aborted') throw new AppError(AI_MEDIA_STEP_TIMEOUT);
    if (outcome.kind !== 'exited' || outcome.code !== 0) throw new AppError(AI_MEDIA_TOOL_FAILED);
  }

  async function readBounded(path: string, contentType: string): Promise<ExtractedObject> {
    const size = (await stat(path)).size;
    if (size === 0) throw new AppError(AI_MEDIA_TOOL_FAILED);
    if (size > settings.maxDerivedBytes) throw new AppError(AI_MEDIA_OUTPUT_TOO_LARGE);
    return Object.freeze({ contentType, bytes: new Uint8Array(await readFile(path)) });
  }

  /** The verdict of a video probe that must have passed before an extraction is asked for. */
  async function acceptedVideo(dir: string, signal: AbortSignal) {
    // the pipeline extracts only after its own probe passed; a change since is a tool failure
    if ((await judgePhoto(dir)) !== undefined) throw new AppError(AI_MEDIA_TOOL_FAILED);
    const { verdict, input } = await prepareVideo(dir, signal);
    if (!verdict.ok) throw new AppError(AI_MEDIA_TOOL_FAILED);
    return { verdict, input };
  }

  async function framesIn(dir: string, signal: AbortSignal): Promise<readonly ExtractedObject[]> {
    const { verdict, input } = await acceptedVideo(dir, signal);
    await encode(
      dir,
      frameArgs({
        bounds,
        input,
        maxDurationSeconds,
        durationSeconds: verdict.durationSeconds,
        frameCount: settings.frameCount,
        maxEdgePixels: settings.frameMaxEdgePixels,
        maxOutputBytes: settings.maxDerivedBytes * settings.frameCount,
      }),
      signal,
    );
    const names = (await readdir(dir)).filter((name) => FRAME_FILE.test(name)).sort();
    if (names.length > settings.frameCount) throw new AppError(AI_MEDIA_TOOL_FAILED);
    const out: ExtractedObject[] = [];
    for (const name of names) out.push(await readBounded(join(dir, name), 'image/jpeg'));
    return Object.freeze(out);
  }

  async function audioIn(dir: string, signal: AbortSignal): Promise<ExtractedObject | null> {
    const { verdict, input } = await acceptedVideo(dir, signal);
    // no accepted audio track (none at all, or only tracks whose decoder is not accepted): the
    // video is processed without derived audio (review M-A)
    if (verdict.audioIndex === null) return null;
    await encode(
      dir,
      audioArgs({
        bounds,
        input,
        audioIndex: verdict.audioIndex,
        maxDurationSeconds,
        maxOutputBytes: settings.maxDerivedBytes,
      }),
      signal,
    );
    return readBounded(join(dir, AUDIO_FILE), 'audio/wav');
  }

  const toolkit: FfmpegMediaToolkit = {
    async probe(source, call): Promise<ProbeResult> {
      const verdict = await withLocalCopy(
        source,
        call,
        async (dir): Promise<ProbeResult> =>
          (await judgePhoto(dir)) ?? (await probeVideo(dir, call.signal)),
      );
      // an object larger than the limit was admitted on stored facts that are not the object's
      if (verdict === 'too-large') return { ok: false, reason: 'MEDIA_UNSUPPORTED' };
      if (!verdict.ok) return { ok: false, reason: verdict.reason };
      return {
        ok: true,
        kind: verdict.kind,
        durationSeconds: verdict.durationSeconds,
        ...(verdict.kind === 'image' && 'keptAsUploaded' in verdict && verdict.keptAsUploaded
          ? { keptAsUploaded: true }
          : {}),
      };
    },

    async extractFrames(source, call): Promise<readonly ExtractedObject[]> {
      const frames = await withLocalCopy(source, call, (dir) => framesIn(dir, call.signal));
      if (frames === 'too-large') throw new AppError(AI_MEDIA_TOOL_FAILED);
      return frames;
    },

    async extractAudio(source, call): Promise<ExtractedObject | null> {
      const track = await withLocalCopy(source, call, (dir) => audioIn(dir, call.signal));
      if (track === 'too-large') throw new AppError(AI_MEDIA_TOOL_FAILED);
      return track;
    },

    async selfTest(signal: AbortSignal): Promise<void> {
      // the clip with audio (probe, frames, audio), then true-portrait 1080x1920 in H.264 and in
      // HEVC (frames): the decode-time pixel cap must admit a legitimate portrait video (review M-B)
      const clips = [
        { name: 'clip', base64: SELF_TEST_CLIP_BASE64, audio: true },
        { name: 'portrait-h264', base64: SELF_TEST_PORTRAIT_H264_BASE64, audio: false },
        { name: 'portrait-hevc', base64: SELF_TEST_PORTRAIT_HEVC_BASE64, audio: false },
      ];
      for (const clip of clips) {
        const failed = await inWorkDir(async (dir): Promise<string | undefined> => {
          await writeFile(join(dir, INPUT_FILE), Buffer.from(clip.base64, 'base64'), {
            flag: 'wx',
            mode: 0o600,
          });
          const verdict = await probeVideo(dir, signal).catch(() => undefined);
          if (verdict?.ok !== true || (clip.audio && !verdict.hasAudio)) return 'probe';
          const frames = await framesIn(dir, signal).catch(() => []);
          if (frames.length === 0) return 'frames';
          if (clip.audio && (await audioIn(dir, signal).catch(() => null)) === null) return 'audio';
          return undefined;
        }).catch(() => 'setup');
        if (failed !== undefined) {
          throw new Error(`the media tool self-test failed at ${failed} (${clip.name})`);
        }
      }
    },
  };
  return Object.freeze(toolkit);
}
