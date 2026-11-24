import { describe, expect, test } from 'vitest';

import { AUDIO_FILE, INPUT_FILE, audioArgs, frameArgs, probeArgs } from './ffmpeg-args.js';
import { MOV_DEMUXER } from './probe-rules.js';

/**
 * FIX-DIAG-009 plan D-8: every run reads one local file through the `file` protocol only, opens only
 * the allowed demuxers, and carries no value from outside (no key, link or client text).
 */
const DEMUXERS = [MOV_DEMUXER, 'jpeg_pipe'];

const after = (args: readonly string[], flag: string): string | undefined =>
  args[args.indexOf(flag) + 1];

describe('the FFmpeg argument lists', () => {
  const all = [
    probeArgs(DEMUXERS),
    frameArgs({
      demuxers: DEMUXERS,
      maxDurationSeconds: 60,
      durationSeconds: 30,
      frameCount: 8,
      maxEdgePixels: 1280,
    }),
    audioArgs({ demuxers: DEMUXERS, maxDurationSeconds: 60 }),
  ];

  test('every run is local-file only, on the allowed demuxers, reading the call file', () => {
    for (const args of all) {
      expect(after(args, '-protocol_whitelist')).toBe('file');
      expect(after(args, '-format_whitelist')).toBe(`${MOV_DEMUXER},jpeg_pipe`);
      expect(after(args, '-i')).toBe(INPUT_FILE);
      // no URL, no absolute path, nothing a shell would read
      for (const arg of args) {
        expect(arg).not.toMatch(/:\/\/|^\/|[;&|`$<>]/);
      }
    }
  });

  test('frames: key frames only, spread over the duration, bounded in count, size and decode time', () => {
    const args = all[1] ?? [];
    expect(after(args, '-skip_frame')).toBe('nokey');
    expect(after(args, '-frames:v')).toBe('8');
    expect(after(args, '-t')).toBe('60');
    expect(after(args, '-threads')).toBe('1');
    expect(after(args, '-vf')).toBe(
      "select='isnan(prev_selected_t)+gte(t-prev_selected_t,3.750)',scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease",
    );
    expect(args.at(-1)).toBe('frame-%03d.jpg');
    expect(args).toContain('-nostdin');
  });

  test('audio: the first track, mono 16 kHz PCM WAV, stopped at the limit', () => {
    const args = all[2] ?? [];
    expect(after(args, '-map')).toBe('0:a:0');
    expect(after(args, '-ac')).toBe('1');
    expect(after(args, '-ar')).toBe('16000');
    expect(after(args, '-c:a')).toBe('pcm_s16le');
    expect(args.at(-1)).toBe(AUDIO_FILE);
  });

  test('no limit means no -t; an unknown duration takes key frames from the start', () => {
    const args = frameArgs({
      demuxers: DEMUXERS,
      maxDurationSeconds: null,
      durationSeconds: null,
      frameCount: 3,
      maxEdgePixels: 640,
    });
    expect(args).not.toContain('-t');
    expect(after(args, '-vf')).toContain('gte(t-prev_selected_t,0)');
  });

  test('a value that is not a positive integer, or a malformed demuxer, is refused before any run', () => {
    expect(() =>
      frameArgs({
        demuxers: DEMUXERS,
        maxDurationSeconds: 60,
        durationSeconds: 30,
        frameCount: 0,
        maxEdgePixels: 1280,
      }),
    ).toThrow(TypeError);
    expect(() => probeArgs([])).toThrow(TypeError);
    expect(() => probeArgs(['mov; rm -rf'])).toThrow(TypeError);
    expect(() => audioArgs({ demuxers: DEMUXERS, maxDurationSeconds: 1.5 })).toThrow(TypeError);
  });
});
