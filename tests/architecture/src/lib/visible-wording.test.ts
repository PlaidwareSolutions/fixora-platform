import { describe, expect, it } from 'vitest';

import { forbiddenWords, scanVisibleWording } from './visible-wording.js';

const words = (source: string, file = 'a.tsx', options = {}): string[] =>
  scanVisibleWording(file, source, options).map((finding) => finding.words);

describe('forbiddenWords', () => {
  it.each([
    'Placeholder text, not for release.',
    'PLACEHOLDER (not for release): the purpose',
    'Test version: not for real data',
    'Interim wording for this page',
    'INTERIM — pending counsel review',
    'The list is not set (OD-W2-03).',
    'Wording decided under FD-14.',
    'This follows the governed list.',
    'Not released yet.',
    '(Placeholder) before the sentence',
    'A sentence (Placeholder) and another.',
    'Said twice (Placeholder) (Placeholder)',
  ])('refuses %s', (text) => {
    expect(forbiddenWords(text)).toBeDefined();
  });

  it.each([
    'Your case has arrived. (Placeholder)',
    '(Placeholder)',
    'The final text is being prepared. (Placeholder)\n      ',
    'Review the latest version and try again.',
    'This counsellor',
  ])('accepts %s', (text) => {
    expect(forbiddenWords(text)).toBeUndefined();
  });
});

describe('scanVisibleWording', () => {
  it('reads text, strings, templates and spoken attributes', () => {
    expect(words('const a = <p>Placeholder text</p>;')).toHaveLength(1);
    expect(words("const a = { body: 'This is interim wording.' };")).toHaveLength(1);
    expect(words('const a = `for ${b} not for release`;')).toHaveLength(1);
    expect(words('const a = <aside aria-label="Placeholder" />;')).toHaveLength(1);
  });

  it('leaves comments, imports, types, identifiers, keys and thrown errors alone', () => {
    expect(
      words(`
        // Placeholder text, not for release
        import x from 'not for release';
        type T = 'not for release';
        const PLACEHOLDER_NOT_FOR_RELEASE = 'NOT_FOR_RELEASE';
        const a = <p data-testid="not-for-release" />;
        function f() { throw new Error('the placeholder is not for release'); }
      `),
    ).toEqual([]);
  });

  it('reads only error messages in server code', () => {
    const source = `
      const e = { message: 'Refused until counsel answers.', description: 'OD-W2-03 is open' };
    `;
    expect(words(source, 'a.ts', { onlyMessages: true })).toEqual(['counsel']);
  });

  it('names the line', () => {
    expect(scanVisibleWording('a.tsx', '\nconst a = <p>interim</p>;')[0]?.line).toBe(2);
  });
});
