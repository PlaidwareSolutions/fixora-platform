import { definePolicy } from '@fixora/platform-policy';

/**
 * The payout release rule of FIX-COM-002 Part 3 (plan P3-D2; OD-W6-07 option A, founder round 34;
 * Commerce section 14; ADR-0010 PE-17, PE-22, PE-25). Structure only: whether a customer sign-off
 * is required and how many whole seconds after completion a payout waits are parameters of a version
 * that is entered, approved by a second person and activated per environment; **no version exists**,
 * so nothing is eligible and every release is refused. Option A's version is "eligible once the work
 * is complete": no sign-off and no waiting period, entered by the owner, never a default here. A
 * person releases each payout under every version: no version makes a release automatic. The
 * context carries a payout id.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['payout_id'],
  properties: { payout_id: { type: 'string', format: 'uuid' } },
};

export const payoutReleasePolicy = definePolicy({
  name: 'commerce.payout-release',
  owner: 'commerce',
  description:
    'When a payout becomes eligible for a person to release (OD-W6-07): whether a customer sign-off is required and the whole seconds after completion it waits; never automatic.',
  parameters: { requireCustomerSignoff: 'boolean', reviewPeriodSeconds: 'integer' },
  reasons: ['RULE_SET', 'VALUES_INVALID'],
  evaluate: (_context, values) =>
    typeof values.requireCustomerSignoff === 'boolean' &&
    Number.isSafeInteger(values.reviewPeriodSeconds) &&
    values.reviewPeriodSeconds >= 0
      ? { outcome: 'allow', reasons: ['RULE_SET'] }
      : { outcome: 'deny', reasons: ['VALUES_INVALID'] },
});

/** The policy name `EvaluatePayoutEligibility` and `ReleasePayout` evaluate. */
export const PAYOUT_RELEASE_POLICY_NAME = 'commerce.payout-release';
