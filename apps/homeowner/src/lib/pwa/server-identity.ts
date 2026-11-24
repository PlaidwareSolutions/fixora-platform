import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Server only (FIX-HO-018 D9): the build id Next wrote at `next build` (`.next/BUILD_ID`, a new
 * value on every build, so the service worker script changes with every build) and the time this
 * process started. Read once; any failure gives `undefined`, which the identity shows as `unknown`.
 */
let cachedBuildId: string | undefined | null = null;
const STARTED_AT = new Date().toISOString();

export function readBuildId(): string | undefined {
  if (cachedBuildId !== null) return cachedBuildId;
  try {
    cachedBuildId = readFileSync(join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim();
  } catch {
    cachedBuildId = undefined;
  }
  return cachedBuildId;
}

export function processStartedAt(): string {
  return STARTED_AT;
}
