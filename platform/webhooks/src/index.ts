/*
 * The inbound webhook foundation (FIX-API-005): the verification port a provider adapter implements,
 * the verified event, the two refusal codes, the namespaces and the comparison helpers. The API's
 * pipeline verifies a delivery with it and deduplicates through `receiveOnce` of
 * `@fixora/platform-idempotency`; tests use `@fixora/platform-webhooks/testing`.
 */
export {
  WEBHOOK_DELIVERY_IN_PROGRESS,
  WEBHOOK_ERRORS,
  WEBHOOK_PAYLOAD_INVALID,
  WEBHOOK_SIGNATURE_INVALID,
} from './errors.js';
export { bodyFingerprint, hmacSha256, signaturesEqual } from './crypto.js';
export {
  MAX_WEBHOOK_PROVIDER_LENGTH,
  WEBHOOK_EVENT_ID_PATTERN,
  WEBHOOK_EVENT_TYPE_PATTERN,
  WEBHOOK_NAMESPACES,
  WEBHOOK_PROVIDER_PATTERN,
  isWebhookNamespace,
  isWebhookProvider,
  isVerifiedWebhook,
  isWebhookVerifier,
  readVerifiedWebhook,
  verifyDelivery,
  webhookPath,
  webhookSource,
} from './verifier.js';
export type {
  VerifiedWebhook,
  WebhookDelivery,
  WebhookNamespace,
  WebhookVerifier,
} from './verifier.js';
