#!/usr/bin/env node
/**
 * FIX-DIAG-009 (security review M3, lead ruling): installs FFmpeg on the CI runner, so the AI
 * worker's real-binary suites run against a real `ffmpeg` and `ffprobe` in `/usr/bin`. The CI step
 * that calls it runs only when `ci-prepare` found a change to the AI worker's media code or tests
 * (`media_tools=true`); everything else skips it and costs no minutes. One step in the existing job,
 * never a job of its own (owner rule of 2026-11-01 on Actions minutes). Debian/Ubuntu's own package,
 * no third-party source; the version installed is printed for the record.
 *
 *   node scripts/ci-media-tools.mjs      exit 0 installed, 1 failed
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The exact commands, in order: refresh the index, install the one package without extras. */
export const INSTALL_COMMANDS = Object.freeze([
  Object.freeze(['sudo', ['apt-get', 'update', '-qq']]),
  Object.freeze(['sudo', ['apt-get', 'install', '-y', '-qq', '--no-install-recommends', 'ffmpeg']]),
]);

export function main(run = execFileSync, out = console.log) {
  try {
    for (const [command, args] of INSTALL_COMMANDS) run(command, args, { stdio: 'inherit' });
    const version = String(
      run('/usr/bin/ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8' }),
    ).split('\n')[0];
    out(`ci-media-tools OK ${version}`);
    return 0;
  } catch (error) {
    out(`ci-media-tools FAIL ${error instanceof Error ? error.message : 'unknown failure'}`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main();
