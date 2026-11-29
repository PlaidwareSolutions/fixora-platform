import { AppError } from '@fixora/platform-errors';
import {
  type VerifiedWebhook,
  type WebhookDelivery,
  type WebhookVerifier,
  WEBHOOK_PAYLOAD_INVALID,
  WEBHOOK_SIGNATURE_INVALID,
  hmacSha256,
  signaturesEqual,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { type SecretKeyring, isSecretKeyring } from './keyring.js';
import { INBOUND_TIMESTAMP_TOLERANCE_SECONDS } from './settings.js';

/**
 * The signed webhook scheme `fixora-v1` (FIX-ECO-006 plan D-9), used both ways: Fixora signs its
 * outbound deliveries with it, the scripted partner signs its callbacks with it, and the verifier
 * below checks either. The signed content is `<timestamp>.<delivery id>.<body bytes>`, HMAC-SHA256, so
 * none of the three can be changed or replayed alone. During a rotation overlap one signature per
 * valid secret is sent, newest first.
 */
export const DELIVERY_ID_HEADER = 'fixora-webhook-id';
export const TIMESTAMP_HEADER = 'fixora-webhook-timestamp';
export const SIGNATURE_HEADER = 'fixora-webhook-signature';
export const SIGNATURE_SCHEME = 'v1';

/** A delivery id cannot contain the `.` separator: letters, digits, `_` and `-`, 1 to 128. */
export const DELIVERY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const TIMESTAMP_PATTERN = /^[1-9][0-9]{0,11}$/;
const SIGNATURE_PATTERN = /^v1=[0-9a-f]{64}$/;
const MAX_SIGNATURES = 2;

export function isDeliveryId(value: unknown): value is string {
  return typeof value === 'string' && DELIVERY_ID_PATTERN.test(value);
}

function signedContent(timestamp: string, deliveryId: string, body: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(`${timestamp}.${deliveryId}.`, 'utf8'), Buffer.from(body)]);
}

export interface SignInput {
  readonly deliveryId: string;
  readonly body: Uint8Array;
  readonly keyring: SecretKeyring;
  readonly now: Date;
}

/** The three headers of a signed delivery (lower-case names). */
export function signDelivery(input: SignInput): Readonly<Record<string, string>> {
  if (!isDeliveryId(input.deliveryId)) {
    throw new TypeError('a delivery id is 1 to 128 letters, digits, "_" or "-"');
  }
  if (!(input.body instanceof Uint8Array)) throw new TypeError('the body must be bytes');
  if (!isSecretKeyring(input.keyring))
    throw new TypeError('signDelivery: keyring must be a keyring');
  const timestamp = String(Math.floor(input.now.getTime() / 1000));
  const content = signedContent(timestamp, input.deliveryId, input.body);
  const signatures = input.keyring
    .validAt(input.now)
    .map((secret) => `${SIGNATURE_SCHEME}=${hmacSha256(secret.reveal(), content).toString('hex')}`);
  return Object.freeze({
    [DELIVERY_ID_HEADER]: input.deliveryId,
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signatures.join(' '),
  });
}

export interface VerifySignatureInput {
  readonly header: (name: string) => string | undefined;
  readonly body: Uint8Array;
  readonly keyring: SecretKeyring;
  readonly now: Date;
  readonly toleranceSeconds?: number;
}

/**
 * Checks a signed delivery and answers its delivery id, or `undefined` for any failure (missing or
 * malformed header, a timestamp outside the tolerance either way, no presented signature matching
 * any valid secret). Comparison is `signaturesEqual`, never `===`; every presented signature is
 * compared against every valid secret, so the time taken does not depend on which one matched.
 */
export function verifySignature(input: VerifySignatureInput): string | undefined {
  const tolerance = input.toleranceSeconds ?? INBOUND_TIMESTAMP_TOLERANCE_SECONDS;
  const deliveryId = input.header(DELIVERY_ID_HEADER);
  const timestamp = input.header(TIMESTAMP_HEADER);
  const signatureHeader = input.header(SIGNATURE_HEADER);
  if (deliveryId === undefined || !isDeliveryId(deliveryId)) return undefined;
  if (timestamp === undefined || !TIMESTAMP_PATTERN.test(timestamp)) return undefined;
  if (signatureHeader === undefined) return undefined;
  const presented = signatureHeader.split(' ');
  if (
    presented.length < 1 ||
    presented.length > MAX_SIGNATURES ||
    !presented.every((s) => SIGNATURE_PATTERN.test(s))
  ) {
    return undefined;
  }
  const age = Math.abs(Math.floor(input.now.getTime() / 1000) - Number(timestamp));
  if (age > tolerance) return undefined;
  const content = signedContent(timestamp, deliveryId, input.body);
  let matched = false;
  for (const secret of input.keyring.validAt(input.now)) {
    const expected = hmacSha256(secret.reveal(), content).toString('hex');
    for (const signature of presented) {
      if (signaturesEqual(expected, signature.slice(SIGNATURE_SCHEME.length + 1))) matched = true;
    }
  }
  return matched ? deliveryId : undefined;
}

export interface SignedWebhookVerifierOptions {
  readonly keyring: SecretKeyring;
  /** The receiver's clock; the deployable passes `() => new Date()`. */
  readonly now: () => Date;
  readonly toleranceSeconds?: number;
}

/**
 * The `WebhookVerifier` of the `fixora-v1` scheme (D-9): for the scripted partner's inbound callbacks
 * and for the Staging test receiver. The event id is the signed delivery id (the partner's own event
 * id, which the receipt marker keys on); the body is JSON `{ "type": ..., "data": ... }`.
 */
export function createSignedWebhookVerifier(
  options: SignedWebhookVerifierOptions,
): WebhookVerifier {
  if (
    !isRecord(options) ||
    !isSecretKeyring(options.keyring) ||
    typeof options.now !== 'function'
  ) {
    throw new TypeError('createSignedWebhookVerifier: options need { keyring, now }');
  }
  const { keyring, now, toleranceSeconds } = options;
  return Object.freeze({
    verify(delivery: WebhookDelivery): Promise<VerifiedWebhook> {
      const eventId = verifySignature({
        header: delivery.header,
        body: delivery.rawBody,
        keyring,
        now: now(),
        ...(toleranceSeconds === undefined ? {} : { toleranceSeconds }),
      });
      if (eventId === undefined) return Promise.reject(new AppError(WEBHOOK_SIGNATURE_INVALID));
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(delivery.rawBody).toString('utf8')) as unknown;
      } catch {
        return Promise.reject(new AppError(WEBHOOK_PAYLOAD_INVALID));
      }
      if (!isRecord(parsed) || typeof parsed.type !== 'string') {
        return Promise.reject(new AppError(WEBHOOK_PAYLOAD_INVALID));
      }
      return Promise.resolve({
        eventId,
        eventType: parsed.type,
        payload: (parsed.data ?? null) as VerifiedWebhook['payload'],
      });
    },
  });
}
