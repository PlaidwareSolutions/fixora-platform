import type { ConsentKey, EffectiveConsentStatus } from './consent-ledger.js';
import { IDENTITY_MARKETING_CONSENT_REQUIRED } from '../errors/identity-errors.js';
import type { Refused } from '../state-machines/transition.js';
import { refusal } from '../state-machines/transition.js';

/**
 * Invariant 4 (FIX-ID-003 D7): a communication preference cannot broaden legal consent. A reading
 * FIX-ID-002 must confirm when it declares the channel and topic vocabulary: a preference with
 * topic `marketing` is a marketing channel on any channel, and enabling one needs the account
 * marketing consent (`marketing`, scope `homeowner_account`, no household) `GRANTED`. A `WITHDRAWN`
 * marketing record at any scope disables every marketing preference of the user in the same
 * transaction. `identity.is_marketing_topic` (migration `0012`) holds the same list; FIX-ID-002
 * widens both together.
 */

export const MARKETING_TOPICS: readonly string[] = Object.freeze(['marketing']);

export function isMarketingTopic(topic: string): boolean {
  return MARKETING_TOPICS.includes(topic);
}

/** The account marketing key enabling a marketing channel reads (the `consent_granted` v1 example). */
export function marketingConsentKey(userId: string): ConsentKey {
  return Object.freeze({
    userId,
    consentType: 'marketing',
    scope: 'homeowner_account',
    householdId: null,
  });
}

/** Enabling a marketing topic needs `GRANTED`; disabling, and every other topic, always pass. */
export function assertMarketingAllowed(
  preference: { readonly topic: string; readonly enabled: boolean },
  effectiveMarketing: EffectiveConsentStatus,
): Refused | undefined {
  if (!preference.enabled || !isMarketingTopic(preference.topic)) return undefined;
  return effectiveMarketing === 'GRANTED'
    ? undefined
    : refusal(IDENTITY_MARKETING_CONSENT_REQUIRED);
}
