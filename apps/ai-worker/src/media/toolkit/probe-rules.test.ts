import { describe, expect, test } from 'vitest';

import { MOV_DEMUXER, type ProbeRules, demuxersFor, judgeProbe } from './probe-rules.js';

/**
 * FIX-DIAG-009 plan D-10: what a probe accepts is read from the content and judged against the
 * decided OD-W2-02 values (the five types; H.264 or HEVC; up to 1080p), never the declared type.
 */
const RULES: ProbeRules = {
  allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic', 'video/mp4', 'video/quicktime'],
  videoCodecs: ['h264', 'hevc'],
  maxVideoPixels: 2_073_600,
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
const audio = { codec_type: 'audio', codec_name: 'aac', duration: '30.000000' };
const probe = (format: Record<string, unknown>, streams: unknown[]): string =>
  JSON.stringify({ format, streams });
const mov = (duration?: string) => ({
  format_name: MOV_DEMUXER,
  ...(duration === undefined ? {} : { duration }),
});

describe('the demuxers of the allowed types', () => {
  test('the decided list opens the MOV/MP4 demuxer and the two image readers; HEIC maps to none (H-3)', () => {
    expect(demuxersFor(RULES.allowedContentTypes)).toEqual(['jpeg_pipe', MOV_DEMUXER, 'png_pipe']);
    expect(demuxersFor(['image/heic'])).toEqual([]);
    expect(demuxersFor(['video/webm', 'application/pdf'])).toEqual([]);
  });
});

describe('judgeProbe', () => {
  test('a 1080p H.264 video with audio is a video, with the container duration and its audio', () => {
    expect(judgeProbe(probe(mov('31.5'), [video(), audio]), RULES)).toEqual({
      ok: true,
      kind: 'video',
      durationSeconds: 31.5,
      hasAudio: true,
    });
  });

  test('portrait 1080p and HEVC pass; the duration falls back to the longest stream', () => {
    expect(
      judgeProbe(probe(mov(), [video({ codec_name: 'hevc', width: 1080, height: 1920 })]), RULES),
    ).toEqual({ ok: true, kind: 'video', durationSeconds: 30, hasAudio: false });
  });

  test('no readable length anywhere is null (the pipeline then refuses it while a limit is set)', () => {
    expect(judgeProbe(probe(mov(), [video({ duration: 'N/A' })]), RULES)).toMatchObject({
      ok: true,
      durationSeconds: null,
    });
  });

  test('above 1080p, another codec, or no frame size is unsupported', () => {
    for (const stream of [
      video({ width: 1920, height: 1088 }),
      video({ width: 3840, height: 2160 }),
      video({ codec_name: 'vp9' }),
      video({ codec_name: 'mpeg4' }),
      video({ width: undefined }),
    ]) {
      expect(judgeProbe(probe(mov('10'), [stream]), RULES)).toEqual({
        ok: false,
        reason: 'MEDIA_UNSUPPORTED',
      });
    }
  });

  test('JPEG and PNG content are images whatever the request declared; an image type not allowed is unsupported', () => {
    const jpeg = probe({ format_name: 'jpeg_pipe' }, [video({ codec_name: 'mjpeg' })]);
    expect(judgeProbe(jpeg, RULES)).toEqual({
      ok: true,
      kind: 'image',
      durationSeconds: null,
      hasAudio: false,
    });
    expect(judgeProbe(jpeg, { ...RULES, allowedContentTypes: ['video/mp4'] })).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
  });

  test('audio only in an MP4 is audio only when an audio type is allowed (none is today)', () => {
    expect(judgeProbe(probe(mov('20'), [audio]), RULES)).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    expect(
      judgeProbe(probe(mov('20'), [audio]), {
        ...RULES,
        allowedContentTypes: [...RULES.allowedContentTypes, 'audio/mp4'],
      }),
    ).toEqual({ ok: true, kind: 'audio', durationSeconds: 20, hasAudio: true });
  });

  test('a cover picture is not a video: an MP4 of audio and an attached picture is audio', () => {
    const verdict = judgeProbe(
      probe(mov('20'), [audio, video({ codec_name: 'mjpeg', disposition: { attached_pic: 1 } })]),
      { ...RULES, allowedContentTypes: ['audio/mp4'] },
    );
    expect(verdict).toMatchObject({ ok: true, kind: 'audio' });
  });

  test('another demuxer, no stream, or output that is not the expected JSON is refused', () => {
    expect(judgeProbe(probe({ format_name: 'matroska,webm' }, [video()]), RULES)).toEqual({
      ok: false,
      reason: 'MEDIA_UNSUPPORTED',
    });
    for (const bad of ['', 'not json', '[]', '{"format":{}}', probe(mov('1'), [])]) {
      expect(judgeProbe(bad, RULES)).toEqual({ ok: false, reason: 'MEDIA_CORRUPT' });
    }
  });
});
