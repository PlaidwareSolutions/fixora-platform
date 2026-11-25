import type { ProviderCallContext } from '@fixora/platform-adapters';
import { AppError } from '@fixora/platform-errors';
import { type JsonValue, isRecord } from '@fixora/shared-types';

import { WEBHOOK_PAYLOAD_INVALID } from './errors.js';

/**
 * The webhook namespaces of the API & Contract Specification section 22 and the Initial Deployment
 * Specification section 26: a delivery enters at `/webhooks/<namespace>/<provider>`.
 */
export const WEBHOOK_NAMESPACES = Object.freeze([
  'payments',
  'identity',
  'messaging',
  'integrations',
] as const);
export type WebhookNamespace = (typeof WEBHOOK_NAMESPACES)[number];

export function isWebhookNamespace(value: unknown): value is WebhookNamespace {
  return WEBHOOK_NAMESPACES.some((namespace) => namespace === value);
}

/** A provider label as it appears in the path: a literal path segment of at most 64 characters. */
export const WEBHOOK_PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const MAX_WEBHOOK_PROVIDER_LENGTH = 64;

export function isWebhookProvider(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_WEBHOOK_PROVIDER_LENGTH &&
    WEBHOOK_PROVIDER_PATTERN.test(value)
  );
}

function checked(namespace: unknown, provider: unknown): [WebhookNamespace, string] {
  if (!isWebhookNamespace(namespace)) {
    throw new TypeError(`webhook namespace must be one of ${WEBHOOK_NAMESPACES.join(', ')}`);
  }
  if (!isWebhookProvider(provider)) {
    throw new TypeError(
      `webhook provider must be lower-case letters, digits and hyphens (at most ${String(MAX_WEBHOOK_PROVIDER_LENGTH)} characters)`,
    );
  }
  return [namespace, provider];
}

/** The one path a provider's deliveries enter at (decision D2). */
export function webhookPath(namespace: WebhookNamespace, provider: string): string {
  const [ns, label] = checked(namespace, provider);
  return `/webhooks/${ns}/${label}`;
}

/** The source a provider's receipt markers are stored under: `<namespace>.<provider>`. */
export function webhookSource(namespace: WebhookNamespace, provider: string): string {
  const [ns, label] = checked(namespace, provider);
  return `${ns}.${label}`;
}

/** What a verifier receives: the exact bytes as sent and the request's headers (lower-case names). */
export interface WebhookDelivery {
  readonly rawBody: Uint8Array;
  readonly header: (name: string) => string | undefined;
}

/**
 * A verified, normalised provider event (Constitution section 14.5): the provider's own event id, which
 * deduplication keys on, its event type, and the payload in the shape the owning domain's handler
 * reads. Never the signature, never a secret.
 */
export interface VerifiedWebhook {
  readonly eventId: string;
  readonly eventType: string;
  readonly payload: JsonValue;
}

/**
 * The port a provider adapter implements (FIX-API-005, decision D5; FIX-PLAT-008 conventions). It
 * proves the delivery came from the provider, by the provider's own scheme, headers, secret and
 * timestamp tolerance, and normalises it. A delivery that fails the check is `WEBHOOK_SIGNATURE_INVALID`;
 * verified bytes that are not a provider event are `WEBHOOK_PAYLOAD_INVALID`; anything else the adapter
 * throws is an unexpected failure, which the provider retries. A verifier compares signatures with
 * `signaturesEqual`, never with `===`, and never accepts a delivery without a signature.
 */
export interface WebhookVerifier {
  verify(delivery: WebhookDelivery, context: ProviderCallContext): Promise<VerifiedWebhook>;
}

export function isWebhookVerifier(value: unknown): value is WebhookVerifier {
  return isRecord(value) && typeof value.verify === 'function';
}

/** The provider's event id: 1 to 255 visible ASCII characters, the key of the receipt marker. */
export const WEBHOOK_EVENT_ID_PATTERN = /^[\x21-\x7e]{1,255}$/;
/** An event type as providers spell them (`payment_intent.succeeded`, `message.delivered`). */
export const WEBHOOK_EVENT_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

const MAX_PAYLOAD_DEPTH = 64;

/** Plain JSON only: what a domain record or an outbox payload can hold unchanged. */
function isJson(value: unknown, depth = 0): boolean {
  if (depth > MAX_PAYLOAD_DEPTH) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  if (!isRecord(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every((item) => isJson(item, depth + 1));
}

/**
 * Checks what a verifier returned and freezes it. An id or type the framework cannot key on came from
 * the provider's content, so it is `WEBHOOK_PAYLOAD_INVALID`, not a server failure; so is a payload
 * that is not plain JSON (a date, a bigint, a class instance, a non-finite number, nesting deeper than
 * 64 levels), which no domain record or outbox payload could hold unchanged.
 */
export function readVerifiedWebhook(value: unknown): VerifiedWebhook {
  if (
    !isRecord(value) ||
    typeof value.eventId !== 'string' ||
    !WEBHOOK_EVENT_ID_PATTERN.test(value.eventId) ||
    typeof value.eventType !== 'string' ||
    !WEBHOOK_EVENT_TYPE_PATTERN.test(value.eventType) ||
    !isJson(value.payload)
  ) {
    throw new AppError(WEBHOOK_PAYLOAD_INVALID);
  }
  return Object.freeze({
    eventId: value.eventId,
    eventType: value.eventType,
    payload: value.payload as JsonValue,
  });
}

/**
 * Verified deliveries (FIX-COM-006 review C2): the event `verifyDelivery` returned is registered here,
 * so a consumer such as `@fixora/platform-payments` can accept only what a verifier really produced,
 * never a hand-built object of the same shape. `readVerifiedWebhook` alone does not register: it only
 * checks a shape.
 */
const VERIFIED = new WeakSet<object>();

/**
 * Runs the provider adapter's verifier on a delivery and checks what it returned
 * (`readVerifiedWebhook`); the frozen event is registered as verified. The API pipeline is its one
 * production caller (a source scan of `@fixora/platform-payments` holds it).
 */
export async function verifyDelivery(
  verifier: WebhookVerifier,
  delivery: WebhookDelivery,
  context: ProviderCallContext,
): Promise<VerifiedWebhook> {
  if (!isWebhookVerifier(verifier)) {
    throw new TypeError('verifyDelivery: verifier must be a WebhookVerifier');
  }
  const event = readVerifiedWebhook(await verifier.verify(delivery, context));
  // review m6: what a consumer reads from a verified event can no longer change
  deepFreeze(event.payload);
  VERIFIED.add(event);
  return event;
}

/**
 * Freezes a value to its leaves (third review minor 3): an object that is already frozen is still
 * walked, because its children may not be; a visited set stops at shared or cyclic references.
 */
function deepFreeze(value: unknown, visited = new WeakSet<object>()): void {
  if (typeof value !== 'object' || value === null || visited.has(value)) return;
  visited.add(value);
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item, visited);
}

/** True only for an event `verifyDelivery` returned, unchanged. */
export function isVerifiedWebhook(value: unknown): value is VerifiedWebhook {
  return typeof value === 'object' && value !== null && VERIFIED.has(value);
}
