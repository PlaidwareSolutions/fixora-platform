/** e2e-install: a package mirror outage alone never fails the browser jobs; a missing browser does. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEPS_ATTEMPTS, DEPS_PAUSES_MS, install } from './e2e-install.mjs';

/** A fake pnpm: `codes(step, call)` gives the exit status of each call by its step. */
function harness(codes) {
  const calls = [];
  const pauses = [];
  const lines = [];
  const warnings = [];
  const step = (args) =>
    args.includes('install-deps')
      ? 'deps'
      : args.includes('install')
        ? 'browser'
        : args.includes('node')
          ? 'launch'
          : 'other';
  return {
    calls,
    pauses,
    lines,
    warnings,
    options: {
      run: (args) => {
        calls.push(step(args));
        return codes(step(args), calls.filter((c) => c === step(args)).length);
      },
      sleep: (ms) => {
        pauses.push(ms);
        return Promise.resolve();
      },
      log: (line) => lines.push(line),
      warn: (line) => warnings.push(line),
    },
  };
}

describe('e2e-install', () => {
  test('browser and system packages installed: success, no launch check, no warning', async () => {
    const h = harness(() => 0);
    assert.equal(await install(h.options), 0);
    assert.deepEqual(h.calls, ['browser', 'deps']);
    assert.deepEqual(h.warnings, []);
  });

  test('a failed browser download fails at once', async () => {
    const h = harness((step) => (step === 'browser' ? 1 : 0));
    assert.equal(await install(h.options), 1);
    assert.deepEqual(h.calls, ['browser']);
  });

  test('a system package failure is retried with pauses, and a later success needs nothing more', async () => {
    const h = harness((step, n) => (step === 'deps' && n < 3 ? 100 : 0));
    assert.equal(await install(h.options), 0);
    assert.deepEqual(h.calls, ['browser', 'deps', 'deps', 'deps']);
    assert.deepEqual(h.pauses, DEPS_PAUSES_MS.slice(0, 2));
    assert.deepEqual(h.warnings, []);
  });

  test('every attempt failed but Chromium starts: success with a warning', async () => {
    const h = harness((step) => (step === 'deps' ? 100 : 0));
    assert.equal(await install(h.options), 0);
    assert.deepEqual(h.calls, ['browser', ...Array(DEPS_ATTEMPTS).fill('deps'), 'launch']);
    assert.equal(h.warnings.length, 1);
    assert.match(h.warnings[0], /could not be installed/);
  });

  test('every attempt failed and Chromium does not start: failure', async () => {
    const h = harness((step) => (step === 'deps' || step === 'launch' ? 1 : 0));
    assert.equal(await install(h.options), 1);
    assert.deepEqual(h.warnings, []);
    assert.match(h.lines.at(-1), /does not start/);
  });
});
