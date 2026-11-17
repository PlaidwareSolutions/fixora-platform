/**
 * FIX-VS-002 Part 2 review M1: the Staging Playwright config must keep trace, screenshot and video
 * off. A trace records typed values, so any other setting writes the synthetic account's password
 * into `test-results trace.zip` on a failing run. The check reads the committed source with
 * comments removed, so a comment cannot satisfy it and an edit cannot slip past it.
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const FILE = new URL('../tests/e2e/src/playwright.staging.config.ts', import.meta.url);

/** The source without block and line comments. */
export function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** The value written for `key` in the config, or undefined when it is absent. */
export function setting(source, key) {
  const found = [...code(source).matchAll(new RegExp(`\\b${key}\\s*:\\s*([^,\\n}]+)`, 'g'))];
  return found.map((m) => m[1].trim());
}

describe('the Staging Playwright config keeps credential-bearing artefacts off', () => {
  const source = readFileSync(FILE, 'utf8');
  for (const key of ['trace', 'screenshot', 'video']) {
    test(`${key} is 'off' everywhere it is set, and set at least once`, () => {
      const values = setting(source, key);
      assert.ok(values.length > 0, `${key} must be set explicitly`);
      for (const value of values) assert.equal(value, "'off'", `${key} is ${value}`);
    });
  }
  test('the check itself can fail: a retaining setting is seen', () => {
    assert.deepEqual(setting("use: { trace: 'retain-on-failure', screenshot: 'off' }", 'trace'), [
      "'retain-on-failure'",
    ]);
    assert.deepEqual(setting("// trace: 'on'\nuse: { screenshot: 'off' }", 'trace'), []);
  });
  test('the config does not turn on a report that embeds traces or videos', () => {
    assert.doesNotMatch(code(source), /\bvideo\s*:\s*'(on|retain-on-failure|on-first-retry)'/);
  });
});
