import { createHmac } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  type VerifiedWebhook,
  type WebhookDelivery,
  type WebhookVerifier,
  WEBHOOK_EVENT_ID_PATTERN,
  WEBHOOK_PAYLOAD_INVALID,
  WEBHOOK_SIGNATURE_INVALID,
  signaturesEqual,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { type EmailDeliveryKind, type EmailDeliveryPayload, isEmailToken } from '../email.js';

/**
 * The Resend delivery-webhook verifier (ADR-0020 consequence "Webhook dedupe"; FIX-ENG-006 plan
 * D-8), the `WebhookVerifier` of FIX-API-005 for `/webhooks/messaging/resend`. Resend signs through
 * Svix (evidence table criterion 3): the headers `svix-id`, `svix-timestamp` (Unix seconds) and
 * `svix-signature` (a space-separated list of `v1,<base64>`), the signed content
 * `<svix-id>.<svix-timestamp>.<raw body>`, HMAC-SHA256 under the endpoint secret (the base64 after
 * `whsec_`). A delivery is accepted only if one listed `v1` signature equals the expected one
 * (`signaturesEqual`, constant time) and the timestamp is within the configured tolerance; anything
 * else is the one `WEBHOOK_SIGNATURE_INVALID`, which never says which check failed.
 *
 * The verified event's id is `svix-id` (1 to 255 visible ASCII, checked here and again by
 * `readVerifiedWebhook`), the receipt marker's key. Retry stability of `svix-id` is not stated for
 * email events (vendor question 3), so Engagement's record is also idempotent on the message id,
 * the kind and its own attempt. The payload is normalised (Constitution section 14.5) to the message
 * id, the kind and the provider's time: nothing of the recipient, subject, body or tags crosses.
 */

export const SVIX_ID_HEADER = 'svix-id';
export const SVIX_TIMESTAMP_HEADER = 'svix-timestamp';
export const SVIX_SIGNATURE_HEADER = 'svix-signature';

/** Resend's email event types and their meaning for Fixora; any other `email.*` type is `OTHER`. */
const KIND_OF_TYPE: Readonly<Record<string, EmailDeliveryKind>> = Object.freeze({
  'email.delivered': 'DELIVERED',
  'email.bounced': 'BOUNCED',
  'email.complained': 'COMPLAINED',
  'email.failed': 'FAILED',
});

const SECRET_PREFIX = 'whsec_';
const TIMESTAMP = /^\d{1,12}$/;

export interface ResendWebhookVerifierOptions {
  /** The endpoint's signing secret (`whsec_...`), a sealed variable the owner creates. */
  readonly secret: SecretValue;
  /** The owner's tolerance; no default exists (plan D-14). */
  readonly toleranceSeconds: number;
  /** Test seam: the current instant. */
  readonly clock?: () => Date;
}

const refused = (): AppError => new AppError(WEBHOOK_SIGNATURE_INVALID);
const invalid = (): AppError => new AppError(WEBHOOK_PAYLOAD_INVALID);

function keyOf(secret: SecretValue): Buffer {
  const revealed = secret.reveal();
  // review NIT: the endpoint secret is always `whsec_<base64>`; anything else is a wrong value
  if (!revealed.startsWith(SECRET_PREFIX)) {
    throw new TypeError('createResendWebhookVerifier: the signing secret must start with whsec_');
  }
  const key = Buffer.from(revealed.slice(SECRET_PREFIX.length), 'base64');
  if (key.length === 0) {
    throw new TypeError('createResendWebhookVerifier: the signing secret decodes to nothing');
  }
  return key;
}

/** The normalised payload of a verified body; an `email.*` event without a message id is invalid. */
function normalise(body: unknown): {
  readonly type: string;
  readonly payload: EmailDeliveryPayload;
} {
  if (!isRecord(body) || typeof body.type !== 'string') throw invalid();
  const type = body.type;
  const at =
    typeof body.created_at === 'string' && Number.isFinite(Date.parse(body.created_at))
      ? new Date(Date.parse(body.created_at)).toISOString()
      : null;
  if (!type.startsWith('email.')) {
    return {
      type,
      payload: Object.freeze({ provider_message_id: null, kind: 'OTHER', occurred_at: at }),
    };
  }
  const data = body.data;
  const id = isRecord(data) ? data.email_id : undefined;
  if (!isEmailToken(id)) throw invalid();
  return {
    type,
    payload: Object.freeze({
      provider_message_id: id,
      kind: KIND_OF_TYPE[type] ?? 'OTHER',
      occurred_at: at,
    }),
  };
}

export function createResendWebhookVerifier(
  options: ResendWebhookVerifierOptions,
): WebhookVerifier {
  if (!isRecord(options) || !(options.secret instanceof SecretValue)) {
    throw new TypeError('createResendWebhookVerifier: options.secret must be a SecretValue');
  }
  const { toleranceSeconds } = options;
  if (!Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 1) {
    throw new TypeError('createResendWebhookVerifier: toleranceSeconds must be a positive integer');
  }
  const key = keyOf(options.secret);
  const clock = options.clock ?? (() => new Date());

  function verify(delivery: WebhookDelivery): Promise<VerifiedWebhook> {
    const id = delivery.header(SVIX_ID_HEADER);
    const timestamp = delivery.header(SVIX_TIMESTAMP_HEADER);
    const signatures = delivery.header(SVIX_SIGNATURE_HEADER);
    if (
      id === undefined ||
      !WEBHOOK_EVENT_ID_PATTERN.test(id) ||
      timestamp === undefined ||
      !TIMESTAMP.test(timestamp) ||
      signatures === undefined
    ) {
      return Promise.reject(refused());
    }
    const skew = Math.abs(clock().getTime() / 1000 - Number(timestamp));
    if (!(skew <= toleranceSeconds)) return Promise.reject(refused());
    const expected = createHmac('sha256', key)
      .update(`${id}.${timestamp}.`)
      .update(delivery.rawBody)
      .digest('base64');
    let matched = false;
    for (const entry of signatures.split(' ')) {
      const comma = entry.indexOf(',');
      if (comma < 0 || entry.slice(0, comma) !== 'v1') continue;
      // every entry is compared, so the time taken does not say which one matched
      if (signaturesEqual(expected, entry.slice(comma + 1))) matched = true;
    }
    if (!matched) return Promise.reject(refused());
    let body: unknown;
    try {
      body = JSON.parse(Buffer.from(delivery.rawBody).toString('utf8'));
    } catch {
      return Promise.reject(invalid());
    }
    try {
      const { type, payload } = normalise(body);
      return Promise.resolve({ eventId: id, eventType: type, payload: { ...payload } });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : invalid());
    }
  }

  return Object.freeze({ verify });
}
