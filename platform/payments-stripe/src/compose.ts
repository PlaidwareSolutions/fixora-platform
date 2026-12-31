import type { AppEnvironment, SecretValue } from '@fixora/platform-config';
import type { MarketplacePayoutProvider, PaymentGateway } from '@fixora/platform-payments';

import { createStripePaymentProviders } from './adapter.js';
import { PAYMENT_ENVIRONMENTS } from './environments.js';

/**
 * The two ports of a deployable once `PAYMENT_PROVIDER=stripe` (plan P2-D10), unregistered (the
 * composition root registers them). Payee onboarding, payouts and raising a hold are what the row of
 * `PAYMENT_ENVIRONMENTS` says, by code and never by configuration, so switching the provider on cannot
 * switch on more than that: today onboarding in Staging, and nothing else anywhere. An environment that may select no provider gets no
 * port, whatever its settings said.
 */
export function composeStripePaymentPorts(
  secretKey: SecretValue,
  appEnv: AppEnvironment,
): {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
} {
  const { provider, payeeOnboarding, payouts, holdRaises } = PAYMENT_ENVIRONMENTS[appEnv];
  if (provider !== 'allowed') {
    throw new TypeError(`payments: no payment provider may be composed in ${appEnv}`);
  }
  return createStripePaymentProviders({
    secretKey: secretKey.reveal(),
    fetch: (url, init) => fetch(url, init),
    payeeOnboarding,
    payouts,
    holdRaises,
  });
}
