import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'vitest';

import { pinnedNames, readPins, sortedNames } from './pins.js';

describe('name pins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fixora-pins-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'names.txt');

  test('a sorted, unique file is read one name per line', () => {
    writeFileSync(file, 'alpha\nbeta\ngamma\n');
    expect(readPins(file)).toEqual(['alpha', 'beta', 'gamma']);
    expect(sortedNames(['gamma', 'alpha', 'beta'])).toEqual(readPins(file));
  });

  test('an unsorted, duplicated or padded file is refused', () => {
    writeFileSync(file, 'beta\nalpha\n');
    expect(() => readPins(file)).toThrow(/sorted by code point and unique/);
    writeFileSync(file, 'alpha\nalpha\n');
    expect(() => readPins(file)).toThrow(/sorted by code point and unique/);
    writeFileSync(file, 'alpha\n beta\n');
    expect(() => readPins(file)).toThrow(/one name without spaces/);
  });

  test('a live set that differs from the pins is visible as a difference', () => {
    writeFileSync(file, 'alpha\nbeta\n');
    expect(sortedNames(['beta', 'alpha', 'zeta'])).not.toEqual(pinnedNames(file, [], {}));
  });

  test('update mode rewrites the file from the live set, and is refused in CI', () => {
    writeFileSync(file, 'alpha\n');
    expect(pinnedNames(file, ['b', 'a', 'b'], { FIXORA_UPDATE_PINS: '1' })).toEqual(['a', 'b']);
    expect(readFileSync(file, 'utf8')).toBe('a\nb\n');
    expect(() => pinnedNames(file, ['c'], { FIXORA_UPDATE_PINS: '1', CI: 'true' })).toThrow(
      /refused in CI/,
    );
    expect(readFileSync(file, 'utf8')).toBe('a\nb\n');
  });
});
