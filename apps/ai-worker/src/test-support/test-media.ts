import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { findTool } from '../media/toolkit/binaries.js';

/**
 * Test-only: synthetic media made by the FFmpeg of this machine (FIX-DIAG-009 plan section 9,
 * security review M1), so the repository carries no binary fixture. Every clip comes from FFmpeg's
 * own test sources (`lavfi`), never a real recording; the malicious shapes are derived from them byte
 * by byte. The binaries are found exactly as the worker finds them (fixed system directories, or
 * `DIAGNOSIS_PROCESSING_TOOL_DIR` for a local install elsewhere): `undefined` when absent, and the
 * real-binary suites then skip with that reason.
 */
export type TestMediaName =
  | 'video'
  | 'quicktime'
  | 'silent'
  | 'opus'
  | 'tagged'
  | 'long'
  | 'mpeg4'
  | 'above1080p'
  | 'wide540'
  | 'matroska'
  | 'cover'
  | 'resolutionChange'
  | 'understated'
  | 'externalReference'
  | 'zeroStreams'
  | 'notVideo'
  | 'corrupt'
  | 'pcmOnly'
  | 'aacThenAc3'
  | 'ac3ThenAac'
  | 'landscapeH264'
  | 'portraitH264'
  | 'landscapeHevc'
  | 'portraitHevc'
  | 'overLongEdge'
  | 'overShortEdge'
  | 'veryLong';

export const TOOL_DIR = process.env.DIAGNOSIS_PROCESSING_TOOL_DIR;
export const FFMPEG = await findTool('ffmpeg', TOOL_DIR);
export const FFPROBE = await findTool('ffprobe', TOOL_DIR);
export const REAL_FFMPEG = FFMPEG !== undefined && FFPROBE !== undefined;

