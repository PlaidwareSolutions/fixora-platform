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
  /** The decode-time pixel cap: the long edge times the short edge of the bound. */
  readonly maxPixels: number;
}

function positive(name: string, value: number): string {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`ffmpeg arguments: ${name} must be a positive integer`);
  }
  return String(value);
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

/** What a probe shows: the container, the streams and every packet's time (the true length). */
export const PROBE_ENTRIES =
  'format=format_name,duration:stream=index,codec_type,codec_name,width,height,duration:stream_disposition=attached_pic:packet=stream_index,pts_time,duration_time';

export function probeArgs(bounds: InputBounds): readonly string[] {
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
    INPUT_FILE,
  ]);
}

/** The options of a decoding run: no prompt, stop at the first decode error. */
const DECODING_RUN = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror'];

/** Nothing of the source's metadata, chapters or encoder tags reaches a derived object (m2). */
const STRIPPED = ['-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact'];

export interface FrameArgs {
  readonly bounds: InputBounds;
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
    INPUT_FILE,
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

/** The first audio track as mono 16 kHz 16-bit PCM WAV, bounded in time and on disk. */
export function audioArgs(input: {
  readonly bounds: InputBounds;
  readonly maxDurationSeconds: number;
  readonly maxOutputBytes: number;
}): readonly string[] {
  return Object.freeze([
    ...DECODING_RUN,
    ...inputOptions(input.bounds),
    '-t',
    positive('maxDurationSeconds', input.maxDurationSeconds),
    '-i',
    INPUT_FILE,
    '-map',
    '0:a:0',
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
