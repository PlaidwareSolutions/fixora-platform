import { isRecord } from '@fixora/shared-types';

/**
 * What the real toolkit accepts, from the content and never from the declared type (FIX-DIAG-009
 * plan D-10). Pure: the input is `ffprobe`'s JSON, already bounded in size by the runner.
 */

/** The MOV/MP4 demuxer's name as FFmpeg reports it (one demuxer, several names). */
export const MOV_DEMUXER = 'mov,mp4,m4a,3gp,3g2,mj2';

/**
 * The demuxer each content type the toolkit can read arrives through. A type the decision allows
 * and the toolkit cannot read (`image/heic`, plan H-3) has no entry: such an object is rejected as
 * `MEDIA_UNSUPPORTED`, never guessed.
 */
export const DEMUXER_OF: Readonly<Record<string, string>> = Object.freeze({
  'video/mp4': MOV_DEMUXER,
  'video/quicktime': MOV_DEMUXER,
  'audio/mp4': MOV_DEMUXER,
  'image/jpeg': 'jpeg_pipe',
  'image/png': 'png_pipe',
});

/** The rules one probe is judged by: the governed limits and the processing settings. */
export interface ProbeRules {
  /** The allowed content types (OD-W2-02); only these demuxers are opened. */
  readonly allowedContentTypes: readonly string[];
  /** The video codecs allowed (OD-W2-02: H.264 or HEVC), as FFmpeg names them. */
  readonly videoCodecs: readonly string[];
  /** The most pixels one video frame may have (OD-W2-02: 1080p in either orientation). */
  readonly maxVideoPixels: number;
}

/** The demuxers the allowed types map to, for `-format_whitelist`; empty when none maps. */
export function demuxersFor(allowedContentTypes: readonly string[]): readonly string[] {
  const names = new Set<string>();
  for (const type of allowedContentTypes) {
    const demuxer = DEMUXER_OF[type];
    if (demuxer !== undefined) names.add(demuxer);
  }
  return [...names].sort();
}

/** The content types of a family the rules allow and the toolkit reads. */
const readable = (rules: ProbeRules, family: 'video' | 'audio' | 'image'): readonly string[] =>
  rules.allowedContentTypes.filter(
    (type) => type.startsWith(`${family}/`) && DEMUXER_OF[type] !== undefined,
  );

export type ProbeVerdict =
  | {
      readonly ok: true;
      readonly kind: 'video' | 'audio' | 'image';
      readonly durationSeconds: number | null;
      readonly hasAudio: boolean;
    }
  | { readonly ok: false; readonly reason: 'MEDIA_CORRUPT' | 'MEDIA_UNSUPPORTED' };

const CORRUPT = Object.freeze({ ok: false, reason: 'MEDIA_CORRUPT' } as const);
const UNSUPPORTED = Object.freeze({ ok: false, reason: 'MEDIA_UNSUPPORTED' } as const);

/** A positive, finite number from FFmpeg's decimal text (`"60.000000"`), else `undefined`. */
function seconds(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

const whole = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

interface Stream {
  readonly type: string;
  readonly codec: string;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly duration: number | undefined;
  readonly attachedPicture: boolean;
}

function streamsOf(raw: unknown): readonly Stream[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const streams: Stream[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const disposition = isRecord(entry.disposition) ? entry.disposition : {};
    streams.push({
      type: typeof entry.codec_type === 'string' ? entry.codec_type : '',
      codec: typeof entry.codec_name === 'string' ? entry.codec_name : '',
      width: whole(entry.width),
      height: whole(entry.height),
      duration: seconds(entry.duration),
      attachedPicture: disposition.attached_pic === 1,
    });
  }
  return streams;
}

/**
 * Judges one probe. `stdout` is `ffprobe -print_format json -show_format -show_streams` of a run that
 * exited 0; a run that did not is `MEDIA_CORRUPT` before this is called. The kind comes from the
 * demuxer and the streams; a video must carry an allowed codec within the pixel bound; the duration
 * is the container's, else the longest stream's, else `null` (the pipeline then refuses a video or
 * audio whose length cannot be told while a limit is set, FIX-DIAG-006 M2).
 */
export function judgeProbe(stdout: string, rules: ProbeRules): ProbeVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return CORRUPT;
  }
  if (!isRecord(parsed) || !isRecord(parsed.format)) return CORRUPT;
  const format = typeof parsed.format.format_name === 'string' ? parsed.format.format_name : '';
  const streams = streamsOf(parsed.streams);
  if (streams === undefined || streams.length === 0) return CORRUPT;
  const longest = Math.max(0, ...streams.map((s) => s.duration ?? 0));
  const duration = seconds(parsed.format.duration) ?? (longest > 0 ? longest : null);
  const hasAudio = streams.some((s) => s.type === 'audio');

  if (format === 'jpeg_pipe' || format === 'png_pipe') {
    const type = format === 'jpeg_pipe' ? 'image/jpeg' : 'image/png';
    if (!readable(rules, 'image').includes(type)) return UNSUPPORTED;
    return { ok: true, kind: 'image', durationSeconds: null, hasAudio: false };
  }
  if (format !== MOV_DEMUXER) return UNSUPPORTED;
  const videos = streams.filter((s) => s.type === 'video' && !s.attachedPicture);
  if (videos.length === 0) {
    if (!hasAudio || readable(rules, 'audio').length === 0) return UNSUPPORTED;
    return { ok: true, kind: 'audio', durationSeconds: duration, hasAudio };
  }
  if (readable(rules, 'video').length === 0) return UNSUPPORTED;
  for (const video of videos) {
    if (!rules.videoCodecs.includes(video.codec)) return UNSUPPORTED;
    if (video.width === undefined || video.height === undefined) return UNSUPPORTED;
    if (video.width * video.height > rules.maxVideoPixels) return UNSUPPORTED;
  }
  return { ok: true, kind: 'video', durationSeconds: duration, hasAudio };
}
