import { FIXORA_INITIATED_SUBJECT_OPERATION, MUTATING_OPERATIONS } from '@fixora/platform-payments';
import { describe, expect, test } from 'vitest';

import {
  STRIPE_REPORTED_OPERATIONS,
  STRIPE_REPORT_OF_OPERATION,
  STRIPE_REPORT_RETRY_MS,
} from './reported-operations.js';
import { STRIPE_MAPPED_EVENT_TYPES } from './verifier.js';

/** G-PROD-006-5: only a call whose report the endpoint subscribes to may be waited for. */
describe('the calls Stripe always reports', () => {
  test('hold, new hold, freed hold, charge, refund and payout: each report is one the endpoint subscribes to', () => {
    expect(STRIPE_REPORT_OF_OPERATION).toEqual({
      authorize: 'payment_intent.amount_capturable_updated',
      replaceAuthorization: 'payment_intent.amount_capturable_updated',
      releaseAuthorization: 'payment_intent.canceled',
      capture: 'payment_intent.succeeded',
      refund: 'refund.created',
      createPayout: 'payout.created',
    });
    for (const type of Object.values(STRIPE_REPORT_OF_OPERATION)) {
      expect(STRIPE_MAPPED_EVENT_TYPES).toContain(type);
    }
    expect(STRIPE_REPORT_RETRY_MS).toBe(259_200_000);
  });

  test('every other call is left out on purpose, so a new one has to be decided here', () => {
    expect(MUTATING_OPERATIONS.filter((one) => !STRIPE_REPORTED_OPERATIONS.includes(one))).toEqual([
      'createCustomerReference',
      'createPaymentEntry',
      'adjustAuthorization',
      'onboardPayee',
    ]);
    // each one is also an operation a report is joined to by the payments package
    for (const operation of STRIPE_REPORTED_OPERATIONS) {
      expect(Object.values(FIXORA_INITIATED_SUBJECT_OPERATION)).toContain(operation);
    }
  });
});
