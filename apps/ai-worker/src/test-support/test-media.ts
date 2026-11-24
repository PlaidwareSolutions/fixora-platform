import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { findOnPath } from '../media/toolkit/binaries.js';

/**
 * Test-only: synthetic media made by the FFmpeg of this machine (FIX-DIAG-009 plan section 9), so
 * the repository carries no binary fixture. Every clip is generated from FFmpeg's own test sources
 * (`lavfi`), never from a real recording. `undefined` when FFmpeg is not on `PATH`: the suites that
 * need a real binary then skip with that reason.
 */
export type TestMediaName =
  | 'video'
  | 'quicktime'
  | 'silent'
  | 'long'
  | 'mpeg4'
  | 'above1080p'
  | 'matroska'
  | 'jpeg'
  | 'png'
  | 'corrupt';

export const FFMPEG_ON_PATH = await findOnPath('ffmpeg', process.env.PATH);
export const FFPROBE_ON_PATH = await findOnPath('ffprobe', process.env.PATH);
export const REAL_FFMPEG = FFMPEG_ON_PATH !== undefined && FFPROBE_ON_PATH !== undefined;

const SOURCE = (size: string, seconds: number, audio: boolean): string[] => [
  '-f',
  'lavfi',
  '-i',
  `testsrc2=size=${size}:rate=25`,
  ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : []),
  '-t',
  String(seconds),
];

const RECIPES: Readonly<Record<Exclude<TestMediaName, 'corrupt'>, readonly string[]>> = {
  video: [
    ...SOURCE('640x360', 4, true),
    '-c:v',
    'libx264',
    '-g',
    '25',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    '-f',
    'mp4',
  ],
  quicktime: [
    ...SOURCE('320x240', 2, false),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-f',
    'mov',
  ],
  silent: [...SOURCE('320x240', 3, false), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'mp4'],
  long: [
    ...SOURCE('160x120', 70, false),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-f',
    'mp4',
  ],
  mpeg4: [...SOURCE('320x240', 1, false), '-c:v', 'mpeg4', '-f', 'mp4'],
  above1080p: [
    ...SOURCE('1920x1088', 1, false),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-f',
    'mp4',
  ],
  matroska: [
    ...SOURCE('320x240', 1, false),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-f',
    'matroska',
  ],
  jpeg: [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x480',
    '-frames:v',
    '1',
    '-f',
    'image2',
    '-c:v',
    'mjpeg',
  ],
  png: [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x480',
    '-frames:v',
    '1',
    '-f',
    'image2',
    '-c:v',
    'png',
  ],
};

/** Every synthetic object, generated once per suite; `undefined` without FFmpeg. */
export function makeTestMedia(): Readonly<Record<TestMediaName, Uint8Array>> | undefined {
  if (FFMPEG_ON_PATH === undefined) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'fixora-test-media-'));
  try {
    const made: Partial<Record<TestMediaName, Uint8Array>> = {};
    for (const [name, recipe] of Object.entries(RECIPES)) {
      const out = join(dir, `${name}.out`);
      const run = spawnSync(
        FFMPEG_ON_PATH,
        ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...recipe, out],
        { shell: false, stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000 },
      );
      if (run.status !== 0) {
        throw new Error(`test media ${name} could not be generated: ${String(run.stderr)}`);
      }
      made[name as TestMediaName] = new Uint8Array(readFileSync(out));
    }
    const video = made.video;
    if (video === undefined) throw new Error('no test video');
    // a truncated container: the header claims more than is there
    made.corrupt = video.slice(0, 3_000);
    return made as Record<TestMediaName, Uint8Array>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
