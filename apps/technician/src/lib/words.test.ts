import { describe, expect, it } from 'vitest';

import { codeWords } from './words';

describe('codeWords', () => {
  it('spells a code out and guesses nothing about it', () => {
    expect(codeWords('FIXTURE_TRADE_LICENCE')).toBe('Fixture trade licence');
    expect(codeWords('HVAC_LICENSE')).toBe('HVAC licence');
    expect(codeWords('some-new.code')).toBe('Some new code');
    expect(codeWords('constructor')).toBe('Constructor');
    expect(codeWords('')).toBe('');
  });
});
