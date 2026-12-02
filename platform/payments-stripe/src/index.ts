/*
 * The Stripe Connect adapter of the payments ports (FIX-COM-006 Part 2; ADR-0021): the two ports over
 * direct charges, the Stripe-Signature webhook verifier, and the `payments` configuration section.
 * Server-only; the only module that imports the Stripe server SDK (ARCH_VENDOR_SDK_SINGLE_MODULE).
 * Logs nothing; no Stripe type crosses its exports.
 */
export {
  ADJUSTMENT_METADATA_KEY,
  PAYMENT_ENTRY_LIFETIME_MS,
  createStripePaymentProviders,
} from './adapter.js';
export type {
  StripeCaptureInput,
  StripeCreateCustomerReferenceInput,
  StripePayeeOnboarding,
  StripePaymentProviderOptions,
  StripeReadExtensions,
  StripeStatusQuery,
} from './adapter.js';
export {
  DEPLOYED_PAYEE_ONBOARDING,
  DEPLOYED_PAYOUTS,
  composeStripePaymentPorts,
} from './compose.js';
export {
  LIVE_KEY_ENVIRONMENTS,
  PAYMENT_PROVIDERS,
  paymentApiSettingsFrom,
  paymentWorkerSettingsFrom,
  paymentsSection,
} from './config.js';
export type {
  PaymentApiSettings,
  PaymentProviderKey,
  PaymentWorkerSettings,
  PaymentsConfig,
} from './config.js';
export { IDEMPOTENCY_KEY_PREFIX, OPERATION_METADATA_KEY, idempotencyKey } from './references.js';
export {
  CLAIM_TO_SEND_MARGIN_MS,
  MAX_REQUESTS_PER_CALL,
  PROVIDER_CALL_LEASE_MS,
  STRIPE_API_VERSION,
  STRIPE_PROVIDER_NAME,
  STRIPE_REQUEST_TIMEOUT_MS,
} from './transport.js';
export type { StripeFetch } from './transport.js';
export {
  DISPUTE_STAGES,
  STRIPE_MAPPED_EVENT_TYPES,
  STRIPE_SIGNATURE_HEADER,
  STRIPE_SIGNATURE_TOLERANCE_SECONDS,
  createStripeWebhookVerifier,
} from './verifier.js';
export type { DisputeStage, StripeWebhookVerifierOptions } from './verifier.js';
