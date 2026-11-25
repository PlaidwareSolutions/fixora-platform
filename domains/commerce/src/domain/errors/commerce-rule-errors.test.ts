import { describe, expect, test } from 'vitest';

import { COMMERCE_ERRORS } from './commerce-errors.js';
import { COMMERCE_RULE_ERRORS } from './commerce-rule-errors.js';

describe('the stable rule errors (FIX-COM-003 D-15)', () => {
  test('every code is COMMERCE_-prefixed, unique across both lists, owned and holds no value', () => {
    const codes = [...COMMERCE_ERRORS, ...COMMERCE_RULE_ERRORS].map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(COMMERCE_RULE_ERRORS.map((error) => error.code).sort()).toEqual([
      'COMMERCE_ACTOR_NOT_PERMITTED',
      'COMMERCE_AMOUNT_NOT_ALLOWED',
      'COMMERCE_INVALID_STATE_TRANSITION',
      'COMMERCE_LIVE_PAYMENT_EXISTS',
      'COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE',
      'COMMERCE_PAYOUT_NOT_ELIGIBLE',
      'COMMERCE_PRECONDITION_NOT_MET',
      'COMMERCE_PROVIDER_FACT_REQUIRED',
      'COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED',
    ]);
    for (const error of COMMERCE_RULE_ERRORS) {
      expect(error.code).toMatch(/^COMMERCE_/);
      expect(error.owner).toBe('FIX-COM-003');
      expect(error.message).not.toMatch(/\{|\$/);
      expect(error.retryable).toBe(false);
    }
  });
});
