import { type Money, fromWire } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';
import {
  type VerifiedWebhook,
  WEBHOOK_EVENT_ID_PATTERN,
  WEBHOOK_PAYLOAD_INVALID,
  isWebhookProvider,
  webhookSource,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { isProviderReference } from './answers.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import { PAYMENT_FACT_SUBJECTS, type PaymentFactSubject } from './ports.js';

/**
 * Payment webhooks become provider facts here (FIX-COM-006 plan D-6, D-9; ADR-0019 PC-7, PC-9). The
 * provider's adapter verifies a delivery (`WebhookVerifier`, FIX-API-005) and normalises its payload
 * into the shape below; the API pipeline deduplicates it by the provider's event id (`receiveOnce`);
 * the route handler then calls `readPaymentWebhook`, the only production caller (a source scan holds
 * it), and hands the fact to the owning domain's record in the receipt's transaction.
 *
 * The normalised payload, snake case as JSON:
 *
 * ```json
 * { "subject": "CAPTURE", "outcome": "CONFIRMED", "provider_reference": "ch_1",
 *   "amount": { "amount_minor": 12550, "currency": "USD" }, "occurred_at": "2026-11-25T10:00:00.000Z" }
 * ```
 *
 * A malformed payload is `WEBHOOK_PAYLOAD_INVALID` (nothing is recorded; the provider may resend). A
 * well-formed `CONFIRMED` payload without the provider's amount is ambiguous: it becomes an `UNKNOWN`
 * fact, which moves nothing and asks for reconciliation, rather than a refusal the provider would
 * retry forever. The provider's `occurred_at` is the fact's time; the owning domain stores it as its
 * event record's provider time (`commerce.provider_events.occurred_at`).
 */
export const PAYMENT_WEBHOOK_OUTCOMES = Object.freeze(['CONFIRMED', 'DECLINED'] as const);

export interface PaymentWebhookFact {
  /** The provider's own event id, which the receipt deduplicated on. */
  readonly eventId: string;
  readonly fact: PaymentProviderFact;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function refuse(): never {
  throw new AppError(WEBHOOK_PAYLOAD_INVALID);
}

function instant(value: unknown): Date {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return refuse();
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : refuse();
}

function amountOf(value: unknown): Money | null {
  if (value === null || value === undefined) return null;
  try {
    return fromWire(value);
  } catch {
    return refuse();
  }
}

/**
 * The fact of a verified payment webhook. `provider` is the composed provider label (the path segment
 * of `/webhooks/payments/<provider>`); the fact's origin names the receipt source and event id.
 */
export function readPaymentWebhook(event: VerifiedWebhook, provider: string): PaymentWebhookFact {
  if (!isWebhookProvider(provider)) {
    throw new TypeError('readPaymentWebhook: provider must be a lower-case provider label');
  }
  if (
    !isRecord(event) ||
    typeof event.eventId !== 'string' ||
    !WEBHOOK_EVENT_ID_PATTERN.test(event.eventId)
  ) {
    return refuse();
  }
  const payload = event.payload;
  if (!isRecord(payload)) return refuse();
  const subject = payload.subject;
  if (
    typeof subject !== 'string' ||
    !(PAYMENT_FACT_SUBJECTS as readonly string[]).includes(subject)
  ) {
    return refuse();
  }
  const outcome = payload.outcome;
  if (outcome !== 'CONFIRMED' && outcome !== 'DECLINED') return refuse();
  const reference = payload.provider_reference;
  if (reference !== null && reference !== undefined && !isProviderReference(reference)) {
    return refuse();
  }
  const amount = amountOf(payload.amount);
  const occurredAt = instant(payload.occurred_at);
  const origin = {
    kind: 'PROVIDER_EVENT' as const,
    source: webhookSource('payments', provider),
    eventId: event.eventId,
  };
  // ambiguous: the provider's time and reference are still its statement, kept for the event record
  const ambiguous = outcome === 'CONFIRMED' && amount === null;
  const fact = mintPaymentFact({
    subject: subject as PaymentFactSubject,
    outcome: ambiguous ? 'UNKNOWN' : outcome,
    providerReference: reference ?? null,
    amount,
    askedAmount: null,
    occurredAt,
    origin,
  });
  return Object.freeze({ eventId: event.eventId, fact });
}
