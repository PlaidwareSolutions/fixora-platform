import {
  type ProviderCallContext,
  PROVIDER_INVALID_RESPONSE,
  providerFailure,
} from '@fixora/platform-adapters';
import { AppError } from '@fixora/platform-errors';
import { WEBHOOK_PAYLOAD_INVALID, isVerifiedWebhook } from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

/**
 * The `EmailProvider` port (Initial Deployment Specification section 43; FIX-ENG-006 plan D-2) under
 * the FIX-PLAT-008 conventions: one capability-named method, a Fixora-shaped message and a
 * `ProviderCallContext`. Vendor-neutral: no provider, endpoint, header or secret is named here.
 *
 * The address in `to` is used for this one call and is never returned, logged, put on an error or
 * kept by an adapter. The idempotency key is derived by the caller from its own delivery attempt
 * record, so a repeated call for the same attempt is the same request to the provider.
 *
 * An adapter answers a receipt or throws one of the four FIX-PLAT-008 provider failures:
 * `PROVIDER_REJECTED` (a definite refusal: nothing was sent and repeating will not help),
 * `PROVIDER_UNAVAILABLE` (refused before acting, such as a rate limit), `PROVIDER_OUTCOME_UNKNOWN`
 * and `PROVIDER_INVALID_RESPONSE` (the provider may have sent it: never success, never retried
 * blindly). A receipt means the provider accepted the message, not that it was delivered.
 */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  /** Plain text only; no HTML and no tracking. */
  readonly text: string;
  /** 1 to 256 visible ASCII characters, derived from the caller's attempt record. */
  readonly idempotencyKey: string;
}

export interface EmailSendReceipt {
  /** The provider's id of the accepted message: opaque integration metadata (Engagement invariant 5). */
  readonly providerMessageId: string;
}

export interface EmailProvider {
  /** A static label of the provider, never derived from data. */
  readonly name: string;
  send(message: EmailMessage, context: ProviderCallContext): Promise<EmailSendReceipt>;
}

/** An idempotency key or a provider message id: 1 to 256 visible ASCII characters. */
const TOKEN = /^[\x21-\x7e]{1,256}$/;

export function isEmailToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value);
}

export function isEmailProvider(value: unknown): value is EmailProvider {
  return isRecord(value) && typeof value.name === 'string' && typeof value.send === 'function';
}

/**
 * Checks what an adapter answered (the caller's guard): a receipt without a usable message id is
 * `PROVIDER_INVALID_RESPONSE`, an unknown outcome, never a send.
 */
export function readEmailSendReceipt(value: unknown, provider: string): EmailSendReceipt {
  if (!isRecord(value) || !isEmailToken(value.providerMessageId)) {
    throw providerFailure(PROVIDER_INVALID_RESPONSE, { provider, operation: 'email.send' });
  }
  return Object.freeze({ providerMessageId: value.providerMessageId });
}

// the normalised delivery fact of a verified delivery webhook (plan D-8) --------------------------

/**
 * What a provider's delivery webhook says about one message, in Fixora's words: `DELIVERED` (the
 * receiving server accepted it), `BOUNCED` (refused for good), `COMPLAINED` (the recipient marked
 * it as spam), `FAILED` (the provider could not send it) and `OTHER` (anything else, which changes
 * nothing). An adapter's verifier maps its own event types onto these.
 */
export const EMAIL_DELIVERY_KINDS = Object.freeze([
  'DELIVERED',
  'BOUNCED',
  'COMPLAINED',
  'FAILED',
  'OTHER',
] as const);
export type EmailDeliveryKind = (typeof EMAIL_DELIVERY_KINDS)[number];

/**
 * The payload a verifier returns for an email delivery event (Constitution section 14.5): the
 * provider's message id (`null` only for `OTHER`), the kind and the provider's own time of the
 * event (ISO-8601, or `null`). Nothing of the address, the subject or the body.
 */
export interface EmailDeliveryPayload {
  readonly provider_message_id: string | null;
  readonly kind: EmailDeliveryKind;
  readonly occurred_at: string | null;
}

export interface EmailDeliveryFact {
  /** The provider's event id the receipt marker keyed on. */
  readonly eventId: string;
  readonly providerMessageId: string | null;
  readonly kind: EmailDeliveryKind;
  readonly occurredAt: string | null;
}

const isKind = (value: unknown): value is EmailDeliveryKind =>
  (EMAIL_DELIVERY_KINDS as readonly unknown[]).includes(value);

/**
 * The delivery fact of a verified webhook. Only an event `verifyDelivery` of `@fixora/platform-webhooks`
 * produced is accepted (a hand-built object is a `TypeError`); a payload that is not an email
 * delivery payload is `WEBHOOK_PAYLOAD_INVALID`, so nothing is recorded and the receipt rolls back.
 */
export function readEmailDeliveryFact(event: unknown): EmailDeliveryFact {
  if (!isVerifiedWebhook(event)) {
    throw new TypeError(
      'readEmailDeliveryFact: the event was not verified by @fixora/platform-webhooks',
    );
  }
  const payload: unknown = event.payload;
  if (!isRecord(payload) || !isKind(payload.kind)) throw new AppError(WEBHOOK_PAYLOAD_INVALID);
  const id: unknown = payload.provider_message_id;
  const at: unknown = payload.occurred_at;
  const idOk = id === null ? payload.kind === 'OTHER' : isEmailToken(id);
  const atOk = at === null || (typeof at === 'string' && Number.isFinite(Date.parse(at)));
  if (
    !idOk ||
    !atOk ||
    (id !== null && typeof id !== 'string') ||
    (at !== null && typeof at !== 'string')
  ) {
    throw new AppError(WEBHOOK_PAYLOAD_INVALID);
  }
  return Object.freeze({
    eventId: event.eventId,
    providerMessageId: id,
    kind: payload.kind,
    occurredAt: at,
  });
}

export type { ProviderCallContext };
