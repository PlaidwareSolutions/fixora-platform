import { describe, expect, test } from 'vitest';

import { MOV_DEMUXER } from './ffmpeg-args.js';
import {
  type ProbeRules,
  judgeProbe as judge,
  packetEnd,
  parseInventory,
  planFromInventory,
  refusalOf,
} from './probe-rules.js';

const judgeProbe = (stdout: string, rules: ProbeRules, packets = '') =>
  judge(stdout, packets, rules);

/**
 * FIX-DIAG-009 plan D-10, security review M1 and m12: what a video probe accepts is read from the
 * content and judged against the decided OD-W2-02 values (MP4 or QuickTime; H.264 or HEVC; up to
 * 1080p as long edge 1920 and short edge 1080 in either orientation) and the engineering bounds
 * chosen here (the audio codecs), never the declared type.
 */
const RULES: ProbeRules = {
  allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic', 'video/mp4', 'video/quicktime'],
  videoCodecs: ['h264', 'hevc'],
  audioCodecs: ['aac', 'opus'],
  maxLongEdge: 1920,
  maxShortEdge: 1080,
};

const video = (over: Record<string, unknown> = {}) => ({
  codec_type: 'video',
  codec_name: 'h264',
  width: 1920,
  height: 1080,
  duration: '30.000000',
  disposition: { attached_pic: 0 },
  ...over,
});
const audio = (codec = 'aac') => ({
  codec_type: 'audio',
  codec_name: codec,
  duration: '30.000000',
});
const probe = (format: Record<string, unknown>, streams: unknown[]) =>
  JSON.stringify({
    format,
    streams: streams.map((stream, index) => ({ index, ...(stream as Record<string, unknown>) })),
  });
const mov = (duration?: string) => ({
  format_name: MOV_DEMUXER,
  ...(duration === undefined ? {} : { duration }),
});
const UNSUPPORTED = { ok: false, reason: 'MEDIA_UNSUPPORTED' };

describe('judgeProbe', () => {
  test('a 1080p H.264 video with AAC is a video with its length and its audio', () => {
    expect(judgeProbe(probe(mov('31.5'), [video(), audio()]), RULES)).toEqual({
      ok: true,
      kind: 'video',
      durationSeconds: 31.5,
      hasAudio: true,
      audioIndex: 1,
    });
  });

  test('portrait 1080p HEVC with Opus passes', () => {
    expect(
      judgeProbe(
        probe(mov(), [video({ codec_name: 'hevc', width: 1080, height: 1920 }), audio('opus')]),
        RULES,
      ),
    ).toEqual({ ok: true, kind: 'video', durationSeconds: 30, hasAudio: true, audioIndex: 1 });
  });

  test('M-A: an audio track whose codec is not accepted is ignored, never a reason to refuse', () => {
    expect(judgeProbe(probe(mov('10'), [video(), audio('pcm_s16le')]), RULES)).toEqual({
      ok: true,
      kind: 'video',
      durationSeconds: 30,
      hasAudio: false,
      audioIndex: null,
    });
    // the accepted track is chosen even when another comes first
    expect(
      judgeProbe(probe(mov('10'), [video(), audio('amr_nb'), audio('aac')]), RULES),
    ).toMatchObject({ ok: true, hasAudio: true, audioIndex: 2 });
  });

  test('review m12: 1080p is two edges, not a pixel budget: 3840x540 and 1920x1088 are refused', () => {
    for (const stream of [
      video({ width: 3840, height: 540 }),
      video({ width: 540, height: 3840 }),
      video({ width: 1920, height: 1088 }),
      video({ width: 3840, height: 2160 }),
    ]) {
      expect(judgeProbe(probe(mov('10'), [stream]), RULES)).toEqual(UNSUPPORTED);
    }
  });

  test('a video codec off the list, or no frame size, is refused', () => {
    for (const streams of [
      [video({ codec_name: 'vp9' })],
      [video({ codec_name: 'mpeg4' })],
      [video({ width: undefined })],
    ]) {
      expect(judgeProbe(probe(mov('10'), streams), RULES)).toEqual(UNSUPPORTED);
    }
  });

  test('M1: an attached picture is never the video: alone, or beside a video, it is refused', () => {
    const cover = video({
      codec_name: 'mjpeg',
      width: 64,
      height: 64,
      disposition: { attached_pic: 1 },
    });
    expect(judgeProbe(probe(mov('10'), [cover]), RULES)).toEqual(UNSUPPORTED);
    expect(judgeProbe(probe(mov('10'), [cover, video()]), RULES)).toEqual(UNSUPPORTED);
    expect(judgeProbe(probe(mov('10'), [audio(), cover]), RULES)).toEqual(UNSUPPORTED);
  });

  test('subtitles or other streams with a decoder are refused; a data stream (timed metadata) is not', () => {
    expect(
      judgeProbe(
        probe(mov('10'), [video(), { codec_type: 'subtitle', codec_name: 'mov_text' }]),
        RULES,
      ),
    ).toEqual(UNSUPPORTED);
    expect(
      judgeProbe(probe(mov('10'), [video(), { codec_type: 'data', codec_name: 'none' }]), RULES),
    ).toMatchObject({ ok: true });
  });

  test('M1: a header that understates the length is not believed: the last packet sets it', () => {
    const packets = '0.000000,0.040000\n69.960000,0.040000\n';
    const verdict = judgeProbe(
      probe(mov('5.000000'), [video({ duration: '5.000000' })]),
      RULES,
      packets,
    );
    expect(verdict).toMatchObject({ ok: true });
    if (verdict.ok) expect(verdict.durationSeconds).toBeCloseTo(70, 3);
  });

  test('no readable length anywhere is null (the pipeline then refuses it while a limit is set)', () => {
    expect(judgeProbe(probe(mov(), [video({ duration: 'N/A' })]), RULES)).toMatchObject({
      ok: true,
      durationSeconds: null,
    });
  });

  test('another demuxer, no video type allowed, zero streams or output that is not the expected JSON', () => {
    expect(judgeProbe(probe({ format_name: 'matroska,webm' }, [video()]), RULES)).toEqual(
      UNSUPPORTED,
    );
    expect(
      judgeProbe(probe(mov('1'), [video()]), { ...RULES, allowedContentTypes: ['image/png'] }),
    ).toEqual(UNSUPPORTED);
    for (const bad of ['', 'not json', '[]', '{"format":{}}', probe(mov('1'), [])]) {
      expect(judgeProbe(bad, RULES)).toEqual({ ok: false, reason: 'MEDIA_CORRUPT' });
    }
  });

  test('a run refused by a whitelist or the pixel cap is unsupported; any other failure is corrupt', () => {
    expect(refusalOf("[mpeg4 @ 0x1] Codec (mpeg4) not on whitelist 'h264,hevc,aac,opus'")).toBe(
      'MEDIA_UNSUPPORTED',
    );
    expect(refusalOf("Format not on whitelist 'mov,mp4,m4a,3gp,3g2,mj2'")).toBe(
      'MEDIA_UNSUPPORTED',
    );
    expect(refusalOf('Picture size 1920x1088 exceeds specified max pixel count 2073600')).toBe(
      'MEDIA_UNSUPPORTED',
    );
    expect(refusalOf('moov atom not found')).toBe('MEDIA_CORRUPT');
    expect(refusalOf('')).toBe('MEDIA_CORRUPT');
  });
});

