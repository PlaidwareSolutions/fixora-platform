import type { SecretValue } from '@fixora/platform-config';
import type { MarketplacePayoutProvider, PaymentGateway } from '@fixora/platform-payments';

import { type StripePayeeOnboarding, createStripePaymentProviders } from './adapter.js';

/**
 * What every deployable composes once `PAYMENT_PROVIDER=stripe` (plan P2-D10). Two parts stay
 * withheld by code, never by configuration, so switching the provider on cannot switch them on:
 *
 * - **Payee onboarding** (`onboardPayee`): the connected account's configuration decides who bears a
 *   negative balance and who is the merchant of record (ADR-0021 SC-2; P2-O4, counsel and Stripe).
 *   A new account also pays out daily until its schedule is set to manual, which no code does yet.
 *   Until the owner decides it, this is `null` and every onboarding is refused before any send.
 * - **Payouts** (`createPayout`, `getPayoutStatus`): withheld until G-COM-002-8 is closed (Commerce
 *   applies a payout fact after release). Every payout is refused before any send.
 *
 * Changing either is a reviewed code change with its decision record.
 */
export const DEPLOYED_PAYEE_ONBOARDING: StripePayeeOnboarding | null = null;
export const DEPLOYED_PAYOUTS: 'withheld' | 'enabled' = 'withheld';

/** The two ports of a deployable, unregistered (the composition root registers them). */
export function composeStripePaymentPorts(secretKey: SecretValue): {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
} {
  return createStripePaymentProviders({
    secretKey: secretKey.reveal(),
    fetch: (url, init) => fetch(url, init),
    payeeOnboarding: DEPLOYED_PAYEE_ONBOARDING,
    payouts: DEPLOYED_PAYOUTS,
  });
}
