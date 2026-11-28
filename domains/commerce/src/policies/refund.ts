import { definePolicy } from '@fixora/platform-policy';

/**
 * The refund policy of FIX-COM-002 Part 1 (plan D-12; OD-W6-06 placeholder: refunds only by a staff
 * person, audited, with a reason, nothing automatic; Commerce section 14; ADR-0010 PE-17, PE-22,
 * PE-25). A version says whether staff refunds are allowed at all; **no version exists**, so every
 * refund is refused (`COMMERCE_POLICY_NOT_CONFIGURED`). Windows, amounts and a second approver are
 * the founder's and arrive as a revised policy, never as defaults here. The context carries a
 * payment id.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['payment_id'],
  properties: { payment_id: { type: 'string', format: 'uuid' } },
};

export const refundPolicy = definePolicy({
  name: 'commerce.refund',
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

/** The policy name `RefundPayment` evaluates. */
export const REFUND_POLICY_NAME = 'commerce.refund';
