import { describe, expect, test } from 'vitest';

import { buildZip, crc32, readZip } from './zip-archive.js';

const text = (value: string) => new TextEncoder().encode(value);

describe('zip archive (FIX-ID-006 Part C)', () => {
  test('the CRC-32 is the standard one', () => {
    expect(crc32(text('123456789'))).toBe(0xcbf43926);
  });

  test('entries round-trip byte for byte, in order, deterministically', () => {
    const entries = [
      { name: 'index.json', bytes: text('{"files":2}') },
      { name: 'identity.json', bytes: text('{"user":"é"}') },
    ];
    const a = buildZip(entries);
    expect(readZip(a).map((e) => [e.name, new TextDecoder().decode(e.bytes)])).toEqual([
      ['index.json', '{"files":2}'],
      ['identity.json', '{"user":"é"}'],
    ]);
    expect([...buildZip(entries)]).toEqual([...a]);
    // the structure signatures a zip reader looks for
    expect(a[0]).toBe(0x50);
    expect(a[1]).toBe(0x4b);
  });

  test('unsafe, repeated or no entries are refused', () => {
    for (const name of ['/x', '../x', 'a/../b', 'a\\b', '', 'a//b']) {
      expect(() => buildZip([{ name, bytes: text('x') }])).toThrow(TypeError);
    }
    expect(() =>
      buildZip([
        { name: 'a', bytes: text('x') },
        { name: 'a', bytes: text('y') },
      ]),
    ).toThrow(TypeError);
    expect(() => buildZip([])).toThrow(RangeError);
  });

  test('a corrupted byte is caught by the CRC when read back', () => {
    const archive = buildZip([{ name: 'a.json', bytes: text('hello') }]);
    const dataAt = 30 + 'a.json'.length;
    archive[dataAt] = (archive[dataAt] ?? 0) ^ 0xff;
    expect(() => readZip(archive)).toThrow(TypeError);
  });

  test("known bytes: the archive of a fixed input is exactly this byte sequence, which `unzip -t` and Python's zipfile accepted when it was recorded (so validation never rests on the self-written reader alone)", () => {
    const archive = buildZip([
      { name: 'index.json', bytes: text('{"a":1}') },
      { name: 'd/x.json', bytes: text('[]') },
    ]);
    expect(Buffer.from(archive).toString('base64')).toBe(
      'UEsDBBQAAAgAAAAAIQCvrBtWBwAAAAcAAAAKAAAAaW5kZXguanNvbnsiYSI6MX1QSwMEFAAACAAAAAAhACm7TA0CAAAAAgAAAAgAAABkL3guanNvbltdUEsBAhQAFAAACAAAAAAhAK+sG1YHAAAABwAAAAoAAAAAAAAAAAAAAAAAAAAAAGluZGV4Lmpzb25QSwECFAAUAAAIAAAAACEAKbtMDQIAAAACAAAACAAAAAAAAAAAAAAAAAAvAAAAZC94Lmpzb25QSwUGAAAAAAIAAgBuAAAAVwAAAAAA',
    );
  });
});
