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
      /** The stream index of the first audio track whose decoder is accepted; `null` when none. */
      readonly audioIndex: number | null;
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
  readonly index: number | undefined;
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
      index:
        typeof entry.index === 'number' && Number.isSafeInteger(entry.index)
          ? entry.index
          : undefined,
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
 * The end of the last packet of the video stream (`packetArgs`, one `pts_time,duration_time` line
 * each): what the file really holds, whatever its headers claim.
 */
export function packetEnd(csv: string): number {
  let end = 0;
  for (const line of csv.split('\n')) {
    const [pts, duration] = line.trim().split(',');
    const start = seconds(pts);
    if (start === undefined) continue;
    end = Math.max(end, start + (seconds(duration) ?? 0));
  }
  return end;
}

/** One stream of FFmpeg's own listing (`inventoryArgs`). */
export interface InventoryStream {
  readonly index: number;
  readonly type: 'video' | 'audio' | 'subtitle' | 'data' | 'attachment';
  readonly codec: string;
  readonly attachedPicture: boolean;
}

const STREAM_LINE =
  /^\s*Stream #0:(\d+)(?:\[[^\]]*\])?(?:\([^)]*\))?: (Video|Audio|Subtitle|Data|Attachment): ([a-z0-9_]+)/;

/**
 * The streams FFmpeg lists for the input, from its standard error, or `undefined` when no stream line
 * can be read (then the probe judges the file as it is). The line shape is the same from FFmpeg 5.1
 * to 8 (`Stream #0:1[0x2](und): Audio: pcm_s16le (sowt / ...), ...`); an attached picture is marked
 * `(attached pic)`.
 */
export function parseInventory(stderr: string): readonly InventoryStream[] | undefined {
  const streams: InventoryStream[] = [];
  for (const line of stderr.split('\n')) {
    const match = STREAM_LINE.exec(line);
    if (match === null) continue;
    streams.push({
      index: Number(match[1]),
      type: (match[2] ?? '').toLowerCase() as InventoryStream['type'],
      codec: match[3] ?? '',
      attachedPicture: line.includes('(attached pic)'),
    });
  }
  return streams.length === 0 ? undefined : streams;
}

/**
 * What to do with a file before the probe (review M-A): refuse it (a video codec off the list, an
 * attached picture, a subtitle or attachment stream, no video), probe it as it is (every audio
 * track's decoder accepted), or probe and extract a stream copy of the video and its first accepted
 * audio track (another audio track is present: ignored, never decoded, never a reason to refuse).
 */
export type InventoryPlan =
  | { readonly action: 'refuse' }
  | { readonly action: 'as-is' }
  | { readonly action: 'clean-copy'; readonly audioIndex: number | null };

export function planFromInventory(
  streams: readonly InventoryStream[],
  rules: Pick<ProbeRules, 'videoCodecs' | 'audioCodecs'>,
): InventoryPlan {
  const videos = streams.filter((s) => s.type === 'video');
  if (videos.length === 0) return { action: 'refuse' };
  for (const stream of streams) {
    if (stream.type === 'subtitle' || stream.type === 'attachment') return { action: 'refuse' };
    if (stream.type === 'video') {
      if (stream.attachedPicture || !rules.videoCodecs.includes(stream.codec)) {
        return { action: 'refuse' };
      }
    }
  }
  const audio = streams.filter((s) => s.type === 'audio');
  const listed = audio.filter((s) => rules.audioCodecs.includes(s.codec));
  if (listed.length === audio.length) return { action: 'as-is' };
  return { action: 'clean-copy', audioIndex: listed[0]?.index ?? null };
}

/**
 * Judges one stream probe of a run that exited 0, with the packet listing of its video stream. The
 * kind is a video only through the MOV/MP4 demuxer with a true video stream (an attached picture is
 * not one). Every video stream must carry an accepted codec within the edge bounds (review m12); an
 * audio stream whose codec is not accepted is **ignored** (review M-A: never decoded, never a reason
 * to refuse the video), and `audioIndex` names the first accepted one; a subtitle or attachment
 * stream refuses the object. The duration is the longest of the container's, the streams' and the
 * last video packet's end, so a header that understates the length is not believed.
 */
export function judgeProbe(stdout: string, packets: string, rules: ProbeRules): ProbeVerdict {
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
    } else if (stream.type === 'subtitle' || stream.type === 'attachment') {
      return UNSUPPORTED;
    }
  }
  const longest = Math.max(
    seconds(parsed.format.duration) ?? 0,
    ...streams.map((s) => s.duration ?? 0),
    packetEnd(packets),
  );
  const audio = streams.find((s) => s.type === 'audio' && rules.audioCodecs.includes(s.codec));
  const audioIndex = audio?.index ?? null;
  return {
    ok: true,
    kind: 'video',
    durationSeconds: longest > 0 ? longest : null,
    hasAudio: audioIndex !== null,
    audioIndex,
  };
}
