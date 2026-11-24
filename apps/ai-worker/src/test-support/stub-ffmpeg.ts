import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Test-only: stand-in `ffmpeg` and `ffprobe` binaries (FIX-DIAG-009 security review M3a), so every
 * control of the toolkit that does not need a real decoder runs in every CI run. Each is a tiny Node
 * script with an absolute interpreter line (the tool runs with an empty environment, so `env node`
 * would not resolve), placed in a directory the test passes as the explicit tool directory: the
 * same resolution code as production selects it. Each run appends what it was given (argv, working
 * directory, environment keys, pid) to a log the test reads, and behaves as the control file says.
 */
export type StubMode = 'ok' | 'hang' | 'flood' | 'fail' | 'big-frames' | 'no-frames';

export interface StubControl {
  readonly mode: StubMode;
  /** Applies only to this tool; the other one answers `ok`. */
  readonly tool?: 'ffmpeg' | 'ffprobe';
  readonly stderr?: string;
  /** The ffprobe stream answer in `ok` mode. */
  readonly probe?: unknown;
  /** The ffprobe packet answer (csv) in `ok` mode. */
  readonly packets?: string;
  /** FFmpeg's stream listing on standard error for the inventory run. */
  readonly inventory?: string;
}

export interface StubRun {
  readonly tool: 'ffmpeg' | 'ffprobe';
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: readonly string[];
  readonly pid: number;
}

export const STUB_PROBE = Object.freeze({
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '4.000000' },
  streams: [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'h264',
      width: 640,
      height: 360,
      duration: '4.000000',
      disposition: { attached_pic: 0 },
    },
    { index: 1, codec_type: 'audio', codec_name: 'aac', duration: '4.000000' },
  ],
});

export const STUB_PACKETS = '0.000000,0.040000\n3.960000,0.040000\n';
export const STUB_INVENTORY = [
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input':",
  '  Duration: 00:00:04.00, start: 0.000000, bitrate: 100 kb/s',
  '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 640x360, 25 fps (default)',
  '  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp (default)',
  'At least one output file must be specified',
  '',
].join('\n');

const SCRIPT = (tool: string, controlPath: string, logPath: string) => `#!${process.execPath}
'use strict';
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ tool: ${JSON.stringify(tool)}, argv: args, cwd: process.cwd(), env: Object.keys(process.env), pid: process.pid }) + '\\n');
const control = JSON.parse(fs.readFileSync(${JSON.stringify(controlPath)}, 'utf8'));
const out = (text) => { const b = Buffer.from(text); for (let at = 0; at < b.length; ) at += fs.writeSync(1, b, at); };
if (args.includes('-version')) { out('${tool} version 9.9-stub Copyright\\n'); process.exit(0); }
if (args.includes('-demuxers')) { out(' D  mov,mp4,m4a,3gp,3g2,mj2 QuickTime / MOV\\n'); process.exit(0); }
if (args.includes('-decoders')) { out(' V....D h264 H.264\\n V....D hevc HEVC\\n A....D aac AAC\\n A....D opus Opus\\n'); process.exit(0); }
if (args.includes('-encoders')) { out(' V....D mjpeg MJPEG\\n A....D pcm_s16le PCM\\n'); process.exit(0); }
const mode = control.tool === undefined || control.tool === ${JSON.stringify(tool)} ? control.mode : 'ok';
if (mode === 'hang') { setInterval(() => {}, 1000); return; }
if (mode === 'flood') { const chunk = 'x'.repeat(65536); for (let i = 0; i < 200; i++) out(chunk); process.exit(0); }
if (mode === 'fail') { process.stderr.write(control.stderr || 'stub failure'); process.exit(1); }
if (${JSON.stringify(tool)} === 'ffprobe') {
  if (args.includes('-select_streams')) out(control.packets); else out(JSON.stringify(control.probe));
  process.exit(0);
}
if (args.includes('info')) { process.stderr.write(control.inventory); process.exit(1); }
const target = args[args.length - 1];
if (target === 'clean.mov') { fs.writeFileSync('clean.mov', Buffer.alloc(100)); process.exit(0); }
if (target === 'audio.wav') { fs.writeFileSync('audio.wav', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(200)])); process.exit(0); }
if (mode === 'no-frames') process.exit(0);
const size = mode === 'big-frames' ? 4096 : 64;
for (let i = 1; i <= 3; i++) fs.writeFileSync('frame-00' + i + '.jpg', Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(size)]));
process.exit(0);
`;

export interface StubTools {
  readonly dir: string;
  set(control: StubControl): void;
  runs(): readonly StubRun[];
  clear(): void;
  remove(): void;
}

export function createStubTools(): StubTools {
  const dir = mkdtempSync(join(tmpdir(), 'fixora-stub-tools-'));
  const controlPath = join(dir, 'control.json');
  const logPath = join(dir, 'runs.log');
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const path = join(dir, tool);
    writeFileSync(path, SCRIPT(tool, controlPath, logPath));
    chmodSync(path, 0o755);
  }
  const set = (control: StubControl): void => {
    writeFileSync(
      controlPath,
      JSON.stringify({
        probe: STUB_PROBE,
        packets: STUB_PACKETS,
        inventory: STUB_INVENTORY,
        ...control,
      }),
    );
  };
  set({ mode: 'ok' });
  writeFileSync(logPath, '');
  return {
    dir,
    set,
    runs: () =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as StubRun),
    clear: () => {
      writeFileSync(logPath, '');
    },
    remove: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
