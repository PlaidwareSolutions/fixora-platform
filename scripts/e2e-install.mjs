#!/usr/bin/env node
/**
 * `pnpm e2e:install` (CI browser jobs and local runs): the Chromium build of the pinned Playwright,
 * then the system packages it needs, tolerant of an Ubuntu mirror outage.
 *
 * Until 2026-12-01 this was one `playwright install --with-deps chromium`. On the GitHub runner the
 * libraries Chromium needs are preinstalled; `--with-deps` adds only optional font packages (CJK,
 * Thai, Unifont, X11 fonts), and when the Ubuntu archive and security.ubuntu.com refused connections
 * (main 31051f39, #560, #566) apt exited 100 and failed the whole browser part.
 *
 * Now:
 *   1. `playwright install chromium`: the browser itself, from Playwright's CDN (cached by version in
 *      CI). A failure here fails the step: without the browser nothing can run.
 *   2. `playwright install-deps chromium`: the system packages, up to three attempts with a pause
 *      between (an outage is often minutes long).
 *   3. If every attempt failed, Chromium is launched once and renders a page. If that works, the
 *      missing packages were optional fonts: the step warns (a `::warning::` annotation in CI) and
 *      succeeds, so the suites run; no suite compares screenshots, so fonts cannot change a result.
 *      If Chromium cannot start, the step fails as before.
 *
 *   node scripts/e2e-install.mjs      exit 0 ready (possibly with a warning), 1 not ready
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEPS_ATTEMPTS = 3;
/** Pauses before the second and third attempts, in milliseconds. */
export const DEPS_PAUSES_MS = Object.freeze([30_000, 90_000]);

const PLAYWRIGHT = ['--filter', '@fixora/e2e-tests', 'exec', 'playwright'];

/** Launches Chromium headless and renders one page; any failure exits non-zero. */
export const LAUNCH_CHECK = [
  "import { chromium } from '@playwright/test';",
  'const browser = await chromium.launch();',
  'const page = await browser.newPage();',
  "await page.setContent('<p>ok</p>');",
  "if ((await page.textContent('p')) !== 'ok') throw new Error('Chromium rendered nothing');",
  'await browser.close();',
].join(' ');

/** Runs pnpm with the arguments, streaming its output; returns the exit status (1 when it could not start). */
function runPnpm(args) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit' });
  return typeof result.status === 'number' ? result.status : 1;
}

/**
 * The install. `run(args)` runs pnpm and returns its exit status; `sleep(ms)` pauses; `log` and
 * `warn` print. Returns the process exit code.
 */
export async function install({
  run = runPnpm,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  log = console.log,
  warn = (message) => console.log(`::warning::${message}`),
} = {}) {
  if (run([...PLAYWRIGHT, 'install', 'chromium']) !== 0) {
    log('e2e-install: the Chromium download failed');
    return 1;
  }
  for (let attempt = 1; attempt <= DEPS_ATTEMPTS; attempt += 1) {
    if (run([...PLAYWRIGHT, 'install-deps', 'chromium']) === 0) return 0;
    if (attempt < DEPS_ATTEMPTS) {
      const pause = DEPS_PAUSES_MS[attempt - 1];
      log(
        `e2e-install: system packages attempt ${String(attempt)} of ${String(DEPS_ATTEMPTS)} failed; retrying in ${String(pause / 1000)} s`,
      );
      await sleep(pause);
    }
  }
  const launch = run([
    '--filter',
    '@fixora/e2e-tests',
    'exec',
    'node',
    '--input-type=module',
    '-e',
    LAUNCH_CHECK,
  ]);
  if (launch !== 0) {
    log('e2e-install: the system packages could not be installed and Chromium does not start');
    return 1;
  }
  warn(
    `e2e-install: the Playwright system packages could not be installed after ${String(DEPS_ATTEMPTS)} attempts (package mirror unavailable); Chromium starts without them, so the suites run with the runner's own fonts`,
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
