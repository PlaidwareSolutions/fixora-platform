import { describe, expect, test } from 'vitest';

import { audioArgs, frameArgs, probeArgs } from './ffmpeg-args.js';

/**
 * FIX-DIAG-009 plan D-8, security review M1, m1, m2: the exact argument lists, verbatim. Every run
 * carries the same input bounds before `-i`; nothing from outside the composition is an argument.
 */
const BOUNDS = { decoders: ['h264', 'hevc', 'aac', 'opus'], maxPixels: 2_073_600 };
const INPUT = [
  '-threads',
  '1',
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2',
  '-codec_whitelist',
  'h264,hevc,aac,opus',
  '-max_pixels',
  '2073600',
  '-enable_drefs',
  '0',
];

describe('the FFmpeg argument lists', () => {
  test('probe: the input bounds before -i; the container, streams and every packet time as JSON', () => {
    expect(probeArgs(BOUNDS)).toEqual([
      '-v',
      'error',
      '-hide_banner',
      ...INPUT,
      '-print_format',
      'json',
      '-show_entries',
      'format=format_name,duration:stream=index,codec_type,codec_name,width,height,duration:stream_disposition=attached_pic:packet=stream_index,pts_time,duration_time',
      '-i',
      'input',
    ]);
  });

  test('frames: key frames of the true video stream, bounded in time, count, size and bytes, metadata stripped', () => {
    expect(
      frameArgs({
        bounds: BOUNDS,
        maxDurationSeconds: 60,
        durationSeconds: 30,
        frameCount: 8,
        maxEdgePixels: 1280,
        maxOutputBytes: 67_108_864,
      }),
    ).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-xerror',
      ...INPUT,
      '-filter_threads',
      '1',
      '-skip_frame',
      'nokey',
      '-t',
      '60',
      '-i',
      'input',
      '-map',
      '0:V:0',
      '-an',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-fflags',
      '+bitexact',
      '-flags:v',
      '+bitexact',
      '-vf',
      "select='isnan(prev_selected_t)+gte(t-prev_selected_t,3.750)',scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease",
      '-fps_mode',
      'vfr',
      '-frames:v',
      '8',
      '-fs',
      '67108864',
      '-c:v',
      'mjpeg',
      '-q:v',
      '4',
      '-f',
      'image2',
      'frame-%03d.jpg',
    ]);
  });

  test('audio: the first track, mono 16 kHz PCM WAV, bounded in time and bytes, metadata stripped', () => {
    expect(
      audioArgs({ bounds: BOUNDS, maxDurationSeconds: 60, maxOutputBytes: 8_388_608 }),
    ).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-xerror',
      ...INPUT,
      '-t',
      '60',
      '-i',
      'input',
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-fflags',
      '+bitexact',
      '-flags:a',
      '+bitexact',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-fs',
      '8388608',
      '-c:a',
      'pcm_s16le',
      '-f',
      'wav',
      'audio.wav',
    ]);
  });

  test('no argument is a URL, an absolute path or anything a shell would read', () => {
    for (const args of [
      probeArgs(BOUNDS),
      audioArgs({ bounds: BOUNDS, maxDurationSeconds: 60, maxOutputBytes: 1 }),
    ]) {
      for (const arg of args) expect(arg).not.toMatch(/:\/\/|^\/|[;&|`$<>]/);
    }
  });

  test('an unknown duration takes key frames from the start (decoding still stops at -t)', () => {
    const args = frameArgs({
      bounds: BOUNDS,
      maxDurationSeconds: 60,
      durationSeconds: null,
      frameCount: 3,
      maxEdgePixels: 640,
      maxOutputBytes: 100,
    });
    expect(args[args.indexOf('-vf') + 1]).toContain('gte(t-prev_selected_t,0)');
    expect(args[args.indexOf('-t') + 1]).toBe('60');
    expect(args.indexOf('-t')).toBeLessThan(args.indexOf('-i'));
  });

  test('a value that is not a positive integer, or a malformed decoder, is refused before any run', () => {
    expect(() => probeArgs({ decoders: [], maxPixels: 1 })).toThrow(TypeError);
    expect(() => probeArgs({ decoders: ['h264; rm'], maxPixels: 1 })).toThrow(TypeError);
    expect(() => probeArgs({ decoders: ['h264'], maxPixels: 0 })).toThrow(TypeError);
    expect(() => audioArgs({ bounds: BOUNDS, maxDurationSeconds: 1.5, maxOutputBytes: 1 })).toThrow(
      TypeError,
    );
  });
});
