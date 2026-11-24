/**
 * The argument lists of every FFmpeg run (FIX-DIAG-009 plan D-8, security review M1, m1, m2). Built
 * only from constants, the call's own file names inside its temp directory, and values the
 * composition validated: never a key, a link, a file name from a client or any other outside value.
 *
 * Every run, ffprobe included, carries the same input options **before `-i`**: one thread; the
 * `file` protocol only; the MOV/MP4 demuxer only; exactly the accepted decoders
 * (`-codec_whitelist`, so no other decoder FFmpeg has is reachable from a crafted file); a
 * decode-time pixel cap (`-max_pixels`); external references refused (`-enable_drefs 0`, also the
 * demuxer default); and, for a decoding run, decoding stopped at the duration limit (`-t` on the
 * input). Photos never reach FFmpeg (`image-header.ts`).
 */

/** The downloaded object, inside the call's temp directory (the working directory of the run). */
export const INPUT_FILE = 'input';
/**
 * The stream copy of the video and its first accepted audio track (review M-A), made when the
 * object carries an audio track whose decoder is not accepted: ffprobe opens a decoder for every
 * stream and refuses the whole file when one is not whitelisted, so the probe and the extraction run
 * on this copy instead. Made with `-c copy`: nothing is decoded.
 */
export const CLEAN_FILE = 'clean.mov';
/** The two files a run may read: never anything else. */
export type RunInput = typeof INPUT_FILE | typeof CLEAN_FILE;
/** The frames a run writes, `frame-001.jpg` and on. */
export const FRAME_PATTERN = 'frame-%03d.jpg';
export const FRAME_FILE = /^frame-\d{3}\.jpg$/;
export const AUDIO_FILE = 'audio.wav';

/** The one demuxer a video may be opened with (MP4 and QuickTime arrive through it). */
export const MOV_DEMUXER = 'mov,mp4,m4a,3gp,3g2,mj2';

/** What every run is allowed to read and decode. */
export interface InputBounds {
  /** The accepted decoders: the video codecs and the audio codecs of the track, nothing else. */
  readonly decoders: readonly string[];
  /** The decode-time pixel cap (`decodePixelCap`). */
  readonly maxPixels: number;
}

/** The alignment libavcodec may pad a coded frame to on each edge (review M-B). */
export const CODED_ALIGNMENT = 64;

const aligned = (edge: number): number => Math.ceil(edge / CODED_ALIGNMENT) * CODED_ALIGNMENT;

/**
 * The decode-time pixel cap from the two configured edges (review M-B): each edge rounded up to the
 * coded alignment, multiplied. libavcodec checks the aligned picture (a true-portrait 1080x1920 H.264
 * is allocated as 1088x1920), so the exact product would refuse a legitimate 1080p portrait video.
 * The exact edges are still enforced by the probe rule (`judgeProbe`). 1920 and 1080 give
 * 1920 x 1088 = 2,088,960.
 */
export function decodePixelCap(maxLongEdge: number, maxShortEdge: number): number {
  return aligned(maxLongEdge) * aligned(maxShortEdge);
}

function positive(name: string, value: number): string {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`ffmpeg arguments: ${name} must be a positive integer`);
  }
  return String(value);
}

function nonNegative(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`ffmpeg arguments: ${name} must be a non-negative integer`);
  }
  return value;
}

function decoderList(decoders: readonly string[]): string {
  if (decoders.length === 0 || decoders.some((d) => !/^[a-z0-9_]{1,32}$/.test(d))) {
    throw new TypeError('ffmpeg arguments: the decoder whitelist must name at least one decoder');
  }
  return decoders.join(',');
}

/** The input options of every run, in this order, all before `-i`. */
export function inputOptions(bounds: InputBounds): readonly string[] {
  return [
    '-threads',
    '1',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    MOV_DEMUXER,
    '-codec_whitelist',
    decoderList(bounds.decoders),
    '-max_pixels',
    positive('maxPixels', bounds.maxPixels),
    '-enable_drefs',
    '0',
  ];
}

/** What the stream probe shows: the container and every stream. */
export const PROBE_ENTRIES =
  'format=format_name,duration:stream=index,codec_type,codec_name,width,height,duration:stream_disposition=attached_pic';

export function probeArgs(bounds: InputBounds, input: RunInput): readonly string[] {
  return Object.freeze([
    '-v',
    'error',
    '-hide_banner',
    ...inputOptions(bounds),
    '-print_format',
    'json',
    '-show_entries',
    PROBE_ENTRIES,
    '-i',
    input,
  ]);
}

