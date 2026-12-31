/** e2e-install: a package mirror outage alone never fails the browser jobs; a missing browser does. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEPS_ATTEMPT_TIMEOUT_MS, LAUNCH_CHECK, install, warningLine } from './e2e-install.mjs';

const BROWSER = [
  '--filter',
  '@fixora/e2e-tests',
  'exec',
  'playwright',
  'install',
  'chromium',
  'firefox',
];
const DEPS = [
  '--filter',
  '@fixora/e2e-tests',
  'exec',
  'playwright',
  'install-deps',
  'chromium',
  'firefox',
];
const LAUNCH = [
  '--filter',
  '@fixora/e2e-tests',
  'exec',
  'node',
  '--input-type=module',
  '-e',
  LAUNCH_CHECK,
];

/** A fake pnpm: `codes(kind, n)` gives the exit status of the n-th call of each kind. */
function harness(codes) {
  const calls = [];
  const pauses = [];
  const lines = [];
  const warnings = [];
  const kind = (args) =>
    JSON.stringify(args) === JSON.stringify(BROWSER)
      ? 'browser'
      : JSON.stringify(args) === JSON.stringify(DEPS)
        ? 'deps'
        : JSON.stringify(args) === JSON.stringify(LAUNCH)
          ? 'launch'
          : `unexpected ${JSON.stringify(args)}`;
  return {
    calls,
    pauses,
    lines,
    warnings,
    options: {
      run: (args, options) => {
        const k = kind(args);
        calls.push([k, options?.timeout]);
        return codes(k, calls.filter(([c]) => c === k).length);
      },
      sleep: (ms) => {
        pauses.push(ms);
        return Promise.resolve();
      },
      log: (line) => lines.push(line),
      warn: (line) => warnings.push(line),
      font: () => 'DejaVuSans.ttf: "DejaVu Sans" "Book"',
    },
  };
}
const kinds = (h) => h.calls.map(([k]) => k);

describe('e2e-install', () => {
  test('browser and system packages installed: success, no launch check, no warning', async () => {
    const h = harness(() => 0);
    assert.equal(await install(h.options), 0);
    assert.deepEqual(kinds(h), ['browser', 'deps']);
    assert.deepEqual(h.warnings, []);
  });

  test('each install-deps attempt is capped at four minutes; the download is not', async () => {
    const h = harness(() => 0);
    await install(h.options);
    assert.equal(DEPS_ATTEMPT_TIMEOUT_MS, 240_000);
    assert.deepEqual(h.calls, [
      ['browser', undefined],
      ['deps', 240_000],
    ]);
  });

  test('a failed browser download fails at once', async () => {
    const h = harness((k) => (k === 'browser' ? 1 : 0));
    assert.equal(await install(h.options), 1);
    assert.deepEqual(kinds(h), ['browser']);
  });

  test('a system package failure is retried 30 s and 90 s later, and a later success needs nothing more', async () => {
    const h = harness((k, n) => (k === 'deps' && n < 3 ? 100 : 0));
    assert.equal(await install(h.options), 0);
    assert.deepEqual(kinds(h), ['browser', 'deps', 'deps', 'deps']);
    assert.deepEqual(h.pauses, [30_000, 90_000]);
    assert.deepEqual(h.warnings, []);
  });

  test('three failed attempts but the browsers start: success with a warning naming exit and font', async () => {
    const h = harness((k) => (k === 'deps' ? 100 : 0));
    assert.equal(await install(h.options), 0);
    assert.deepEqual(kinds(h), ['browser', 'deps', 'deps', 'deps', 'launch']);
    assert.equal(h.warnings.length, 1);
    assert.match(h.warnings[0], /install-deps failed 3 times \(last exit 100\)/);
    assert.match(h.warnings[0], /DejaVu Sans/);
  });

  test('three failed attempts and a browser does not start: failure', async () => {
    const h = harness((k) => (k === 'deps' || k === 'launch' ? 1 : 0));
    assert.equal(await install(h.options), 1);
    assert.deepEqual(h.warnings, []);
    assert.match(h.lines.at(-1), /does not start/);
  });

  test('the launch check launches both browsers with the suites defaults, loads a page and fails closed', () => {
    assert.match(LAUNCH_CHECK, /from '@playwright\/test'/);
    assert.match(LAUNCH_CHECK, /for \(const type of \[chromium, firefox\]\) \{/);
    assert.match(LAUNCH_CHECK, /type\.launch\(\)/);
    assert.doesNotMatch(LAUNCH_CHECK, /channel|headless|process\.exit|catch/);
    assert.match(LAUNCH_CHECK, /page\.setContent\('<p>ok<\/p>'\)/);
    assert.match(LAUNCH_CHECK, /!== 'ok'\) throw new Error/);
  });

  test('the default warning is a GitHub Actions annotation', () => {
    assert.equal(warningLine('x'), '::warning::x');
  });
});
