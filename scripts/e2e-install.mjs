#!/usr/bin/env node
/**
 * `pnpm e2e:install` (CI browser jobs): the Chromium build of the pinned Playwright, then the system
 * packages it needs, tolerant of an Ubuntu package mirror outage.
 *
 * Until 2026-12-01 this was one `playwright install --with-deps chromium`. On the GitHub runner the
 * libraries Chromium needs are preinstalled; `--with-deps` adds mostly optional font packages, and
 * when the Ubuntu archive and security.ubuntu.com refused connections (main 31051f39, #560, #566)
 * apt exited 100 and failed the whole browser part.
 *
 * Now:
 *   1. `playwright install chromium`: the browsers the suites launch (full Chromium and the headless
 *      shell, the same set `--with-deps` installed), from Playwright's CDN, cached by version in CI.
 *      A failure here fails the step: without the browser nothing can run.
 *   2. `playwright install-deps chromium` (the same package set `--with-deps` installed): up to three
 *      attempts, each capped at four minutes, with pauses of 30 and 90 seconds between them.
 *   3. If every attempt failed, Chromium is launched headless (as every suite launches it) and loads a
 *      page. If that works, the step warns (a `::warning::` annotation naming the exit status and the
 *      font the runner resolves for sans-serif) and succeeds, so the suites run. If Chromium cannot
 *      start, the step fails as before. No suite compares screenshots; layout assertions (no
 *      horizontal scroll at 360 px, touch target sizes) use the runner's default sans-serif, which is
 *      the same with or without these packages as long as the image provides DejaVu.
 *
 * Recorded as a tolerance of the CI contract in docs/implementation/ci-speed-2026-12.md section 6.
 *
 *   node scripts/e2e-install.mjs      exit 0 ready (possibly with a warning), 1 not ready
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEPS_ATTEMPTS = 3;
/** Pauses before the second and third attempts, in milliseconds. */
export const DEPS_PAUSES_MS = Object.freeze([30_000, 90_000]);
/** The longest one install-deps attempt may run (a blackholed mirror otherwise waits on apt). */
export const DEPS_ATTEMPT_TIMEOUT_MS = 240_000;

export const PLAYWRIGHT = Object.freeze(['--filter', '@fixora/e2e-tests', 'exec', 'playwright']);
export const BROWSER_ARGS = Object.freeze([...PLAYWRIGHT, 'install', 'chromium']);
export const DEPS_ARGS = Object.freeze([...PLAYWRIGHT, 'install-deps', 'chromium']);

/** Launches Chromium headless with the suites' defaults and loads one page; any failure exits non-zero. */
export const LAUNCH_CHECK = [
  "import { chromium } from '@playwright/test';",
  'const browser = await chromium.launch();',
  'const page = await browser.newPage();',
  "await page.setContent('<p>ok</p>');",
  "if ((await page.textContent('p')) !== 'ok') throw new Error('Chromium loaded nothing');",
  'await browser.close();',
].join(' ');
export const LAUNCH_ARGS = Object.freeze([
  '--filter',
  '@fixora/e2e-tests',
  'exec',
  'node',
  '--input-type=module',
  '-e',
  LAUNCH_CHECK,
]);

/** The GitHub Actions annotation for a warning. */
export function warningLine(message) {
  return `::warning::${message}`;
}

/**
 * Runs pnpm with the arguments, streaming its output; returns the exit status (1 when it could not
 * start or was stopped by the timeout).
 */
function runPnpm(args, { timeout } = {}) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit', timeout });
  return typeof result.status === 'number' ? result.status : 1;
}

/** The font the runner resolves for sans-serif, for the warning; best effort. */
function sansSerifFont() {
  const result = spawnSync('fc-match', ['sans-serif'], { encoding: 'utf8', timeout: 10_000 });
  return result.status === 0 ? result.stdout.trim() : 'unknown (fc-match unavailable)';
}

/**
 * The install. `run(args, options)` runs pnpm and returns its exit status; `sleep(ms)` pauses; `log`
 * and `warn` print; `font()` names the sans-serif font. Returns the process exit code.
 */
export async function install({
  run = runPnpm,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  log = console.log,
  warn = (message) => console.log(warningLine(message)),
  font = sansSerifFont,
} = {}) {
  if (run([...BROWSER_ARGS]) !== 0) {
    log('e2e-install: the Chromium download failed');
    return 1;
  }
  let status = 0;
  for (let attempt = 1; attempt <= DEPS_ATTEMPTS; attempt += 1) {
    status = run([...DEPS_ARGS], { timeout: DEPS_ATTEMPT_TIMEOUT_MS });
    if (status === 0) return 0;
    if (attempt < DEPS_ATTEMPTS) {
      const pause = DEPS_PAUSES_MS[attempt - 1];
      log(
        `e2e-install: system packages attempt ${String(attempt)} of ${String(DEPS_ATTEMPTS)} failed (exit ${String(status)}); retrying in ${String(pause / 1000)} s`,
      );
      await sleep(pause);
    }
  }
  if (run([...LAUNCH_ARGS]) !== 0) {
    log('e2e-install: the system packages could not be installed and Chromium does not start');
    return 1;
  }
  warn(
    `e2e-install: playwright install-deps failed ${String(DEPS_ATTEMPTS)} times (last exit ${String(status)}); Chromium starts without those packages, so the suites run. Sans-serif resolves to: ${font()}`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  install().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`e2e-install: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
