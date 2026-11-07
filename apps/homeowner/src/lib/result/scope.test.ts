import { describe, expect, it } from 'vitest';

import { scopeParagraphs } from './scope';

describe('the reviewer scope as paragraphs (FIX-HO-007)', () => {
  it('shows the plain-text values of the top level and nothing else', () => {
    expect(scopeParagraphs({ summary: 'one', note: 'two' })).toEqual(['one', 'two']);
    expect(scopeParagraphs('plain')).toEqual(['plain']);
  });

  it('ignores keys, numbers, nested values, arrays, blanks and anything that is not prose', () => {
    expect(
      scopeParagraphs({ n: 5, nested: { a: 'x' }, list: ['y'], blank: '  ', ok: true }),
    ).toEqual([]);
    expect(scopeParagraphs(null)).toEqual([]);
    expect(scopeParagraphs(undefined)).toEqual([]);
    expect(scopeParagraphs(['a'])).toEqual([]);
    expect(scopeParagraphs('  ')).toEqual([]);
  });

  it('is bounded', () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${String(i)}`, 'x']));
    expect(scopeParagraphs(many)).toHaveLength(20);
  });
});
