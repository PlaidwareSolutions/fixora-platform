import { describe, expect, test } from 'vitest';

import { COMMERCE_ERRORS } from './commerce-errors.js';

describe('the stable errors (FIX-COM-001 D-19)', () => {
  test('every code is COMMERCE_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = COMMERCE_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      'COMMERCE_DISPUTE_NOT_FOUND',
      'COMMERCE_PAYMENT_NOT_FOUND',
      'COMMERCE_PAYOUT_NOT_FOUND',
      'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND',
      'COMMERCE_REFUND_NOT_FOUND',
      'COMMERCE_WRITE_CONFLICT',
      'COMMERCE_WRITE_REJECTED',
    ]);
    for (const error of COMMERCE_ERRORS) {
      expect(error.code).toMatch(/^COMMERCE_/);
      expect(error.owner).toBe('FIX-COM-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
