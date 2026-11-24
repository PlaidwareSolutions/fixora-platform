/**
 * The argument lists of every FFmpeg run (FIX-DIAG-009 plan D-8). Built only from constants, the
 * call's own file names inside its temp directory, and numbers the composition validated: never a
 * key, a link, a file name from a client or any other value from outside. Every run reads one local
 * file through the `file` protocol only, and opens only the demuxers of the allowed content types.
 */

/** The downloaded object, inside the call's temp directory (the working directory of the run). */
export const INPUT_FILE = 'input';
/** The frames a run writes, `frame-001.jpg` and on. */
export const FRAME_PATTERN = 'frame-%03d.jpg';
export const FRAME_FILE = /^frame-\d{3}\.jpg$/;
export const AUDIO_FILE = 'audio.wav';

const LOCAL_ONLY = Object.freeze(['-protocol_whitelist', 'file']);

function positive(name: string, value: number): string {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`ffmpeg arguments: ${name} must be a positive integer`);
  }
  return String(value);
}

function demuxerList(demuxers: readonly string[]): string {
  if (demuxers.length === 0 || demuxers.some((d) => !/^[a-z0-9_,]+$/.test(d))) {
    throw new TypeError('ffmpeg arguments: the demuxer list must name at least one demuxer');
  }
  return demuxers.join(',');
}

export function probeArgs(demuxers: readonly string[]): readonly string[] {
  return Object.freeze([
    '-v',
    'error',
    '-hide_banner',
    ...LOCAL_ONLY,
    '-format_whitelist',
    demuxerList(demuxers),
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    '-i',
    INPUT_FILE,
  ]);
}

const common = (demuxers: readonly string[]): readonly string[] => [
  '-nostdin',
  '-hide_banner',
  '-loglevel',
  'error',
  ...LOCAL_ONLY,
  '-format_whitelist',
  demuxerList(demuxers),
  '-threads',
  '1',
];

/** Decoding stops at the duration limit, whatever the container claims (`null`: no limit set). */
const until = (maxDurationSeconds: number | null): readonly string[] =>
  maxDurationSeconds === null ? [] : ['-t', positive('maxDurationSeconds', maxDurationSeconds)];

export interface FrameArgs {
  readonly demuxers: readonly string[];
  readonly maxDurationSeconds: number | null;
  /** The probed duration, to spread the frames; `null` takes key frames from the start. */
  readonly durationSeconds: number | null;
  readonly frameCount: number;
  readonly maxEdgePixels: number;
}

/**
 * Key frames only (no full decode), at least `duration / frameCount` seconds apart, at most
 * `frameCount` of them, each scaled to fit `maxEdgePixels` on its longer edge, as JPEG.
 */
export function frameArgs(input: FrameArgs): readonly string[] {
  const count = positive('frameCount', input.frameCount);
  const edge = positive('maxEdgePixels', input.maxEdgePixels);
  const duration = input.durationSeconds;
  const gap =
    duration === null || !Number.isFinite(duration) || duration <= 0
      ? '0'
      : (duration / input.frameCount).toFixed(3);
  return Object.freeze([
    ...common(input.demuxers),
    '-filter_threads',
    '1',
    '-skip_frame',
    'nokey',
    '-i',
    INPUT_FILE,
    ...until(input.maxDurationSeconds),
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${gap})',scale=w='min(iw,${edge})':h='min(ih,${edge})':force_original_aspect_ratio=decrease`,
    '-fps_mode',
    'vfr',
    '-frames:v',
    count,
    '-c:v',
    'mjpeg',
    '-q:v',
    '4',
    '-f',
    'image2',
    FRAME_PATTERN,
  ]);
}

/** The first audio track as mono 16 kHz 16-bit PCM WAV. */
export function audioArgs(input: {
  readonly demuxers: readonly string[];
  readonly maxDurationSeconds: number | null;
}): readonly string[] {
  return Object.freeze([
    ...common(input.demuxers),
    '-i',
    INPUT_FILE,
    ...until(input.maxDurationSeconds),
    '-map',
    '0:a:0',
    '-vn',
    '-sn',
    '-dn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    '-f',
    'wav',
    AUDIO_FILE,
  ]);
}

/** What the start-up check asks each binary. */
export const VERSION_ARGS = Object.freeze(['-hide_banner', '-version']);
export const LIST_ARGS = Object.freeze({
  demuxers: Object.freeze(['-hide_banner', '-demuxers']),
  decoders: Object.freeze(['-hide_banner', '-decoders']),
  encoders: Object.freeze(['-hide_banner', '-encoders']),
});

/** The encoders the toolkit writes with (frames and audio). */
export const REQUIRED_ENCODERS = Object.freeze(['mjpeg', 'pcm_s16le']);
