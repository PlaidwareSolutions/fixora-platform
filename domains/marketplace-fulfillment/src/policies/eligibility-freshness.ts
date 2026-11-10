import { definePolicy } from '@fixora/platform-policy';

import { integerField } from './context-reader.js';

/**
 * How old an eligibility answer may be when Fulfillment acts on it (OD-W4-14, decided by the
 * founder on 2026-11-10: 5 minutes; ADR-0010 PE-17, PE-25; FIX-FUL-002 plan section 7). Structure
 * only: the maximum age in seconds is a parameter of a policy version, never a constant here. The
 * age is measured from the `evaluatedAt` the composition-root adapter stamped when it computed the
 * finding. With no active version evaluation fails closed and no offer, acceptance or assignment
 * proceeds.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['findingAgeSeconds'],
  properties: {
    findingAgeSeconds: { type: 'integer', minimum: 0, maximum: 31536000 },
  },
};

export const eligibilityFreshnessPolicy = definePolicy({
  name: 'fulfillment.eligibility-freshness',
  owner: 'marketplace-fulfillment',
  description: 'Whether an eligibility answer is recent enough to act on.',
  parameters: { eligibilityFindingMaxAgeSeconds: 'integer' },
  reasons: ['FINDING_FRESH', 'FINDING_STALE', 'VALUES_INVALID'],
  evaluate: (context, values) => {
    const age = integerField(context, 'findingAgeSeconds');
    if (values.eligibilityFindingMaxAgeSeconds < 1 || age === undefined) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    return age > values.eligibilityFindingMaxAgeSeconds
      ? { outcome: 'deny', reasons: ['FINDING_STALE'] }
      : { outcome: 'allow', reasons: ['FINDING_FRESH'] };
  },
});

/** The policy name the eligibility checks evaluate. */
export const ELIGIBILITY_FRESHNESS_POLICY_NAME = 'fulfillment.eligibility-freshness';
