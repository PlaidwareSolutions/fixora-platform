import type { AppEnvironment } from '@fixora/platform-config';
import {
  type RegisteredPaymentProviders,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type PaymentsConfig,
  composeStripePaymentPorts,
  paymentWorkerSettingsFrom,
  paymentsSection,
} from '@fixora/platform-payments-stripe';

export { paymentsSection };

/**
 * The payment provider of `fixora-worker` (FIX-COM-006 Part 2, plan P2-D9; ADR-0021): the registered
 * Stripe ports the Commerce sweep and reconciliation read and call, only with
 * `PAYMENT_PROVIDER=stripe`. The worker needs the server key only (it receives no webhook and opens
 * no payment entry); with `unselected`, the default on every manifest, nothing is composed. A
 * missing, malformed or live key throws before anything opens, naming the key, never its value; so does
 * `stripe` in Production, with a test key too.
 */
export function composeWorkerPayments(
  config: PaymentsConfig,
  appEnv: AppEnvironment,
): RegisteredPaymentProviders | undefined {
  const settings = paymentWorkerSettingsFrom(config, appEnv);
  if (settings.provider === 'unselected') return undefined;
  return registerPaymentProviders(composeStripePaymentPorts(settings.secretKey, appEnv));
}
