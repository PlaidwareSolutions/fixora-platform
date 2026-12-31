import type { MutatingOperation } from '@fixora/platform-payments';

import type { STRIPE_MAPPED_EVENT_TYPES } from './verifier.js';

type SubscribedType = (typeof STRIPE_MAPPED_EVENT_TYPES)[number];

/**
 * G-PROD-006-5: the calls that Stripe always reports when it accepts them, each with the report it sends
 * at once. Every type is one the endpoint subscribes to (ADR-0021 SC-5, SC-6), which the compiler checks.
 *
 * Not here: a raised hold (withheld, G-HO-013-H5-2; its report was not seen in the sandbox yet), and the calls that
 * make a customer, a card entry or a company's account, because no subscribed type surely follows them.
 */
export const STRIPE_REPORT_OF_OPERATION = Object.freeze({
  authorize: 'payment_intent.amount_capturable_updated',
  replaceAuthorization: 'payment_intent.amount_capturable_updated',
  releaseAuthorization: 'payment_intent.canceled',
  capture: 'payment_intent.succeeded',
  refund: 'refund.created',
  createPayout: 'payout.created',
} as const satisfies Partial<Record<MutatingOperation, SubscribedType>>);

export const STRIPE_REPORTED_OPERATIONS: readonly MutatingOperation[] = Object.freeze(
  Object.keys(STRIPE_REPORT_OF_OPERATION) as (keyof typeof STRIPE_REPORT_OF_OPERATION)[],
);

/** Stripe sends a refused report again for up to 3 days (`docs/runbooks/payment-webhook-resend.md`). */
export const STRIPE_REPORT_RETRY_MS = 3 * 86_400_000;
