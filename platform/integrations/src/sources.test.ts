import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

/**
 * FIX-ECO-006 plan D-7, D-15, D-19: what the package's source may never hold. Production source only
 * (test files and the test-support guard are excluded).
 */
const root = new URL('.', import.meta.url).pathname;
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'test-support' ? [] : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}
const files = sources(root).map((path) => ({
  path: path.slice(root.length),
  text: readFileSync(path, 'utf8'),
}));

describe('the integrations package source', () => {
  test('names no homeowner, household, property or work-order identifier (OD-W10-04 A, OD-W10-05 A)', () => {
    for (const file of files) {
      expect(file.text, file.path).not.toMatch(
        /\b(user|household|property|workOrder|work_order|homeowner)_?[Ii]d\b/,
      );
    }
  });

  test('has no switch that turns TLS verification off (proxy variables: the next test, no environment is read)', () => {
    for (const file of files) {
      expect(file.text, file.path).not.toMatch(
        /rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=|proxyEnv/,
      );
    }
  });

  test('reads the environment only to refuse the system transport under a test runner', () => {
    const readers = files
      .filter((file) => file.text.includes('process.env'))
      .map((file) => file.path);
    expect(readers).toEqual(['transport/transport.ts']);
    expect(
      files.find((f) => f.path === 'transport/transport.ts')?.text.match(/process\.env\.[A-Z_]+/g),
    ).toEqual(['process.env.VITEST']);
  });

  test('only the requester and the system resolver import a network built-in', () => {
    const network = /from 'node:(?:http|https|net|tls|dns|dns\/promises|dgram|http2)'/;
    const importers = files
      .filter((file) => network.test(file.text))
      .map((file) => file.path)
      .sort();
    expect(importers).toEqual(['transport/requester.ts', 'transport/resolver.ts']);
  });

  test('the package entry does not export the requester factory', () => {
    const index = files.find((f) => f.path === 'index.ts')?.text ?? '';
    expect(index).not.toMatch(/createHttpsRequester|systemResolver|pinnedLookup/);
  });
});
