import { definePolicy } from '@fixora/platform-policy';

/**
 * The platform fee policy of FIX-COM-002 Part 1 (plan D-11; OD-W6-05, founder round 18: a percentage
 * of the job, rounded down, taken from the contractor's share; Commerce section 14; ADR-0010 PE-17,
 * PE-22, PE-25). Structure only: the rate is a parameter of a version that is entered, approved by a
 * second person and activated per environment; **no version exists**, so capture refuses
 * (`COMMERCE_POLICY_NOT_CONFIGURED`). The only numbers here are the basis-point bounds of ADR-0018
 * M-10 (input hygiene); the percentage is the founder's (FD-12). The context carries a payment id.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['payment_id'],
  properties: { payment_id: { type: 'string', format: 'uuid' } },
};

export const platformFeePolicy = definePolicy({
  name: 'commerce.platform-fee',
  owner: 'commerce',
  description:
    "Fixora's platform fee on a captured job, in basis points of the approved price, rounded down and taken from the contractor's share (OD-W6-05).",
  parameters: { feeRateBasisPoints: 'integer' },
  reasons: ['RATE_SET', 'VALUES_INVALID'],
  evaluate: (_context, values) =>
    Number.isSafeInteger(values.feeRateBasisPoints) &&
    values.feeRateBasisPoints >= 0 &&
    values.feeRateBasisPoints <= 10_000
      ? { outcome: 'allow', reasons: ['RATE_SET'] }
      : { outcome: 'deny', reasons: ['VALUES_INVALID'] },
});

/** The policy name `CapturePayment` evaluates. */
export const PLATFORM_FEE_POLICY_NAME = 'commerce.platform-fee';
