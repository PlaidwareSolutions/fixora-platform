import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { codePoints, serverHeldText } from './text-bound';

const EMOJI = '\u{1F527}'; // two UTF-16 code units, one code point

describe('FIX-HO-011 D-9: server text read by the server count (code points)', () => {
  it('counts code points, not UTF-16 units', () => {
    expect(EMOJI.length).toBe(2);
    expect(codePoints(EMOJI)).toBe(1);
    expect(codePoints(EMOJI.repeat(4000))).toBe(4000);
  });

  it('a server-held text is accepted whenever the server rule could accept it', () => {
    // 4000 code points (8000 UTF-16 units): at the server bound, accepted
    expect(serverHeldText(EMOJI.repeat(4000), 4000)).toBe(EMOJI.repeat(4000));
    // one more code point is beyond what the server stores
    expect(serverHeldText(EMOJI.repeat(4001), 4000)).toBeUndefined();
    // format characters alone are non-whitespace to the server: accepted, shown empty, never refused
    expect(serverHeldText('​​', 4000)).toBe('');
    expect(serverHeldText('Clear‮ the line​', 4000)).toBe('Clear the line');
    // line breaks and tabs are kept
    expect(serverHeldText('one\n\ttwo', 4000)).toBe('one\n\ttwo');
    // what the server could not hold
    expect(serverHeldText('   ', 4000)).toBeUndefined();
    expect(serverHeldText('', 4000)).toBeUndefined();
    expect(serverHeldText(42, 4000)).toBeUndefined();
    expect(serverHeldText(null, 4000)).toBeUndefined();
  });
  it('FIX-HO-011 review m1: keeps the two joiners; strips controls, bidirectional marks and other invisible marks', () => {
    // a ZWJ emoji sequence (technician) and a ZWNJ in Persian keep their joiners
    expect(serverHeldText('\u{1F469}\u200D\u{1F527} fixed', 4000)).toBe(
      '\u{1F469}\u200D\u{1F527} fixed',
    );
    expect(serverHeldText('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', 4000)).toBe(
      '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
    );
    // bidirectional overrides and isolates, the byte-order mark, a soft hyphen and controls go
    expect(serverHeldText('a\u202Eb\u2066c\u2069d\uFEFFe\u00ADf\u0007g', 4000)).toBe('abcdefg');
    // joiners alone are accepted (the server's rule finds a non-whitespace character) and shown empty
    expect(serverHeldText('\u200D\u200C', 4000)).toBe('');
    expect(serverHeldText(' \u200D \u200B ', 4000)).toBe('');
  });
});

/**
 * FIX-HO-011 review m5 (hand-off H-3 stands): the READ half of this file and of the technician app's
 * `lib/text-bound.ts` are one rule kept in two places, so their code (comments removed) must be equal.
 */
describe('FIX-HO-011 review m5: the two copies of the read rule are equal', () => {
  const readHalf = (path: string): string => {
    const source = readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    const start = source.indexOf('export const codePoints');
    const end = source.indexOf('\n}\n', source.indexOf('export function serverHeldText'));
    if (start < 0 || end < 0) throw new Error(`no read half in ${path}`);
    return source.slice(start, end).replace(/\s+/g, ' ');
  };
  it('codePoints, the stripped characters, the visible rule and serverHeldText are the same code', () => {
    const here = readHalf(resolve(import.meta.dirname, 'text-bound.ts'));
    const there = readHalf(
      resolve(import.meta.dirname, '../../../technician/src/lib/text-bound.ts'),
    );
    expect(here.length).toBeGreaterThan(200);
    expect(here).toBe(there);
  });
});
