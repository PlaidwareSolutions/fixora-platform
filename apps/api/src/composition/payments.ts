import type { AppEnvironment } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import {
  type RegisteredPaymentProviders,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type PaymentApiSettings,
  type PaymentsConfig,
  STRIPE_PROVIDER_NAME,
  composeStripePaymentPorts,
  createStripeWebhookVerifier,
  paymentApiSettingsFrom,
  paymentsSection,
} from '@fixora/platform-payments-stripe';

import type {
  AcknowledgedPaymentWebhook,
  PaymentWebhookComposition,
  PaymentWebhookRecorder,
} from '../routes/payments-webhook.js';

export { paymentsSection };

/**
 * The payment provider of `fixora-api` (FIX-COM-006 Part 2, plan P2-D9, P2-D10; ADR-0021). With
 * `PAYMENT_PROVIDER=unselected`, the default in every environment and on every Railway manifest,
 * nothing is composed: Commerce keeps refusing every provider command with
 * `COMMERCE_PROVIDER_NOT_CONFIGURED` and there is no `/webhooks/payments/` route (Part 1 D-9). With
 * `stripe`, the three keys are required and a live key is refused (the API refuses to start, naming
 * the key, never its value). Production refuses to start with `stripe`, with a test key too, until a
 * reviewed change names its approval record. Otherwise:
 *
 * - `providers`: the registered Stripe ports Commerce calls (test mode only; payouts and raising a hold
 *   withheld by code until G-COM-002-8 and G-HO-013-H5-2; onboarding on in Staging only, for test
 *   money, and withheld elsewhere until P2-O4);
 * - `webhook(recorder, database, payeeChanged)`: the `/webhooks/payments/stripe` route's composition with
 *   the Stripe verifier, Commerce's recorder and Commerce's question about a changed account;
 * - `publishableKey`: the non-secret key the payment entry is opened with (P2-D9). The API serves it
 *   to the client (lead decision 2026-12-02; homeowner-web holds no Stripe variable); the exact field
 *   on the card-entry answer lands with the switch-on change or FIX-HO-013.
 */
export interface PaymentComposition {
  readonly providers: RegisteredPaymentProviders;
  readonly publishableKey: string;
  readonly webhook: (
    recorder: PaymentWebhookRecorder,
    database: Database,
    payeeChanged: PaymentWebhookComposition['payeeChanged'],
    acknowledged?: (event: AcknowledgedPaymentWebhook) => void,
  ) => PaymentWebhookComposition;
}

export function composePayments(
  config: PaymentsConfig,
  appEnv: AppEnvironment,
): PaymentComposition | undefined {
  const settings: PaymentApiSettings = paymentApiSettingsFrom(config, appEnv);
  if (settings.provider === 'unselected') return undefined;
  const providers = registerPaymentProviders(composeStripePaymentPorts(settings.secretKey, appEnv));
  const verifier = createStripeWebhookVerifier({ secret: settings.webhookSecret });
  return Object.freeze({
    providers,
    publishableKey: settings.publishableKey,
    webhook: (
      recorder: PaymentWebhookRecorder,
      database: Database,
      payeeChanged: PaymentWebhookComposition['payeeChanged'],
      acknowledged?: (event: AcknowledgedPaymentWebhook) => void,
    ) =>
      Object.freeze({
        provider: STRIPE_PROVIDER_NAME,
        verifier,
        recorder,
        database,
        payeeChanged,
        ...(acknowledged === undefined ? {} : { acknowledged }),
      }),
  });
}
