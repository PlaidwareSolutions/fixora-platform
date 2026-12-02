/*
 * @fixora/platform-notifications (FIX-ENG-006): the vendor-neutral `EmailProvider` port of the
 * Initial Deployment Specification section 43 and the normalised email delivery fact a delivery
 * webhook yields. The Resend adapter of ADR-0020 is on `@fixora/platform-notifications/resend`; the
 * test double that never delivers is on `@fixora/platform-notifications/testing` (test files only).
 */
export {
  EMAIL_DELIVERY_KINDS,
  EMAIL_STREAMS,
  isEmailProvider,
  isEmailStreamValid,
  isEmailToken,
  isListUnsubscribeUrl,
  readEmailDeliveryFact,
  readEmailSendReceipt,
} from './email.js';
export type {
  EmailDeliveryFact,
  EmailDeliveryKind,
  EmailDeliveryPayload,
  EmailMessage,
  EmailProvider,
  EmailSendReceipt,
  EmailStream,
} from './email.js';
export {
  type EngagementUnsubscribeConfig,
  type UnsubscribeLinkSettings,
  engagementUnsubscribeSection,
  unsubscribeLinkSettingsFrom,
} from './unsubscribe-config.js';
