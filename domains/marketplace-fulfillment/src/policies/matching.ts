import { definePolicy } from '@fixora/platform-policy';

import { integerField } from './context-reader.js';

/**
 * The offer rules of a service request (founder round 12, OD-W4-02 A and OD-W4-03 A; ADR-0010
 * PE-17, PE-25; FIX-FUL-002 plan section 6). Structure only: the offer expiry, the number of offers
 * open at once, the number of candidates tried before the request goes to manual dispatch, and the
 * ordering rule are all parameters supplied by a Trust & Risk policy version. With no active
 * version, or one that names `unresolved(...)`, evaluation fails closed (`POLICY_UNRESOLVED`) and
 * the request goes to manual dispatch: no offer is ever created without a decided version.
 *
 * The context carries two counts and nothing else: no identifier, no address, no name (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['closedOfferCount', 'openOfferCount'],
  properties: {
    closedOfferCount: { type: 'integer', minimum: 0, maximum: 1000 },
    openOfferCount: { type: 'integer', minimum: 0, maximum: 1000 },
  },
};

export const matchingPolicy = definePolicy({
  name: 'fulfillment.matching',
  owner: 'marketplace-fulfillment',
  description:
    'Whether one more job offer may be made on a request: the offers still open, the candidates already tried, the offer expiry and the ordering rule.',
  parameters: {
    offerExpiryMinutes: 'integer',
    maxSimultaneousOffers: 'integer',
    maxCandidatesTried: 'integer',
    orderingRule: 'string',
  },
  reasons: [
    'OFFER_ALLOWED',
    'MAX_CANDIDATES_REACHED',
    'OFFER_ALREADY_OPEN',
    'ORDERING_RULE_UNKNOWN',
    'VALUES_INVALID',
  ],
  evaluate: (context, values) => {
    if (
      values.offerExpiryMinutes < 1 ||
      values.maxSimultaneousOffers < 1 ||
      values.maxCandidatesTried < 1
    ) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    if (values.orderingRule !== 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED') {
      return { outcome: 'deny', reasons: ['ORDERING_RULE_UNKNOWN'] };
    }
    const closed = integerField(context, 'closedOfferCount');
    const open = integerField(context, 'openOfferCount');
    if (closed === undefined || open === undefined) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    if (closed >= values.maxCandidatesTried) {
      return { outcome: 'deny', reasons: ['MAX_CANDIDATES_REACHED'] };
    }
    if (open >= values.maxSimultaneousOffers) {
      return { outcome: 'deny', reasons: ['OFFER_ALREADY_OPEN'] };
    }
    return { outcome: 'allow', reasons: ['OFFER_ALLOWED'] };
  },
});

/** The policy name the offer commands evaluate. */
export const MATCHING_POLICY_NAME = 'fulfillment.matching';