const SOURCE = (size: string, seconds: number, audio: false | 'aac' | 'opus'): string[] => [
  '-f',
  'lavfi',
  '-i',
  `testsrc2=size=${size}:rate=25`,
  ...(audio === false ? [] : ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000']),
  '-t',
  String(seconds),
];
const H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const HEVC = [
  '-c:v',
  'libx265',
  '-preset',
  'ultrafast',
  '-pix_fmt',
  'yuv420p',
  '-x265-params',
  'log-level=none',
  '-tag:v',
  'hvc1',
];
/** A second tone, for a second audio input. */
const TONE = ['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000'];

const RECIPES: Readonly<Partial<Record<TestMediaName, readonly string[]>>> = {
  video: [
    ...SOURCE('640x360', 4, 'aac'),
    ...H264,
    '-g',
    '25',
    '-c:a',
    'aac',
    '-shortest',
    '-f',
    'mp4',
  ],
  quicktime: [...SOURCE('320x240', 2, false), ...H264, '-f', 'mov'],
  silent: [...SOURCE('320x240', 3, false), ...H264, '-f', 'mp4'],
  opus: [...SOURCE('320x240', 2, 'opus'), ...H264, '-c:a', 'libopus', '-shortest', '-f', 'mp4'],
  tagged: [
    ...SOURCE('320x240', 2, 'aac'),
    ...H264,
    '-c:a',
    'aac',
    '-shortest',
    '-metadata',
    'title=SECRETTITLE',
    '-metadata',
    'comment=SECRETCOMMENT',
    '-metadata',
    'location=+29.7604-095.3698/',
    '-f',
    'mp4',
  ],
  long: [...SOURCE('160x120', 70, false), ...H264, '-f', 'mp4'],
  mpeg4: [...SOURCE('320x240', 1, false), '-c:v', 'mpeg4', '-f', 'mp4'],
  above1080p: [...SOURCE('1920x1088', 1, false), ...H264, '-f', 'mp4'],
  wide540: [...SOURCE('3840x540', 1, false), ...H264, '-f', 'mp4'],
  matroska: [...SOURCE('320x240', 1, false), ...H264, '-f', 'matroska'],
  // review M-A: audio a phone may carry beside, or instead of, an accepted track
  pcmOnly: [...SOURCE('320x240', 2, 'aac'), ...H264, '-c:a', 'pcm_s16le', '-shortest', '-f', 'mov'],
  aacThenAc3: [
    ...SOURCE('320x240', 2, 'aac'),
    ...TONE,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:a',
    ...H264,
    '-c:a:0',
    'aac',
    '-c:a:1',
    'ac3',
    '-shortest',
    '-f',
    'mp4',
  ],
  ac3ThenAac: [
    ...SOURCE('320x240', 2, 'aac'),
    ...TONE,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:a',
    ...H264,
    '-c:a:0',
    'ac3',
    '-c:a:1',
    'aac',
    '-shortest',
    '-f',
    'mp4',
  ],
  // review M-B: exactly the decided edges, both orientations, both codecs; and just over each edge
  landscapeH264: [...SOURCE('1920x1080', 1, false), ...H264, '-f', 'mp4'],
  portraitH264: [...SOURCE('1080x1920', 1, false), ...H264, '-f', 'mp4'],
  landscapeHevc: [...SOURCE('1920x1080', 1, false), ...HEVC, '-f', 'mp4'],
  portraitHevc: [...SOURCE('1080x1920', 1, false), ...HEVC, '-f', 'mp4'],
  overLongEdge: [...SOURCE('1922x1080', 1, false), ...H264, '-f', 'mp4'],
  overShortEdge: [...SOURCE('1082x1920', 1, false), ...H264, '-f', 'mp4'],
  // review m-C: a legitimate video far over the limit, many packets: 30 minutes at 60 frames a second
  veryLong: [
    '-f',
    'lavfi',
    '-i',
    'color=c=gray:size=64x48:rate=60',
    '-t',
    '1800',
    ...H264,
    '-f',
    'mp4',
  ],
};

function ffmpeg(args: readonly string[], cwd: string): void {
  if (FFMPEG === undefined) throw new Error('no ffmpeg');
  const run = spawnSync(FFMPEG, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
    cwd,
    shell: false,
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 120_000,
  });
  if (run.status !== 0) throw new Error(`test media could not be generated: ${String(run.stderr)}`);
}

const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const box = (type: string, body: Buffer): Buffer =>
  Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]);

/** The boxes of an MP4/MOV, rewritten: `edit` may replace a box by type (containers are walked). */
function rewrite(buf: Buffer, edit: (type: string, body: Buffer) => Buffer | undefined): Buffer {
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'dinf']);
  const out: Buffer[] = [];
  let at = 0;
  while (at + 8 <= buf.length) {
    const size = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + size);
    if (containers.has(type)) out.push(box(type, rewrite(body, edit)));
    else out.push(edit(type, body) ?? buf.subarray(at, at + size));
    at += size;
  }
  return Buffer.concat(out);
}

/**
 * A QuickTime external reference: the track's data reference becomes a Mac alias record whose
 * absolute path names `target`, as `mov_read_dref` reads it. With external references enabled the
 * demuxer would open that path; the toolkit's runs must not.
 */
export function withExternalReference(mov: Buffer, target: string): Buffer {
  const alias = Buffer.concat([
    Buffer.alloc(10),
    Buffer.from([12]),
    Buffer.from('Macintosh HD'.padEnd(27, '\0'), 'latin1'),
    Buffer.alloc(12),
    Buffer.from([target.split('/').at(-1)?.length ?? 0]),
    Buffer.from((target.split('/').at(-1) ?? '').padEnd(63, '\0'), 'latin1'),
    Buffer.alloc(16),
    Buffer.from([0, 1, 0, 1]),
    Buffer.alloc(16),
    Buffer.from([0, 2, 0, target.length]),
    Buffer.from(target.length % 2 === 1 ? `${target}\0` : target, 'latin1'),
    Buffer.from([0xff, 0xff, 0, 0]),
  ]);
  const entry = box('alis', Buffer.concat([u32(0), alias]));
  return rewrite(mov, (type) =>
    type === 'dref' ? box('dref', Buffer.concat([u32(0), u32(1), entry])) : undefined,
  );
}

