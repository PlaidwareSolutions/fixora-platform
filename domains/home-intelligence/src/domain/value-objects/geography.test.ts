import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  addressZipCode,
  isDisplayName,
  isIanaTimeZone,
  isZipCode,
  readZipCode,
} from './geography.js';

describe('FIX-HOME-006 geography values (D1, D14)', () => {
  test('a ZIP is five digits; a ZIP+4 reads as its ZIP; nothing else is a ZIP', () => {
    expect(isZipCode('77001')).toBe(true);
    for (const bad of ['7700', '770011', '7700a', ' 77001', '77001-1234', 77001, null]) {
      expect(isZipCode(bad), String(bad)).toBe(false);
    }
    expect(readZipCode('77001')).toBe('77001');
    expect(readZipCode('77001-1234')).toBe('77001');
    for (const bad of ['77001-12', '77001 1234', 'abcde', '', undefined, 77001]) {
      expect(readZipCode(bad), String(bad)).toBeUndefined();
    }
  });

  test('only a United States address has a ZIP for the market resolution (D2)', () => {
    expect(addressZipCode({ countryCode: 'US', postalCode: '77001-1234' })).toBe('77001');
    expect(addressZipCode({ countryCode: 'CA', postalCode: '77001' })).toBeUndefined();
    expect(addressZipCode(null)).toBeUndefined();
  });

  test("a time zone is valid only when the runtime's IANA list holds it (AC-11)", () => {
    const [first] = Intl.supportedValuesOf('timeZone');
    expect(isIanaTimeZone(first)).toBe(true);
    for (const bad of ['Mars/Olympus_Mons', 'not a zone', '', 'X'.repeat(65), 7, null]) {
      expect(isIanaTimeZone(bad), String(bad)).toBe(false);
    }
  });

  test('a display name is 1 to 120 printable characters, not blank', () => {
    expect(isDisplayName('Placeholder market (corridor to be named)')).toBe(true);
    for (const bad of ['', '   ', 'a'.repeat(121), 'line\nbreak', 3]) {
      expect(isDisplayName(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

/**
 * AC-02 (requirement invariant 1; FD-01 consequences): the time zone is market data, so the launch
 * market's zone name appears only in the seed migration `0017` and in tests. The walk covers every
 * source tree of the repository (not `docs/`, which records the decision); test files and
 * `test-support` modules are tests.
 */
describe('AC-02: no source holds the launch time zone as a constant', () => {
  const root = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
  const ZONE = ['America', 'Chicago'].join('/');
  const TREES = [
    'apps',
    'contracts',
    'deploy',
    'domains',
    'engineering',
    'packages',
    'platform',
    'scripts',
    'tests',
  ];
  const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'out']);
  const TEXT = /\.(?:[cm]?[jt]sx?|json|ya?ml|sql|toml|md|css|html)$/;
  const TEST = /(?:\.test\.[cm]?[jt]sx?$|\.test-support\.[cm]?[jt]sx?$|\/test-support\/)/;
  const SEED = 'platform/database/migrations/0017_home-geography.sql';

  function* walk(dir: string): Generator<string> {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(full);
      else if (entry.isFile() && TEXT.test(entry.name)) yield full;
    }
  }

  test('only the seed migration and tests name it', () => {
    const found: string[] = [];
    for (const tree of TREES) {
      for (const file of walk(join(root, tree))) {
        const rel = relative(root, file).split('\\').join('/');
        if (rel === SEED || TEST.test(rel)) continue;
        if (readFileSync(file, 'utf8').includes(ZONE)) found.push(rel);
      }
    }
    expect(found).toEqual([]);
    expect(readFileSync(join(root, SEED), 'utf8')).toContain(ZONE);
  });
});
