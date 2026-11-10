import { describe, expect, test } from 'vitest';

import { FULFILLMENT_ERRORS } from './fulfillment-errors.js';
import { FULFILLMENT_RULE_ERRORS } from './fulfillment-rule-errors.js';

describe('the stable rule errors (FIX-FUL-003 D-12)', () => {
  test('every code is FULFILLMENT_-prefixed, unique across both lists, owned and holds no value', () => {
    const codes = [...FULFILLMENT_ERRORS, ...FULFILLMENT_RULE_ERRORS].map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const error of FULFILLMENT_RULE_ERRORS) {
      expect(error.code).toMatch(/^FULFILLMENT_/);
      expect(error.owner).toBe('FIX-FUL-003');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
