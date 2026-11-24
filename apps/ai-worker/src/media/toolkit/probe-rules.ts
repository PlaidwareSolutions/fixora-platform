import { isRecord } from '@fixora/shared-types';

import { MOV_DEMUXER } from './ffmpeg-args.js';

/**
 * What the real toolkit accepts of a video, judged from the content and never the declared type
 * (FIX-DIAG-009 plan D-10, security review M1, m12). Pure: the input is ffprobe's JSON, bounded in
 * size by the runner. Photos are judged from their headers instead (`image-header.ts`).
 */

/** The video content types the MOV/MP4 demuxer serves; any other allowed type is a photo or nothing. */
export const VIDEO_TYPES = Object.freeze(['video/mp4', 'video/quicktime']);

export interface ProbeRules {
  /** The allowed content types (OD-W2-02). */
  readonly allowedContentTypes: readonly string[];
  /** The video codecs allowed (OD-W2-02: H.264 or HEVC), as FFmpeg names them. */
  readonly videoCodecs: readonly string[];
  /** The audio codecs allowed for the track of a video (engineering value). */
  readonly audioCodecs: readonly string[];
  /** The longest and shortest edge a video frame may have, either orientation (OD-W2-02: 1080p). */
  readonly maxLongEdge: number;
  readonly maxShortEdge: number;
}

export type ProbeVerdict =
  | {
      readonly ok: true;
      readonly kind: 'video';
      readonly durationSeconds: number | null;
      readonly hasAudio: boolean;
    }
  | { readonly ok: false; readonly reason: 'MEDIA_CORRUPT' | 'MEDIA_UNSUPPORTED' };

const CORRUPT = Object.freeze({ ok: false, reason: 'MEDIA_CORRUPT' } as const);
const UNSUPPORTED = Object.freeze({ ok: false, reason: 'MEDIA_UNSUPPORTED' } as const);

/**
 * The refusals FFmpeg reports when a run meets one of our whitelists or the pixel cap: the object is
 * not media we accept, which is `MEDIA_UNSUPPORTED`, not `MEDIA_CORRUPT`. Read from the head of the
 * tool's standard error, which is never logged.
 */
const REFUSED_BY_BOUND = /not on whitelist|exceeds specified max pixel count/;

export function refusalOf(stderr: string): 'MEDIA_CORRUPT' | 'MEDIA_UNSUPPORTED' {
  return REFUSED_BY_BOUND.test(stderr) ? 'MEDIA_UNSUPPORTED' : 'MEDIA_CORRUPT';
}

/** A non-negative finite number from FFmpeg's decimal text (`"60.000000"`), else `undefined`. */
function seconds(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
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

/** The end of the last packet: what the file really holds, whatever its headers claim. */
function packetEnd(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  let end = 0;
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) continue;
    const pts = seconds(entry.pts_time);
    if (pts === undefined) continue;
    end = Math.max(end, pts + (seconds(entry.duration_time) ?? 0));
  }
  return end;
}

/**
 * Judges one probe of a run that exited 0. The kind is a video only through the MOV/MP4 demuxer with
 * a true video stream (an attached picture is not one). Every video stream must carry an allowed
 * codec within the edge bounds; every audio stream an allowed audio codec; any other stream with a
 * decoder (subtitles, attached pictures) makes the object unsupported. The duration is the longest
 * of the container's, the streams' and the last packet's end, so a header that understates the
 * length is not believed.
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
  if (format !== MOV_DEMUXER) return UNSUPPORTED;
  if (!rules.allowedContentTypes.some((type) => VIDEO_TYPES.includes(type))) return UNSUPPORTED;
  const videos = streams.filter((s) => s.type === 'video' && !s.attachedPicture);
  if (videos.length === 0) return UNSUPPORTED;
  for (const stream of streams) {
    if (stream.type === 'video') {
      if (stream.attachedPicture || !rules.videoCodecs.includes(stream.codec)) return UNSUPPORTED;
      if (stream.width === undefined || stream.height === undefined) return UNSUPPORTED;
      const long = Math.max(stream.width, stream.height);
      const short = Math.min(stream.width, stream.height);
      if (long > rules.maxLongEdge || short > rules.maxShortEdge) return UNSUPPORTED;
    } else if (stream.type === 'audio') {
      if (!rules.audioCodecs.includes(stream.codec)) return UNSUPPORTED;
    } else if (stream.type !== 'data') {
      // subtitles, attachments and anything else with a decoder are not media we prepare
      return UNSUPPORTED;
    }
  }
  const longest = Math.max(
    seconds(parsed.format.duration) ?? 0,
    ...streams.map((s) => s.duration ?? 0),
    packetEnd(parsed.packets),
  );
  return {
    ok: true,
    kind: 'video',
    durationSeconds: longest > 0 ? longest : null,
    hasAudio: streams.some((s) => s.type === 'audio'),
  };
}
