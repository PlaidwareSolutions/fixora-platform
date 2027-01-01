import { describe, expect, test } from 'vitest';

import { COMMERCE_APPLICATION_ERRORS } from './commerce-application-errors.js';
import { COMMERCE_ERRORS } from './commerce-errors.js';
import { COMMERCE_RULE_ERRORS } from './commerce-rule-errors.js';

describe('the stable application errors (FIX-COM-002 D-19)', () => {
  test('twenty codes, owned, fixed text, unique across the three Commerce lists', () => {
    const codes = [...COMMERCE_ERRORS, ...COMMERCE_RULE_ERRORS, ...COMMERCE_APPLICATION_ERRORS].map(
      (error) => error.code,
    );
    expect(new Set(codes).size).toBe(codes.length);
    expect(COMMERCE_APPLICATION_ERRORS.map((error) => error.code).sort()).toEqual([
      'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
      'COMMERCE_IDEMPOTENCY_MISMATCH',
      'COMMERCE_INTENT_NOT_FOUND',
      'COMMERCE_PARTIES_UNAVAILABLE',
      // FIX-COM-002 Part 11 (plan P11-D6): the onboarding start's four refusals
      'COMMERCE_PAYEE_ALREADY_ONBOARDED',
      'COMMERCE_PAYEE_NOT_FOUND',
      'COMMERCE_PAYEE_NOT_ONBOARDED',
      // G-COM-002-7: no recent ACTIVE answer of the provider about the company
      'COMMERCE_PAYEE_NOT_READY',
      'COMMERCE_PAYEE_ONBOARDING_HELD',
      'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
      // G-COM-002-11 (a): with NOT_ONBOARDED, the refusals of a new setup address
      'COMMERCE_PAYEE_PAYOUTS_NOT_HELD',
      'COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED',
      'COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE',
      // FIX-CON-013 Part 2: what the company is told in place of HELD and PAYOUTS_NOT_HELD
      'COMMERCE_PAYEE_SETUP_BEING_PREPARED',
      'COMMERCE_PAYEE_SETUP_FINISHED',
      // G-COM-002-1 (plan D-10): the card entry's two refusals
      'COMMERCE_PAYMENT_ENTRY_HELD',
      'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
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
    // only the port error and a card entry the provider did not take are worth a retry; a missing
    // provider or policy is not, and neither is an entry held for a person
    expect(COMMERCE_APPLICATION_ERRORS.filter((e) => e.retryable).map((e) => e.code)).toEqual([
      'COMMERCE_PORT_UNAVAILABLE',
      'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
      'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
      'COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE',
    ]);
  });
});