describe('the inventory (review M-A)', () => {
  const LISTING = [
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input':",
    '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1080x1920 (default)',
    '  Stream #0:1[0x2](und): Audio: pcm_s16le (sowt / 0x74776F73), 44100 Hz, mono (default)',
    '  Stream #0:2(eng): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo',
    '  Stream #0:3[0x0]: Data: none (mebx / 0x7862656D)',
    '  Stream #0:4[0x0]: Video: mjpeg (Baseline), 64x64 (attached pic)',
  ].join('\n');

  test('FFmpeg 5.1 to 8 stream lines are read, the attached picture marked', () => {
    expect(parseInventory(LISTING)).toEqual([
      { index: 0, type: 'video', codec: 'h264', attachedPicture: false },
      { index: 1, type: 'audio', codec: 'pcm_s16le', attachedPicture: false },
      { index: 2, type: 'audio', codec: 'aac', attachedPicture: false },
      { index: 3, type: 'data', codec: 'none', attachedPicture: false },
      { index: 4, type: 'video', codec: 'mjpeg', attachedPicture: true },
    ]);
    expect(parseInventory('nothing here')).toBeUndefined();
  });

  test('the plan: refuse, as it is, or a stream copy with the first accepted track', () => {
    const lines = parseInventory(LISTING) ?? [];
    expect(planFromInventory(lines, RULES)).toEqual({ action: 'refuse' });
    const noCover = lines.filter((s) => s.index !== 4);
    expect(planFromInventory(noCover, RULES)).toEqual({ action: 'clean-copy', audioIndex: 2 });
    expect(
      planFromInventory(
        noCover.filter((s) => s.index !== 2),
        RULES,
      ),
    ).toEqual({
      action: 'clean-copy',
      audioIndex: null,
    });
    expect(
      planFromInventory(
        noCover.filter((s) => s.index !== 1),
        RULES,
      ),
    ).toEqual({
      action: 'as-is',
    });
    expect(
      planFromInventory(
        noCover.filter((s) => s.type !== 'video'),
        RULES,
      ),
    ).toEqual({
      action: 'refuse',
    });
  });

  test('the packet listing: the last packet end of the video stream', () => {
    expect(packetEnd('0.000000,0.040000\n59.960000,0.040000\n')).toBeCloseTo(60, 6);
    expect(packetEnd('N/A,N/A\n\n')).toBe(0);
  });
});
