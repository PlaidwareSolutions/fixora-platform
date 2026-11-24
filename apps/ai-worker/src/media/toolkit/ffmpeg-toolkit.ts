import { mkdtemp, open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { AppError } from '@fixora/platform-errors';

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
  FRAME_FILE,
  INPUT_FILE,
  audioArgs,
  frameArgs,
  probeArgs,
} from './ffmpeg-args.js';
import { type ProbeRules, type ProbeVerdict, demuxersFor, judgeProbe } from './probe-rules.js';
import { runTool } from './run.js';

/** The most `ffprobe` may print for one object; a larger answer is not a media file we accept. */
const PROBE_OUTPUT_BYTES = 1_048_576;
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
    readonly maxVideoPixels: number;
    readonly frameCount: number;
    readonly frameMaxEdgePixels: number;
    readonly maxDerivedBytes: number;
  };
  /** Where each call's temp directory is made; the system temp directory in a deployment. */
  readonly workRoot: string;
}

/** Read through a call, so a check after an earlier one is not narrowed away. */
const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const isNodeError = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'code' in error;

/**
 * The real `MediaToolkit` (FIX-DIAG-009 plan D-7 to D-12): FFmpeg and ffprobe as system binaries,
 * each run on a local copy of the private object in a temp directory of its own.
 *
 * Every call: refuses a link that is not the private store's; downloads the object (no redirect,
 * stopped at the size limit) into a fresh `mkdtemp` directory; runs the tool there with the file
 * protocol only and the allowed demuxers only; and removes the directory on every path, success,
 * failure or abort. An abort of the call's signal (the step timeout) kills the tool. Nothing it
 * raises carries a key, a link, a path or the tool's own text.
 */
export function createFfmpegMediaToolkit(options: FfmpegToolkitOptions): MediaToolkit {
  const { binaries, limits, settings } = options;
  const demuxers = demuxersFor(limits.allowedContentTypes);
  if (demuxers.length === 0) {
    throw new TypeError(
      'createFfmpegMediaToolkit: no allowed content type is one the toolkit reads',
    );
  }
  for (const [name, value] of Object.entries({
    maxSizeBytes: limits.maxSizeBytes,
    maxVideoPixels: settings.maxVideoPixels,
    frameCount: settings.frameCount,
    frameMaxEdgePixels: settings.frameMaxEdgePixels,
    maxDerivedBytes: settings.maxDerivedBytes,
  })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`createFfmpegMediaToolkit: ${name} must be a positive integer`);
    }
  }
  let origin: string;
  try {
    origin = new URL(options.sourceOrigin).origin;
  } catch {
    throw new TypeError('createFfmpegMediaToolkit: sourceOrigin must be a URL origin');
  }
  const rules: ProbeRules = {
    allowedContentTypes: limits.allowedContentTypes,
    videoCodecs: settings.videoCodecs,
    maxVideoPixels: settings.maxVideoPixels,
  };

  /** Runs `work` in a temp directory of its own holding the downloaded object; always cleaned. */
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
    const dir = await mkdtemp(join(options.workRoot, WORK_DIR_PREFIX));
    try {
      const fetched = await download(link, join(dir, INPUT_FILE), call.signal);
      if (fetched === 'too-large') return 'too-large';
      return await work(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
    } catch (cause) {
      if (isAborted(signal)) throw new AppError(AI_MEDIA_STEP_TIMEOUT);
      throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE, { cause });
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
    } catch (cause) {
      if (isAborted(signal)) throw new AppError(AI_MEDIA_STEP_TIMEOUT);
      throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE, { cause });
    } finally {
      await file.close();
    }
    if (written === 0) throw new AppError(AI_MEDIA_SOURCE_UNAVAILABLE);
    return 'stored';
  }

  async function probeIn(dir: string, signal: AbortSignal): Promise<ProbeVerdict> {
    const outcome = await runTool({
      binary: binaries.ffprobe,
      args: probeArgs(demuxers),
      cwd: dir,
      signal,
      maxStdoutBytes: PROBE_OUTPUT_BYTES,
    });
    if (outcome.kind === 'aborted') throw new AppError(AI_MEDIA_STEP_TIMEOUT);
    if (outcome.kind === 'unstartable') throw new AppError(AI_MEDIA_TOOL_FAILED);
    // a file the reader cannot parse, or one that floods the answer, is not media we accept
    if (outcome.kind === 'overflow' || outcome.code !== 0) {
      return { ok: false, reason: 'MEDIA_CORRUPT' };
    }
    return judgeProbe(outcome.stdout.toString('utf8'), rules);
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
    let size: number;
    try {
      size = (await stat(path)).size;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') throw new AppError(AI_MEDIA_TOOL_FAILED);
      throw error;
    }
    if (size === 0) throw new AppError(AI_MEDIA_TOOL_FAILED);
    if (size > settings.maxDerivedBytes) throw new AppError(AI_MEDIA_OUTPUT_TOO_LARGE);
    return Object.freeze({ contentType, bytes: new Uint8Array(await readFile(path)) });
  }

  /** The verdict of a probe that must have passed before an extraction is asked for. */
  async function acceptedVideo(dir: string, signal: AbortSignal) {
    const verdict = await probeIn(dir, signal);
    // the pipeline extracts only after its own probe passed; a change since is a tool failure
    if (!verdict.ok || verdict.kind !== 'video') throw new AppError(AI_MEDIA_TOOL_FAILED);
    return verdict;
  }

  const toolkit: MediaToolkit = {
    async probe(source, call): Promise<ProbeResult> {
      const verdict = await withLocalCopy(source, call, (dir) => probeIn(dir, call.signal));
      // an object larger than the limit was admitted on stored facts that are not the object's
      if (verdict === 'too-large') return { ok: false, reason: 'MEDIA_UNSUPPORTED' };
      if (!verdict.ok) return { ok: false, reason: verdict.reason };
      return { ok: true, kind: verdict.kind, durationSeconds: verdict.durationSeconds };
    },

    async extractFrames(source, call): Promise<readonly ExtractedObject[]> {
      const frames = await withLocalCopy(source, call, async (dir) => {
        const verdict = await acceptedVideo(dir, call.signal);
        await encode(
          dir,
          frameArgs({
            demuxers,
            maxDurationSeconds: limits.maxDurationSeconds,
            durationSeconds: verdict.durationSeconds,
            frameCount: settings.frameCount,
            maxEdgePixels: settings.frameMaxEdgePixels,
          }),
          call.signal,
        );
        const names = (await readdir(dir)).filter((name) => FRAME_FILE.test(name)).sort();
        if (names.length > settings.frameCount) throw new AppError(AI_MEDIA_TOOL_FAILED);
        const out: ExtractedObject[] = [];
        for (const name of names) out.push(await readBounded(join(dir, name), 'image/jpeg'));
        return out;
      });
      if (frames === 'too-large') throw new AppError(AI_MEDIA_TOOL_FAILED);
      return Object.freeze(frames);
    },

    async extractAudio(source, call): Promise<ExtractedObject | null> {
      const track = await withLocalCopy(source, call, async (dir) => {
        const verdict = await acceptedVideo(dir, call.signal);
        if (!verdict.hasAudio) return null;
        await encode(
          dir,
          audioArgs({ demuxers, maxDurationSeconds: limits.maxDurationSeconds }),
          call.signal,
        );
        return readBounded(join(dir, AUDIO_FILE), 'audio/wav');
      });
      if (track === 'too-large') throw new AppError(AI_MEDIA_TOOL_FAILED);
      return track;
    },
  };
  return Object.freeze(toolkit);
}
