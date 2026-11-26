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
});
