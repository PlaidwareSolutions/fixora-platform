import { describe, expect, test } from 'vitest';

import { parseLogLines } from './worker-process.js';

describe('FIX-VS-001 worker log line parser', () => {
  test('parses one JSON record per line and skips blank lines', () => {
    expect(parseLogLines('{"message":"a","n":1}\n\n{"message":"b"}\n')).toEqual([
      { message: 'a', n: 1 },
      { message: 'b' },
    ]);
  });

  test('keeps a line that is not a JSON object as { raw }, never dropping it', () => {
    expect(parseLogLines('plain text\n[1,2]\n"str"')).toEqual([
      { raw: 'plain text' },
      { raw: '[1,2]' },
      { raw: '"str"' },
    ]);
  });
});
