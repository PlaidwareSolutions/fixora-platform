import { describe, expect, test } from 'vitest';

import { canonicalJson, sameCanonicalJson } from './canonical-json.js';

/* FIX-RISK-002 D10 (AC-05 unit part): the repeat comparison of EvaluatePolicy ignores key order. */

describe('canonicalJson', () => {
  test('sorts object keys at every depth and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,1]},"b":1}',
    );
  });

  test('sorts keys by code unit, so the order matches a byte-order sort of ASCII keys', () => {
    expect(canonicalJson({ b: 1, B: 2, _: 3, a: 4 })).toBe('{"B":2,"_":3,"a":4,"b":1}');
  });

  test('treats two objects with the same facts in another key order as the same', () => {
    expect(
      sameCanonicalJson(
        { geography: { country: 'US', state: 'US-TX' }, trade: 'roofing' },
        { trade: 'roofing', geography: { state: 'US-TX', country: 'US' } },
      ),
    ).toBe(true);
  });

  test('tells apart different values, array orders and types', () => {
    expect(sameCanonicalJson({ count: 3 }, { count: 4 })).toBe(false);
    expect(sameCanonicalJson([1, 2], [2, 1])).toBe(false);
    expect(sameCanonicalJson({ count: 3 }, { count: '3' })).toBe(false);
    expect(sameCanonicalJson({ a: 1 }, { a: 1, b: null })).toBe(false);
  });

  test('refuses what is not plain JSON', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalJson(cyclic)).toThrow(TypeError);
    expect(() => canonicalJson({ value: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalJson({ value: undefined })).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });

  test('accepts a value shared twice without a cycle', () => {
    const shared = { a: 1 };
    expect(canonicalJson({ left: shared, right: shared })).toBe('{"left":{"a":1},"right":{"a":1}}');
  });
});
