import { describe, expect, test } from 'vitest';

import { COMMERCE_APPLICATION_ERRORS } from './commerce-application-errors.js';
import { COMMERCE_ERRORS } from './commerce-errors.js';
import { COMMERCE_RULE_ERRORS } from './commerce-rule-errors.js';

describe('the stable application errors (FIX-COM-002 D-19)', () => {
  test('ten codes, owned, fixed text, unique across the three Commerce lists', () => {
    const codes = [...COMMERCE_ERRORS, ...COMMERCE_RULE_ERRORS, ...COMMERCE_APPLICATION_ERRORS].map(
      (error) => error.code,
    );
    expect(new Set(codes).size).toBe(codes.length);
    expect(COMMERCE_APPLICATION_ERRORS.map((error) => error.code).sort()).toEqual([
      'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
      'COMMERCE_IDEMPOTENCY_MISMATCH',
      'COMMERCE_INTENT_NOT_FOUND',
      'COMMERCE_PARTIES_UNAVAILABLE',
      'COMMERCE_PAYMENT_METHOD_NOT_READY',
      'COMMERCE_POLICY_NOT_CONFIGURED',
      'COMMERCE_PORT_UNAVAILABLE',
      'COMMERCE_PROVIDER_NOT_CONFIGURED',
      'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
      'COMMERCE_REQUEST_INVALID',
    ]);
    for (const error of COMMERCE_APPLICATION_ERRORS) {
      expect(error.owner).toBe('FIX-COM-002');
      expect(error.message).not.toMatch(/\{|\$/);
      // a provider failure code never reaches a client (plan D-4)
      expect(error.code).not.toMatch(/^PROVIDER_/);
    }
    // only the port error is worth a retry; a missing provider or policy is not
    expect(COMMERCE_APPLICATION_ERRORS.filter((e) => e.retryable).map((e) => e.code)).toEqual([
      'COMMERCE_PORT_UNAVAILABLE',
    ]);
  });
});
