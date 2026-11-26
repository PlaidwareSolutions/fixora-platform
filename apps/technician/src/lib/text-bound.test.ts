import { describe, expect, it } from 'vitest';

import { codePoints, serverHeldText, textProblem } from './text-bound';

const EMOJI = '\u{1F527}'; // two UTF-16 code units, one code point

describe('FIX-TECH-008 review m2: text bounds by the server count (code points)', () => {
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
    // what the server could not hold
    expect(serverHeldText('   ', 4000)).toBeUndefined();
    expect(serverHeldText('', 4000)).toBeUndefined();
    expect(serverHeldText(42, 4000)).toBeUndefined();
  });

  it('a form text is refused before a send exactly as the server counts it', () => {
    expect(textProblem('  \n ', 4000)).toBe('empty');
    expect(textProblem(EMOJI.repeat(4000), 4000)).toBeUndefined();
    expect(textProblem(EMOJI.repeat(4001), 4000)).toBe('too_long');
    expect(textProblem('x'.repeat(4001), 4000)).toBe('too_long');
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
