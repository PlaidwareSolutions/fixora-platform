import type { EventEnvelope } from '@fixora/event-types';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import {
  PAYMENT_FACT_EVENT_TYPES,
  type PaymentFactKind,
} from '../../domain/aggregates/fraud-signal.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import type { RiskSignalEvaluation } from './risk-signal-evaluation.js';

/**
 * The three Commerce payment consumers of Trust & Risk (FIX-RISK-011 decisions D-6 and D-7; Trust &
 * Risk specification section 10 by the amendment of 2026-12-01; ADR-0011 T3, E1 and S4): each records
 * its event as a payment fact and runs RiskSignalEvaluation in the `consumeOnce` transaction, as the
 * registered system actor `trust-risk.fraud-signals`.
 *
 * - `trust-risk.payment-authorization-failed` reads `PAYMENT_AUTHORIZATION_FAILED` v1;
 * - `trust-risk.payment-capture-failed` reads `PAYMENT_CAPTURE_FAILED` v1;
 * - `trust-risk.payment-captured` reads `PAYMENT_CAPTURED` v1.
 *
 * Each reads exactly two payload fields, `work_order_id` and `payment_id`, and the envelope's
 * `event_id` and `occurred_at`; never an amount, a currency, a capture or reconciliation item id or a
 * state. The payload type is declared here as those two fields (Commerce's event types are not in
 * `@fixora/event-types`, and a domain imports no other domain's package, S4). The runner validated
 * the envelope against the registered schema (E1); the handler re-checks what it reads, so a value
 * that reached it malformed is a `TypeError` before any write (fail closed: the runner retries, then
 * records the failure). A redelivery is a `duplicate` at the runner and, under a new consumer run,
 * `skipped` by the fact's unique source event. Nothing is published and nothing follows a signal
 * (invariant 6).
 */

/** The two payload fields every consumed payment event carries and the consumer reads. */
interface PaymentReferencePayload {
  readonly work_order_id: string;
  readonly payment_id: string;
}

interface PaymentConsumerDefinition {
  readonly name: string;
  readonly kind: PaymentFactKind;
}

export const PAYMENT_AUTHORIZATION_FAILED_CONSUMER = 'trust-risk.payment-authorization-failed';
export const PAYMENT_CAPTURE_FAILED_CONSUMER = 'trust-risk.payment-capture-failed';
export const PAYMENT_CAPTURED_CONSUMER = 'trust-risk.payment-captured';

const DEFINITIONS: readonly PaymentConsumerDefinition[] = Object.freeze([
  { name: PAYMENT_AUTHORIZATION_FAILED_CONSUMER, kind: 'AUTHORIZATION_FAILED' },
  { name: PAYMENT_CAPTURE_FAILED_CONSUMER, kind: 'CAPTURE_DECLINED' },
  { name: PAYMENT_CAPTURED_CONSUMER, kind: 'CAPTURED' },
]);

function paymentConsumer(
  definition: PaymentConsumerDefinition,
  evaluation: RiskSignalEvaluation,
): EventConsumer {
  return defineEventConsumer({
    name: definition.name,
    eventType: PAYMENT_FACT_EVENT_TYPES[definition.kind],
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const payload: unknown = event.payload;
      const occurredAt = new Date(typeof event.occurred_at === 'string' ? event.occurred_at : '');
      if (
        !isRecord(payload) ||
        !isUuid(payload.work_order_id) ||
        !isUuid(payload.payment_id) ||
        !isUuid(event.event_id) ||
        Number.isNaN(occurredAt.getTime())
      ) {
        // the registered schema requires both ids; a payload without them is a contract violation
        throw new TypeError(
          `${definition.name}: the event lacks a work order, a payment, an event id or an instant`,
        );
      }
      // the two fields the handler may read, and no others: the type has no amount to reach for
      const typed = payload as unknown as PaymentReferencePayload;
      const result = await evaluation.evaluate(tx, {
        kind: definition.kind,
        // the schema accepts an upper-case uuid; the rows hold lower case
        workOrderId: typed.work_order_id.toLowerCase(),
        paymentId: typed.payment_id.toLowerCase(),
        sourceEventId: event.event_id.toLowerCase(),
        occurredAt,
      });
      return result.recorded ? 'applied' : 'skipped';
    },
  });
}

/** The three consumers over one evaluation, in the order the worker registers them. */
export function createFraudSignalConsumers(
  evaluation: RiskSignalEvaluation,
): readonly EventConsumer[] {
  if (!isRecord(evaluation) || typeof evaluation.evaluate !== 'function') {
    throw new TypeError('createFraudSignalConsumers: evaluation must be a RiskSignalEvaluation');
  }
  return Object.freeze(DEFINITIONS.map((definition) => paymentConsumer(definition, evaluation)));
}
