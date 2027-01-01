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
export type { StripePayeeOnboarding, StripePaymentProviderOptions } from './adapter.js';
export { composeStripePaymentPorts } from './compose.js';
export { PAYMENT_ENVIRONMENTS } from './environments.js';
export type { PaymentEnvironment } from './environments.js';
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
export { UNPROVEN_PAYMENT_CASES } from './unproven-cases.js';
export type { UnprovenCase } from './unproven-cases.js';
export { IDEMPOTENCY_KEY_PREFIX, OPERATION_METADATA_KEY, idempotencyKey } from './references.js';
export {
  CLAIM_TO_SEND_MARGIN_MS,
  PROVIDER_CALL_LEASE_MS,
  STRIPE_API_VERSION,
  STRIPE_WEBHOOK_API_VERSION,
  STRIPE_PROVIDER_NAME,
  FOLLOW_UP_REQUESTS_PER_CALL,
  STRIPE_FOLLOW_UP_TIMEOUT_MS,
  STRIPE_REQUEST_TIMEOUT_MS,
} from './transport.js';
export type { StripeFetch } from './transport.js';
export {
  STRIPE_MAPPED_EVENT_TYPES,
  STRIPE_SIGNATURE_HEADER,
  STRIPE_SIGNATURE_TOLERANCE_SECONDS,
  createStripeWebhookVerifier,
} from './verifier.js';
export type { StripeWebhookVerifierOptions } from './verifier.js';
export {
  STRIPE_REPORTED_OPERATIONS,
  STRIPE_REPORT_OF_OPERATION,
  STRIPE_REPORT_RETRY_MS,
} from './reported-operations.js';
