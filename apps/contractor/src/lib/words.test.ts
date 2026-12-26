import { describe, expect, it } from 'vitest';

import { codeWords } from './words';

describe('codeWords: no raw code on a screen', () => {
  it.each([
    ['GENERAL_LIABILITY', 'General liability insurance'],
    ['WORKERS_COMP', "Workers' compensation insurance"],
    ['PLUMBING_LICENCE', 'Plumbing licence'],
    ['HVAC_LICENSE', 'HVAC licence'],
    ['HVAC', 'HVAC'],
    ['DOCUMENT_UNREADABLE', 'Document unreadable'],
    ['A_CODE_NOBODY_KNOWS_2', 'A code nobody knows 2'],
    ['supply.technician-base', 'Supply technician base'],
  ])('%s reads "%s"', (code, words) => {
    expect(codeWords(code)).toBe(words);
  });

  it('never takes a word from the prototype and never fails on an empty code', () => {
    expect(codeWords('constructor')).toBe('Constructor');
    expect(codeWords('')).toBe('');
  });
});
