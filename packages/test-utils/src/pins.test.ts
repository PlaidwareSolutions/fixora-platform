import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'vitest';

import { pinMessage, pinnedNames, readPins, sortedNames } from './pins.js';

describe('name pins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fixora-pins-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'names.txt');
  const COMMAND = 'FIXORA_UPDATE_PINS=1 vitest run x.test.ts';

  test('a sorted, unique file is read one name per line', () => {
    writeFileSync(file, 'alpha\nbeta\ngamma\n');
    expect(readPins(file)).toEqual(['alpha', 'beta', 'gamma']);
    expect(sortedNames(['gamma', 'alpha', 'beta'])).toEqual(readPins(file));
  });

  test('the order is by UTF-16 code unit: upper case before lower case', () => {
    expect(sortedNames(['b', 'a', 'Z', 'B'])).toEqual(['B', 'Z', 'a', 'b']);
    writeFileSync(file, 'B\nZ\na\n');
    expect(readPins(file)).toEqual(['B', 'Z', 'a']);
    writeFileSync(file, 'a\nB\n');
    expect(() => readPins(file)).toThrow(/sorted \(by UTF-16 code unit\) and unique/);
  });

  test('an unsorted, duplicated or padded file is refused', () => {
    writeFileSync(file, 'beta\nalpha\n');
    expect(() => readPins(file)).toThrow(/sorted \(by UTF-16 code unit\) and unique/);
    writeFileSync(file, 'alpha\nalpha\n');
    expect(() => readPins(file)).toThrow(/sorted \(by UTF-16 code unit\) and unique/);
    writeFileSync(file, 'alpha\n beta\n');
    expect(() => readPins(file)).toThrow(/one name without spaces/);
    // a double trailing newline is a blank name on the last line
    writeFileSync(file, 'alpha\nbeta\n\n');
    expect(() => readPins(file)).toThrow(/:3: a pin line is one name without spaces/);
  });

  test('a CRLF checkout has its own refusal', () => {
    writeFileSync(file, 'alpha\r\nbeta\r\n');
    expect(() => readPins(file)).toThrow(/CRLF \(or CR\) line endings; pin files are LF only/);
  });

  test('the mismatch message names the added and removed names and the update command', () => {
    writeFileSync(file, 'alpha\nbeta\n');
    const live = ['beta', 'alpha', 'zeta'];
    expect(sortedNames(live)).not.toEqual(pinnedNames(file, live, {}));
    const message = pinMessage(file, ['beta', 'zeta'], COMMAND);
    expect(message).toContain('live, not pinned: zeta');
    expect(message).toContain('pinned, not live: alpha');
    expect(message).toContain(COMMAND);
    expect(message).toContain('refused in CI');
    writeFileSync(file, 'b\na\n');
    expect(pinMessage(file, [], COMMAND)).toMatch(/sorted[\s\S]*FIXORA_UPDATE_PINS=1 vitest/);
  });

  test('update mode rewrites the file from the live set, says so on stderr, and is refused in CI', () => {
    writeFileSync(file, 'alpha\n');
    const lines: string[] = [];
    const warn = (line: string) => {
      lines.push(line);
    };
    expect(pinnedNames(file, ['b', 'a', 'b'], { FIXORA_UPDATE_PINS: '1' }, warn)).toEqual([
      'a',
      'b',
    ]);
    expect(readFileSync(file, 'utf8')).toBe('a\nb\n');
    expect(lines).toEqual([
      `pin file rewritten (FIXORA_UPDATE_PINS=1): ${file}: 2 added, 1 removed`,
    ]);
    expect(() => pinnedNames(file, ['c'], { FIXORA_UPDATE_PINS: '1', CI: 'true' }, warn)).toThrow(
      /refused in CI/,
    );
    expect(readFileSync(file, 'utf8')).toBe('a\nb\n');
    // compare mode never writes and never warns
    pinnedNames(file, ['c'], {}, warn);
    expect(lines).toHaveLength(1);
  });
});
