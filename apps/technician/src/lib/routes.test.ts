import { describe, expect, it } from 'vitest';

import { briefPath } from './routes';

const ID = '99999999-9999-4999-8999-999999999999';

describe('briefPath (FIX-TECH-006): never throws, only ever a UUID path segment', () => {
  it('a valid UUID gives the route', () => {
    expect(briefPath(ID)).toBe(`/jobs/${ID}/brief`);
    expect(briefPath(ID.toUpperCase())).toBe(`/jobs/${ID.toUpperCase()}/brief`);
  });
  it.each([
    ['a lone high surrogate', 'a\uD800'],
    ['a lone low surrogate', 'a\uDC00'],
    ['a dot-dot segment', '..'],
    ['empty', ''],
    ['a UUID with a suffix', `${ID}/x`],
    ['a UUID with a newline', `${ID}\n`],
    ['markup', '<b>'],
  ])('%s: no link, no throw', (_n, value) => {
    expect(() => briefPath(value)).not.toThrow();
    expect(briefPath(value)).toBeUndefined();
  });
});
