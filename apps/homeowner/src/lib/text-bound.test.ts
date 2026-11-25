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
});
