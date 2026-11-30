import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Server only (FIX-TECH-015 D9, the FIX-HO-018 D9 copy): what `next build` wrote: the build id (`.next/BUILD_ID`, new on
 * every build) and when it was written (the build's time: on Railway the build runs as part of
 * the deployment). Both are constant for a build, so neither changes on a restart, and neither
 * says when the process started (review m3). Read once; any failure gives `undefined`.
 */
interface BuildFile {
  readonly id: string | undefined;
  readonly builtAt: string | undefined;
}

let cached: BuildFile | undefined;

function readBuildFile(): BuildFile {
  if (cached !== undefined) return cached;
  const path = join(process.cwd(), '.next', 'BUILD_ID');
  try {
    cached = {
      id: readFileSync(path, 'utf8').trim(),
      builtAt: statSync(path).mtime.toISOString(),
    };
  } catch {
    cached = { id: undefined, builtAt: undefined };
  }
  return cached;
}

export function readBuildId(): string | undefined {
  return readBuildFile().id;
}

export function readBuiltAt(): string | undefined {
  return readBuildFile().builtAt;
}
