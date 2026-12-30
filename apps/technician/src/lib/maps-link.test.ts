import { describe, expect, it } from 'vitest';

import { mapsLinkFor } from './maps-link';

const PREFIX = 'https://www.google.com/maps/search/?api=1&query=';

describe('the maps hand-off link (FIX-TECH-005, OD-W4-06)', () => {
  it('is a plain maps link with the whole address encoded into the one query parameter', () => {
    expect(mapsLinkFor('12 Elm St, Richmond TX 77406')).toBe(
      `${PREFIX}12%20Elm%20St%2C%20Richmond%20TX%2077406`,
    );
  });
  it('is there for the longest address the contract allows', () => {
    expect(mapsLinkFor('x'.repeat(640))).toBe(`${PREFIX}${'x'.repeat(640)}`);
  });
  it('is nothing when there is no usable address', () => {
    for (const none of [undefined, '', '   ', 'x'.repeat(641)]) {
      expect(mapsLinkFor(none), String(none)).toBeUndefined();
    }
  });
  it('an address that cannot be encoded (a lone surrogate) is refused, never thrown on', () => {
    for (const bad of ['1 A St \uD800', '1 A St \uDC00', '\uDBFF 1 A St', '1 \uD800\uD800 A St']) {
      expect(() => mapsLinkFor(bad), bad).not.toThrow();
      expect(mapsLinkFor(bad), bad).toBeUndefined();
    }
    // a well-formed pair (an emoji) is still encoded
    expect(mapsLinkFor('1 A St \uD83C\uDFE0')).toBe(`${PREFIX}1%20A%20St%20%F0%9F%8F%A0`);
  });
  it('a hostile address is encoded and never breaks out of the query parameter', () => {
    const hostile = [
      '1 A St&query=evil&x=1',
      '1 A St#fragment',
      '1 A St?api=2',
      'javascript:alert(1)',
      '"><script>alert(1)</script>',
      "1 A St' onmouseover='x'",
      '//evil.example/path',
      '1 A St\nHost: evil.example',
      '(1) A* St!',
      '../../x',
    ];
    for (const address of hostile) {
      const link = mapsLinkFor(address);
      expect(link, address).toBeDefined();
      const url = new URL(link ?? '');
      expect(url.origin).toBe('https://www.google.com');
      expect(url.pathname).toBe('/maps/search/');
      expect(url.hash).toBe('');
      // exactly two parameters, and the second one decodes back to the exact address
      expect([...url.searchParams.keys()]).toEqual(['api', 'query']);
      expect(url.searchParams.get('query')).toBe(address.trim());
      // after the fixed prefix nothing that is structural survives unencoded
      expect((link ?? '').slice(PREFIX.length)).not.toMatch(/[&#?"'<>()*!\s/:=\\]/);
    }
  });
});
