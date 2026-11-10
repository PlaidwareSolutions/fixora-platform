import { describe, expect, test } from 'vitest';

import { FULFILLMENT_ERRORS } from './fulfillment-errors.js';

describe('the stable errors (FIX-FUL-001 D-21)', () => {
  test('every code is FULFILLMENT_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = FULFILLMENT_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const error of FULFILLMENT_ERRORS) {
      expect(error.code).toMatch(/^FULFILLMENT_/);
      expect(error.owner).toBe('FIX-FUL-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
