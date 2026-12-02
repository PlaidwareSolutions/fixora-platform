/**
 * Why the email channel recorded an attempt's outcome itself (FIX-ENG-006 plan D-6, D-9): closed
 * engineering codes for the audit row's `channel_reason`, never a founder value.
 *
 * Not handed off (nothing was sent): `EMAIL_CHANNEL_OFF` (no composition switched email on),
 * `NO_DELIVERY_ADDRESS` (no verified address), `ADDRESS_UNAVAILABLE` (the address read failed),
 * `SEND_LIMIT_UNCONFIGURED` (no owner limit, so nothing is sent), `DAILY_SEND_LIMIT_REACHED`,
 * `MONTHLY_SEND_LIMIT_REACHED` (the spend guard: a person is told), `MESSAGE_MALFORMED` (an empty
 * subject or body, or one the adapter refuses as malformed: review m-1). The provider's answer:
 * `PROVIDER_REJECTED`, `PROVIDER_UNAVAILABLE`. A delivery fact: `PROVIDER_BOUNCED`,
 * `PROVIDER_FAILED`. FIX-ENG-007 D-1: `UNSUBSCRIBE_LINK_UNCONFIGURED` (a promotional email is never
 * handed off without its unsubscribe link: no keyring, lifetime, address or footer wording) and
 * `PROMOTIONAL_EMAIL_STREAM_UNCONFIGURED` (D-12: no marketing sender, OD-W9-23).
 */
export const EMAIL_CHANNEL_REASONS = Object.freeze([
  'EMAIL_CHANNEL_OFF',
  'NO_DELIVERY_ADDRESS',
  'ADDRESS_UNAVAILABLE',
  'SEND_LIMIT_UNCONFIGURED',
  'DAILY_SEND_LIMIT_REACHED',
  'MONTHLY_SEND_LIMIT_REACHED',
  'MESSAGE_MALFORMED',
  'PROVIDER_REJECTED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_BOUNCED',
  'PROVIDER_FAILED',
  'UNSUBSCRIBE_LINK_UNCONFIGURED',
  'PROMOTIONAL_EMAIL_STREAM_UNCONFIGURED',
] as const);
export type EmailChannelReason = (typeof EMAIL_CHANNEL_REASONS)[number];

/** The spend-guard reasons: a person must be told (ADR-0020 Spend). */
export const SPEND_GUARD_REASONS: readonly EmailChannelReason[] = Object.freeze([
  'SEND_LIMIT_UNCONFIGURED',
  'DAILY_SEND_LIMIT_REACHED',
  'MONTHLY_SEND_LIMIT_REACHED',
]);

export const isEmailChannelReason = (value: unknown): value is EmailChannelReason =>
  typeof value === 'string' && (EMAIL_CHANNEL_REASONS as readonly string[]).includes(value);
