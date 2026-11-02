import { describe, expect, test } from 'vitest';

import {
  MARKETING_TOPICS,
  assertMarketingAllowed,
  isMarketingTopic,
  marketingConsentKey,
} from './user-account-invariants.js';

/** FIX-ID-003 AC-05: invariant 4, a preference cannot broaden legal consent (D7). */
describe('FIX-ID-003 marketing guard', () => {
  test('enabling a marketing topic needs the marketing consent GRANTED', () => {
    expect(MARKETING_TOPICS).toEqual(['marketing']);
    for (const effective of ['NOT_GRANTED', 'WITHDRAWN'] as const) {
      expect(
        assertMarketingAllowed({ topic: 'marketing', enabled: true }, effective)?.error.code,
      ).toBe('IDENTITY_MARKETING_CONSENT_REQUIRED');
    }
    expect(
      assertMarketingAllowed({ topic: 'marketing', enabled: true }, 'GRANTED'),
    ).toBeUndefined();
  });

  test('disabling, and any other topic, always passes', () => {
    expect(
      assertMarketingAllowed({ topic: 'marketing', enabled: false }, 'WITHDRAWN'),
    ).toBeUndefined();
    expect(
      assertMarketingAllowed({ topic: 'account', enabled: true }, 'NOT_GRANTED'),
    ).toBeUndefined();
    expect(isMarketingTopic('account')).toBe(false);
  });

  test('the key read is the account marketing key, with no household', () => {
    expect(marketingConsentKey('u')).toEqual({
      userId: 'u',
      consentType: 'marketing',
      scope: 'homeowner_account',
      householdId: null,
    });
  });
});
