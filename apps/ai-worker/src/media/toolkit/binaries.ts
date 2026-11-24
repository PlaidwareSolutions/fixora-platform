import { constants } from 'node:fs';
import { access, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

import { LIST_ARGS, REQUIRED_ENCODERS, VERSION_ARGS } from './ffmpeg-args.js';
import { runTool } from './run.js';

/**
 * The FFmpeg binaries of the image (FIX-DIAG-009 plan D-7): a system package, never an npm
 * dependency. Resolved once at start-up from `PATH` to absolute paths, so no later run depends on the
 * environment; checked once for the demuxers, decoders and encoders the toolkit uses.
 */
export interface MediaToolBinaries {
  readonly ffmpeg: string;
  readonly ffprobe: string;
}

/** The prefix of every call's temp directory; stale ones are removed at start-up. */
export const WORK_DIR_PREFIX = 'fixora-media-';

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first executable `name` on `pathValue`, as an absolute path, or `undefined`. */
export async function findOnPath(
  name: 'ffmpeg' | 'ffprobe',
  pathValue: string | undefined,
): Promise<string | undefined> {
  for (const dir of (pathValue ?? '').split(delimiter)) {
    if (dir === '' || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (await executable(candidate)) return candidate;
  }
  return undefined;
}

export type ToolkitCheck =
  | { readonly ok: true; readonly binaries: MediaToolBinaries; readonly version: string }
  | { readonly ok: false; readonly missing: readonly string[] };

/** The names of the second column of `-demuxers`, `-decoders` or `-encoders`. */
function listed(text: string): ReadonlySet<string> {
  const names = new Set<string>();
  for (const line of text.split('\n')) {
    const columns = line.trim().split(/\s+/);
    if (columns.length >= 2 && columns[1] !== undefined && columns[1] !== '=') {
      for (const name of columns[1].split(',')) names.add(name);
    }
  }
  return names;
}

/**
 * Finds both binaries and checks they run and carry what the toolkit needs: every demuxer of the
 * allowed types, a decoder for every allowed video codec, and the two encoders. Each run is bounded
 * by `timeoutMs`. `missing` names binaries and components, never a path.
 */
export async function checkToolkit(input: {
  readonly pathValue: string | undefined;
  readonly demuxers: readonly string[];
  readonly videoCodecs: readonly string[];
  readonly timeoutMs: number;
}): Promise<ToolkitCheck> {
  const ffmpeg = await findOnPath('ffmpeg', input.pathValue);
  const ffprobe = await findOnPath('ffprobe', input.pathValue);
  const missing: string[] = [];
  if (ffmpeg === undefined) missing.push('ffmpeg');
  if (ffprobe === undefined) missing.push('ffprobe');
  if (ffmpeg === undefined || ffprobe === undefined) return { ok: false, missing };
  const cwd = await mkdtemp(join(tmpdir(), WORK_DIR_PREFIX));
  try {
    const ask = async (binary: string, args: readonly string[]): Promise<string | undefined> => {
      const outcome = await runTool({
        binary,
        args,
        cwd,
        signal: AbortSignal.timeout(input.timeoutMs),
        maxStdoutBytes: 4_194_304,
      });
      return outcome.kind === 'exited' && outcome.code === 0
        ? outcome.stdout.toString('utf8')
        : undefined;
    };
    const version = await ask(ffmpeg, VERSION_ARGS);
    if (version === undefined) missing.push('ffmpeg');
    if ((await ask(ffprobe, VERSION_ARGS)) === undefined) missing.push('ffprobe');
    if (missing.length > 0) return { ok: false, missing };
    const demuxers = listed((await ask(ffmpeg, LIST_ARGS.demuxers)) ?? '');
    const decoders = listed((await ask(ffmpeg, LIST_ARGS.decoders)) ?? '');
    const encoders = listed((await ask(ffmpeg, LIST_ARGS.encoders)) ?? '');
    for (const demuxer of input.demuxers) {
      if (!demuxer.split(',').some((name) => demuxers.has(name))) {
        missing.push(`demuxer ${demuxer}`);
      }
    }
    for (const codec of input.videoCodecs) {
      if (!decoders.has(codec)) missing.push(`decoder ${codec}`);
    }
    for (const encoder of REQUIRED_ENCODERS) {
      if (!encoders.has(encoder)) missing.push(`encoder ${encoder}`);
    }
    if (missing.length > 0) return { ok: false, missing };
    const line = /^ffmpeg version (\S+)/.exec(version ?? '')?.[1] ?? 'unknown';
    return {
      ok: true,
      binaries: Object.freeze({ ffmpeg, ffprobe }),
      version: /^[\w.+~:-]{1,64}$/.test(line) ? line : 'unknown',
    };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/**
 * Removes the temp directories a crashed process left (a kill during a run skips its `finally`).
 * One AI worker process per container, so every such directory is stale at start-up.
 */
export async function removeStaleWorkDirs(root: string = tmpdir()): Promise<number> {
  let removed = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(WORK_DIR_PREFIX)) {
      await rm(join(root, entry.name), { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}
