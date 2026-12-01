import { describe, expect, it } from 'vitest';

import { coverageChange, parseZips, zipText } from './coverage';

describe('the ZIP list of a coverage change (FIX-MGMT-002 D-7)', () => {
  it('splits on spaces, commas, semicolons and lines; keeps each ZIP once, sorted', () => {
    expect(parseZips('78702, 78701\n78701;78703  ')).toEqual({
      codes: ['78701', '78702', '78703'],
      invalid: [],
    });
  });

  it('names every entry that is not five digits, as typed, and never sends it', () => {
    expect(parseZips('7870 78701 787011 ABCDE 78701-1234')).toEqual({
      codes: ['78701'],
      invalid: ['7870', '787011', 'ABCDE', '78701-1234'],
    });
  });

  it('an empty text is an empty list (the contract: an empty list clears the coverage)', () => {
    expect(parseZips('  \n ')).toEqual({ codes: [], invalid: [] });
  });

  it('shows what a new list adds and removes', () => {
    expect(coverageChange(['78701', '78702'], ['78702', '78703'])).toEqual({
      added: ['78703'],
      removed: ['78701'],
    });
    expect(coverageChange(['78701'], ['78701'])).toEqual({ added: [], removed: [] });
  });

  it('starts the form from the current list, one per line', () => {
    expect(zipText(['78702', '78701'])).toBe('78701\n78702');
    expect(parseZips(zipText(['78702', '78701'])).codes).toEqual(['78701', '78702']);
  });
});
