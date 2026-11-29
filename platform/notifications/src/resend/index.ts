/*
 * @fixora/platform-notifications/resend (FIX-ENG-006; ADR-0020): the Resend adapter of the
 * `EmailProvider` port, its delivery-webhook verifier and the `emailProvider` configuration section.
 * The only module of the repository that names the vendor's API (a source scan holds it). Composed by
 * `fixora-worker` (sending) and `fixora-api` (the webhook) only when `EMAIL_PROVIDER` is `resend` and
 * Engagement's switch-on record exists; neither is true on `main`.
 */
export {
  EMAIL_PROVIDERS,
  MAX_DAILY_SEND_LIMIT,
  MAX_MONTHLY_SEND_LIMIT,
  MAX_WEBHOOK_TOLERANCE_SECONDS,
  emailProviderSection,
  emailSenderSelectionFrom,
  emailWebhookSelectionFrom,
} from './config.js';
export type {
  EmailProviderConfig,
  EmailProviderKey,
  EmailSendLimits,
  EmailSenderSelection,
  EmailWebhookSelection,
} from './config.js';
export {
  RESEND_EMAILS_URL,
  RESEND_PROVIDER_NAME,
  RESEND_SIMULATOR_ADDRESSES,
  RESEND_TIMEOUT_MS,
  createResendEmailProvider,
} from './provider.js';
export type { ResendEmailProviderOptions } from './provider.js';
export {
  SVIX_ID_HEADER,
  SVIX_SIGNATURE_HEADER,
  SVIX_TIMESTAMP_HEADER,
  createResendWebhookVerifier,
} from './verifier.js';
export type { ResendWebhookVerifierOptions } from './verifier.js';
