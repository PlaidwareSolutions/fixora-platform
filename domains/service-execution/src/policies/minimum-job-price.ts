import { definePolicy } from '@fixora/platform-policy';

/**
 * The minimum job price (G-SVC-006-1; OD-W6-05, owner decision of 2026-12-24: a quote below the
 * minimum is blocked; ADR-0010 PE-17, PE-22, PE-25). Structure only: the amount in minor units, its
 * currency and whether it is only a placeholder are parameters of a version that is entered,
 * approved by a second person and activated per environment; **no amount is decided and no version
 * exists**, and until one is active no minimum applies. The policy says whether the version in force
 * is usable; the command compares the price with it. The price is never part of
 * the context, because a recorded decision is readable by staff and a price is not
 * (OD-SVC-006-03 option C). A placeholder version is no approved amount: where the composition
 * accepts none (Production) the policy denies it and the command asks the next wider area.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['work_order_id', 'placeholder_accepted'],
  properties: {
    work_order_id: { type: 'string', format: 'uuid' },
    placeholder_accepted: { type: 'boolean' },
  },
};

/** The deny that means "no approved amount", not "a fault": no minimum applies (G-SVC-006-1). */
export const PLACEHOLDER_NOT_FOR_RELEASE = 'PLACEHOLDER_NOT_FOR_RELEASE';

const CURRENCY_CODE = /^[A-Z]{3}$/;

/** True only for the exact fact `placeholder_accepted: true`; anything else refuses. */
const acceptsPlaceholder = (context: unknown): boolean =>
  typeof context === 'object' &&
  context !== null &&
  (context as Record<string, unknown>).placeholder_accepted === true;

export const minimumJobPricePolicy = definePolicy({
  name: 'service.minimum-job-price',
  owner: 'service-execution',
  description:
    'The lowest total a technician may price a job at, in minor units of one currency; a lower price is refused (OD-W6-05). A version marked placeholder is a sample, never an approved amount, and sets no minimum in Production.',
  parameters: { minimumAmountMinor: 'integer', currency: 'string', placeholder: 'boolean' },
  reasons: [
    'MINIMUM_SET',
    'PLACEHOLDER_MINIMUM_SET',
    'PLACEHOLDER_NOT_FOR_RELEASE',
    'VALUES_INVALID',
  ],
  evaluate: (context, values) => {
    if (
      !Number.isSafeInteger(values.minimumAmountMinor) ||
      values.minimumAmountMinor <= 0 ||
      typeof values.currency !== 'string' ||
      !CURRENCY_CODE.test(values.currency) ||
      typeof values.placeholder !== 'boolean'
    ) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    if (!values.placeholder) return { outcome: 'allow', reasons: ['MINIMUM_SET'] };
    return acceptsPlaceholder(context)
      ? { outcome: 'allow', reasons: ['PLACEHOLDER_MINIMUM_SET'] }
      : { outcome: 'deny', reasons: ['PLACEHOLDER_NOT_FOR_RELEASE'] };
  },
});

/** The policy name `ConfirmScope` and `RequestScopeChange` evaluate. */
export const MINIMUM_JOB_PRICE_POLICY_NAME = 'service.minimum-job-price';
