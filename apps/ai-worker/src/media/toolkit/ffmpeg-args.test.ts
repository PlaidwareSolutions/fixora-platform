import { describe, expect, test } from 'vitest';

import {
  audioArgs,
  cleanCopyArgs,
  decodePixelCap,
  frameArgs,
  inventoryArgs,
  packetArgs,
  probeArgs,
} from './ffmpeg-args.js';

/**
 * FIX-DIAG-009 plan D-8, security review M1, m1, m2: the exact argument lists, verbatim. Every run
 * carries the same input bounds before `-i`; nothing from outside the composition is an argument.
 */
const BOUNDS = { decoders: ['h264', 'hevc', 'aac', 'opus'], maxPixels: 2_088_960 };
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
  '2088960',
  '-enable_drefs',
  '0',
];

describe('the FFmpeg argument lists', () => {
  test('probe: the input bounds before -i; the container, streams and every packet time as JSON', () => {
    expect(probeArgs(BOUNDS, 'input')).toEqual([
      '-v',
      'error',
      '-hide_banner',
      ...INPUT,
      '-print_format',
      'json',
      '-show_entries',
      'format=format_name,duration:stream=index,codec_type,codec_name,width,height,duration:stream_disposition=attached_pic',
      '-i',
      'input',
    ]);
    expect(packetArgs(BOUNDS, 'clean.mov')).toEqual([
      '-v',
      'error',
      '-hide_banner',
      ...INPUT,
      '-select_streams',
      'V:0',
      '-show_entries',
      'packet=pts_time,duration_time',
      '-print_format',
      'csv=p=0',
      '-i',
      'clean.mov',
    ]);
    expect(inventoryArgs(BOUNDS)).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'info',
      ...INPUT,
      '-i',
      'input',
    ]);
    expect(cleanCopyArgs({ bounds: BOUNDS, audioIndex: 2, maxOutputBytes: 1_000 })).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      ...INPUT,
      '-i',
      'input',
      '-map',
      '0:V:0',
      '-map',
      '0:2',
      '-c',
      'copy',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-fs',
      '1000',
      '-f',
      'mov',
      'clean.mov',
    ]);
    expect(cleanCopyArgs({ bounds: BOUNDS, audioIndex: null, maxOutputBytes: 1 })).not.toContain(
      '0:2',
    );
  });

  test('frames: key frames of the true video stream, bounded in time, count, size and bytes, metadata stripped', () => {
    expect(
      frameArgs({
        bounds: BOUNDS,
        input: 'input',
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
      audioArgs({
        bounds: BOUNDS,
        input: 'input',
        audioIndex: 1,
        maxDurationSeconds: 60,
        maxOutputBytes: 8_388_608,
      }),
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
      '0:1',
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
      probeArgs(BOUNDS, 'input'),
      audioArgs({
        bounds: BOUNDS,
        input: 'input',
        audioIndex: 0,
        maxDurationSeconds: 60,
        maxOutputBytes: 1,
      }),
    ]) {
      for (const arg of args) expect(arg).not.toMatch(/:\/\/|^\/|[;&|`$<>]/);
    }
  });

  test('an unknown duration takes key frames from the start (decoding still stops at -t)', () => {
    const args = frameArgs({
      bounds: BOUNDS,
      input: 'input',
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
    expect(() => probeArgs({ decoders: [], maxPixels: 1 }, 'input')).toThrow(TypeError);
    expect(() => probeArgs({ decoders: ['h264; rm'], maxPixels: 1 }, 'input')).toThrow(TypeError);
    expect(() => probeArgs({ decoders: ['h264'], maxPixels: 0 }, 'input')).toThrow(TypeError);
    const audio = (audioIndex: number, maxDurationSeconds: number) =>
      audioArgs({
        bounds: BOUNDS,
        input: 'input',
        audioIndex,
        maxDurationSeconds,
        maxOutputBytes: 1,
      });
    expect(() => audio(0, 1.5)).toThrow(TypeError);
    expect(() => audio(-1, 1)).toThrow(TypeError);
  });

  test('M-B: the decode cap is each configured edge rounded up to the coded alignment of 64, multiplied', () => {
    expect(decodePixelCap(1920, 1080)).toBe(1920 * 1088);
    // libavcodec allocates a true-portrait 1080x1920 as 1088x1920: inside the cap
    expect(1088 * 1920).toBeLessThanOrEqual(decodePixelCap(1920, 1080));
    expect(decodePixelCap(1280, 720)).toBe(1280 * 768);
    expect(decodePixelCap(64, 64)).toBe(64 * 64);
  });
});