/** Every header duration (`mvhd`, `tkhd`, `mdhd`) rewritten to claim five seconds. */
function understate(mp4: Buffer): Buffer {
  const out = Buffer.from(mp4);
  for (const type of ['mvhd', 'mdhd', 'tkhd']) {
    let at = out.indexOf(type, 0, 'latin1');
    while (at !== -1) {
      if (out[at + 4] === 0) {
        if (type === 'tkhd') out.writeUInt32BE(5_000, at + 24);
        else out.writeUInt32BE(out.readUInt32BE(at + 16) * 5, at + 20);
      }
      at = out.indexOf(type, at + 4, 'latin1');
    }
  }
  return out;
}

/** Every synthetic object, generated once per suite; `undefined` without FFmpeg. */
export function makeTestMedia(): Readonly<Record<TestMediaName, Uint8Array>> | undefined {
  if (!REAL_FFMPEG) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'fixora-test-media-'));
  try {
    const made: Partial<Record<TestMediaName, Buffer>> = {};
    for (const [name, recipe] of Object.entries(RECIPES)) {
      ffmpeg([...recipe, `${name}.out`], dir);
      made[name as TestMediaName] = readFileSync(join(dir, `${name}.out`));
    }
    // cover art beside the video: an attached picture stream (the MP4 muxer writes it last)
    ffmpeg(
      [
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=64x64',
        '-frames:v',
        '1',
        '-c:v',
        'mjpeg',
        '-f',
        'image2',
        'cover.jpg',
      ],
      dir,
    );
    ffmpeg(
      [
        '-i',
        'cover.jpg',
        '-i',
        'video.out',
        '-map',
        '0',
        '-map',
        '1',
        '-c',
        'copy',
        '-disposition:v:0',
        'attached_pic',
        '-f',
        'mp4',
        'cover.out',
      ],
      dir,
    );
    made.cover = readFileSync(join(dir, 'cover.out'));
    // a stream that changes from 320x240 to 2560x1440 mid-way, its headers repeated in-band
    for (const [name, size] of [
      ['a', '320x240'],
      ['b', '2560x1440'],
    ] as const) {
      ffmpeg(
        [...SOURCE(size, 2, false), ...H264, '-bsf:v', 'dump_extra', '-f', 'h264', `${name}.h264`],
        dir,
      );
    }
    writeFileSync(
      join(dir, 'ab.h264'),
      Buffer.concat([readFileSync(join(dir, 'a.h264')), readFileSync(join(dir, 'b.h264'))]),
    );
    ffmpeg(
      ['-r', '25', '-f', 'h264', '-i', 'ab.h264', '-c', 'copy', '-f', 'mp4', 'change.out'],
      dir,
    );
    made.resolutionChange = readFileSync(join(dir, 'change.out'));
    made.understated = understate(made.long ?? Buffer.alloc(0));
    made.externalReference = withExternalReference(
      made.quicktime ?? Buffer.alloc(0),
      '/Volumes/Data/x/fifo',
    );
    // a container with no stream at all: ftyp, then a movie header and nothing else
    const mvhd = box(
      'mvhd',
      Buffer.concat([u32(0), u32(0), u32(0), u32(1000), u32(0), Buffer.alloc(80)]),
    );
    made.zeroStreams = Buffer.concat([
      box('ftyp', Buffer.from('isom\0\0\x02\0isomiso2mp41', 'latin1')),
      box('moov', mvhd),
    ]);
    made.notVideo = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'latin1');
    // a truncated container: the header claims more than is there
    made.corrupt = (made.video ?? Buffer.alloc(0)).subarray(0, 3_000);
    return made as Record<TestMediaName, Uint8Array>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
