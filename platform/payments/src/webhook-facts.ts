import { type Money, equals, fromWire } from '@fixora/money';
import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type VerifiedWebhook,
  WEBHOOK_PAYLOAD_INVALID,
  isVerifiedWebhook,
  isWebhookProvider,
  webhookSource,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { isProviderReference } from './answers.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import {
  MONEY_OPERATION_SUBJECT,
  PAYMENT_FACT_SUBJECTS,
  type PaymentFactSubject,
  isMoneyOperation,
} from './ports.js';
import { joinAsk } from './reads.js';
import { isOpen, recordAmount } from './record.js';
import { SETTLE_OPEN_CALL_SQL } from './sql.js';

/**
 * Payment webhooks become provider facts here (FIX-COM-006 plan D-6, D-9; ADR-0019 PC-7, PC-9). The
 * provider's adapter verifies a delivery and normalises its payload into the shape below; the API
 * pipeline registers the verified event (`verifyDelivery` of `@fixora/platform-webhooks`, review C2)
 * and deduplicates it by the provider's event id (`receiveOnce`); the route handler then calls
 * `readPaymentWebhook`, its one production caller (a source scan holds it), and hands the fact to the
 * owning domain's record.
 *
 * The normalised payload, snake case as JSON:
 *
 * ```json
 * { "subject": "CAPTURE", "outcome": "CONFIRMED", "provider_reference": "ch_1",
 *   "amount": { "amount_minor": 12550, "currency": "USD" }, "occurred_at": "2026-11-25T10:00:00.000Z",
 *   "operation_id": null }
 * ```
 *
 * `operation_id` is the Fixora operation id, when the provider echoes the idempotency key Fixora sent
 * (whether it does is an OD-W6-17 criterion); it lets a webhook join a record whose call never
 * learned the provider's reference.
 *
 * Review A1: a fact about an object Fixora asked for is joined to the provider-call record that holds
 * its provider reference and carries that record's ask; one that cannot be joined is `UNJOINED` and
 * not applicable. A joined webhook about the record's own subject settles a record left unknown
 * (PC-5), when it declines or confirms exactly the asked amount; the join and the settlement run in a
 * transaction of this package's own, never in the domain's (ADR-0011 T1 unchanged).
 *
 * A malformed payload is `WEBHOOK_PAYLOAD_INVALID` (nothing is recorded; the provider may resend). A
 * well-formed `CONFIRMED` payload without the provider's amount is ambiguous: an `UNKNOWN` fact, which
 * moves nothing and asks for reconciliation, rather than a refusal the provider would retry forever.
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

interface Normalised {
  readonly subject: PaymentFactSubject;
  readonly outcome: 'CONFIRMED' | 'DECLINED';
  readonly providerReference: string | null;
  readonly amount: Money | null;
  readonly occurredAt: Date;
  readonly operationId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function normalised(payload: unknown): Normalised {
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
  const operationId = payload.operation_id;
  if (
    operationId !== null &&
    operationId !== undefined &&
    !(typeof operationId === 'string' && UUID.test(operationId))
  ) {
    return refuse();
  }
  return {
    operationId: operationId ?? null,
    subject: subject as PaymentFactSubject,
    outcome,
    providerReference: reference ?? null,
    amount: amountOf(payload.amount),
    occurredAt: instant(payload.occurred_at),
  };
}

/**
 * The fact of a verified payment webhook. `event` must be one `verifyDelivery` returned; `provider` is
 * the composed provider label (the path segment of `/webhooks/payments/<provider>`).
 */
export async function readPaymentWebhook(
  database: Database,
  event: VerifiedWebhook,
  provider: string,
): Promise<PaymentWebhookFact> {
  if (!isWebhookProvider(provider)) {
    throw new TypeError('readPaymentWebhook: provider must be a lower-case provider label');
  }
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('readPaymentWebhook: database must be a Database');
  }
  if (!isVerifiedWebhook(event)) {
    throw new TypeError('readPaymentWebhook: event must be one verifyDelivery returned');
  }
  const parsed = normalised(event.payload);
  const source = webhookSource('payments', provider);
  // ambiguous: the provider's time and reference are still its statement, kept for the event record
  const outcome =
    parsed.outcome === 'CONFIRMED' && parsed.amount === null ? 'UNKNOWN' : parsed.outcome;
  const ask = await database.transaction(async (tx) => {
    const joined = await joinAsk(
      tx,
      provider,
      parsed.subject,
      parsed.providerReference,
      parsed.operationId,
    );
    const row = joined.row;
    if (
      row !== null &&
      joined.ask.kind === 'RECORDED' &&
      isOpen(row) &&
      isMoneyOperation(row.operation) &&
      MONEY_OPERATION_SUBJECT[row.operation] === parsed.subject &&
      (outcome === 'DECLINED' ||
        (outcome === 'CONFIRMED' &&
          parsed.providerReference !== null &&
          parsed.amount !== null &&
          parsed.amount.currency === joined.ask.amount.currency &&
          equals(parsed.amount, joined.ask.amount)))
    ) {
      // PC-5, review minor: a joined verified webhook settles a record its call left unknown
      const settled = await tx.query(SETTLE_OPEN_CALL_SQL, [
        row.operation_id,
        outcome === 'CONFIRMED' ? 'SUCCEEDED' : 'DECLINED',
        parsed.providerReference,
        parsed.occurredAt,
        'EVENT',
        source,
        event.eventId,
      ]);
      if (settled.rowCount === 1 && parsed.amount !== null) {
        await recordAmount(tx, row.operation_id, 'ANSWERED', parsed.amount);
      }
    }
    return joined.ask;
  });
  const fact = mintPaymentFact({
    subject: parsed.subject,
    outcome,
    providerReference: parsed.providerReference,
    amount: parsed.amount,
    ask,
    occurredAt: parsed.occurredAt,
    origin: { kind: 'PROVIDER_EVENT', source, eventId: event.eventId },
  });
  return Object.freeze({ eventId: event.eventId, fact });
}
