import { definePolicy } from '@fixora/platform-policy';

/**
 * The Commerce policies of FIX-COM-002 Part 1 (plan D-11, D-12; Commerce section 14; ADR-0010 PE-17,
 * PE-22, PE-25). Structure only: every value is a parameter of a version that is entered, approved
 * by a second person and activated per environment; **no version exists**, so the commands that need
 * them refuse (`COMMERCE_POLICY_NOT_CONFIGURED`). Nothing here holds a fee percentage, a refund
 * window, an amount or a limit (OD-W6-05, OD-W6-06, FD-12). The context carries a payment id only.
 */

const paymentContext = {
  type: 'object',
  additionalProperties: false,
  required: ['payment_id'],
  properties: { payment_id: { type: 'string', format: 'uuid' } },
};

/** OD-W6-05 (founder round 18): a percentage of the job, rounded down, from the contractor's share. */
export const PLATFORM_FEE_POLICY_NAME = 'commerce.platform-fee';

export const platformFeePolicy = definePolicy({
  name: PLATFORM_FEE_POLICY_NAME,
  owner: 'commerce',
  description:
    "Fixora's platform fee on a captured job, in basis points of the approved price, rounded down and taken from the contractor's share (OD-W6-05).",
  parameters: { feeRateBasisPoints: 'integer' },
  reasons: ['RATE_SET', 'VALUES_INVALID'],
  // input hygiene only (ADR-0018 M-10: 0 to 10,000 basis points); the rate itself is the founder's
  evaluate: (_context, values) =>
    Number.isSafeInteger(values.feeRateBasisPoints) &&
    values.feeRateBasisPoints >= 0 &&
    values.feeRateBasisPoints <= 10_000
      ? { outcome: 'allow', reasons: ['RATE_SET'] }
      : { outcome: 'deny', reasons: ['VALUES_INVALID'] },
});

export const platformFeeContextSchema = paymentContext;

/**
 * OD-W6-06 placeholder (refunds only by a staff person, audited, with a reason; nothing automatic):
 * a version says whether staff refunds are allowed at all. Windows, amounts and a second approver
 * are the founder's and arrive as a later version of a revised policy, never as defaults here.
 */
export const REFUND_POLICY_NAME = 'commerce.refund';

export const refundPolicy = definePolicy({
  name: REFUND_POLICY_NAME,
  owner: 'commerce',
  description:
    'Whether a staff person may refund a captured payment (OD-W6-06 placeholder: staff only, audited, with a reason, nothing automatic).',
  parameters: { staffRefundsAllowed: 'boolean' },
  reasons: ['STAFF_REFUNDS_ALLOWED', 'STAFF_REFUNDS_NOT_ALLOWED'],
  evaluate: (_context, values) =>
    values.staffRefundsAllowed
      ? { outcome: 'allow', reasons: ['STAFF_REFUNDS_ALLOWED'] }
      : { outcome: 'deny', reasons: ['STAFF_REFUNDS_NOT_ALLOWED'] },
});

export const refundContextSchema = paymentContext;

/** The policies whose decided values Commerce may read through Trust & Risk (the composition's allowlist). */
export const COMMERCE_DECIDED_VALUE_POLICIES: readonly string[] = Object.freeze([
  PLATFORM_FEE_POLICY_NAME,
]);