/**
 * The packet probe (review m-C): the time of every packet of the video stream only, one short line
 * each, so a long legitimate video stays well inside the output bound; its last packet's end is the
 * true length whatever the headers claim. No decoding.
 */
export function packetArgs(bounds: InputBounds, input: RunInput): readonly string[] {
  return Object.freeze([
    '-v',
    'error',
    '-hide_banner',
    ...inputOptions(bounds),
    '-select_streams',
    'V:0',
    '-show_entries',
    'packet=pts_time,duration_time',
    '-print_format',
    'csv=p=0',
    '-i',
    input,
  ]);
}

/**
 * The inventory (review M-A): FFmpeg's own stream listing on standard error, with no output file
 * (the run exits non-zero by design). Unlike ffprobe it does not refuse a file whose audio track has
 * a decoder that is not whitelisted: it lists it, decoding nothing of it.
 */
export function inventoryArgs(bounds: InputBounds): readonly string[] {
  return Object.freeze([
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'info',
    ...inputOptions(bounds),
    '-i',
    INPUT_FILE,
  ]);
}

/** The stream copy of the first video stream and the accepted audio track at `audioIndex`. */
export function cleanCopyArgs(input: {
  readonly bounds: InputBounds;
  readonly audioIndex: number | null;
  readonly maxOutputBytes: number;
}): readonly string[] {
  return Object.freeze([
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    ...inputOptions(input.bounds),
    '-i',
    INPUT_FILE,
    '-map',
    '0:V:0',
    ...(input.audioIndex === null
      ? []
      : ['-map', `0:${String(nonNegative('audioIndex', input.audioIndex))}`]),
    '-c',
    'copy',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-fs',
    positive('maxOutputBytes', input.maxOutputBytes),
    '-f',
    'mov',
    CLEAN_FILE,
  ]);
}

/** The options of a decoding run: no prompt, stop at the first decode error. */
const DECODING_RUN = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror'];

/** Nothing of the source's metadata, chapters or encoder tags reaches a derived object (m2). */
const STRIPPED = ['-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact'];

export interface FrameArgs {
  readonly bounds: InputBounds;
  readonly input: RunInput;
  readonly maxDurationSeconds: number;
  /** The probed duration, to spread the frames; `null` takes key frames from the start. */
  readonly durationSeconds: number | null;
  readonly frameCount: number;
  readonly maxEdgePixels: number;
  /** The most bytes the frames may take on disk in all (`-fs`). */
  readonly maxOutputBytes: number;
}

/**
 * Key frames only, of the first true video stream (`0:V:0`: an attached picture is never "the
 * video"), at least `duration / frameCount` seconds apart, at most `frameCount`, each scaled to fit
 * `maxEdgePixels`, as JPEG. Input and output are bounded: decoding stops at the duration limit even
 * if the selection keeps nothing, and the output stops at `maxOutputBytes`.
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
    ...DECODING_RUN,
    ...inputOptions(input.bounds),
    '-filter_threads',
    '1',
    '-skip_frame',
    'nokey',
    '-t',
    positive('maxDurationSeconds', input.maxDurationSeconds),
    '-i',
    input.input,
    '-map',
    '0:V:0',
    '-an',
    '-sn',
    '-dn',
    ...STRIPPED,
    '-flags:v',
    '+bitexact',
    '-vf',
    `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${gap})',scale=w='min(iw,${edge})':h='min(ih,${edge})':force_original_aspect_ratio=decrease`,
    '-fps_mode',
    'vfr',
    '-frames:v',
    count,
    '-fs',
    positive('maxOutputBytes', input.maxOutputBytes),
    '-c:v',
    'mjpeg',
    '-q:v',
    '4',
    '-f',
    'image2',
    FRAME_PATTERN,
  ]);
}

/**
 * The accepted audio track at `audioIndex` (the first one whose decoder is accepted, review M-A) as
 * mono 16 kHz 16-bit PCM WAV, bounded in time and on disk.
 */
export function audioArgs(input: {
  readonly bounds: InputBounds;
  readonly input: RunInput;
  readonly audioIndex: number;
  readonly maxDurationSeconds: number;
  readonly maxOutputBytes: number;
}): readonly string[] {
  return Object.freeze([
    ...DECODING_RUN,
    ...inputOptions(input.bounds),
    '-t',
    positive('maxDurationSeconds', input.maxDurationSeconds),
    '-i',
    input.input,
    '-map',
    `0:${String(nonNegative('audioIndex', input.audioIndex))}`,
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
    positive('maxOutputBytes', input.maxOutputBytes),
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
