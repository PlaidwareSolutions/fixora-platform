import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../value-objects/identifiers.js';

/**
 * The FraudSignal record and the Commerce payment facts it is derived from (FIX-RISK-011 decisions
 * D-1 to D-5; Trust & Risk specification sections 3 and 6 invariant 6; OD-W6-22 option A: record
 * only). Pure: closed sets, the record shapes and the derivation rule, no I/O.
 *
 * - A `PaymentFact` is one consumed Commerce event: its kind (one per event type), the work order,
 *   the payment, the source event id and the instant it occurred.
 * - A `FraudSignal` is derived from recorded facts only: `AUTHORIZATION_FAILED` for each authorization
 *   failure fact, `CAPTURE_DECLINED` for each declined capture fact and
 *   `CAPTURED_AFTER_AUTHORIZATION_FAILURE` for each captured payment whose work order also has at
 *   least one recorded authorization failure, whatever order the facts arrived in.
 *
 * The rules carry no threshold, count, window or number: "repeated N times" needs a founder value
 * (OD-RISK-011-01) and is not built. A signal holds identifiers, a closed kind and instants only: no
 * amount, card field, provider reference or free text. Nothing follows a signal (invariant 6): this
 * module names no consequence, and no caller of it may (the architecture test).
 */

/** The fact kinds: one per consumed Commerce event type (version 1). */
export const PAYMENT_FACT_KINDS = Object.freeze([
  'AUTHORIZATION_FAILED',
  'CAPTURE_DECLINED',
  'CAPTURED',
] as const);

export type PaymentFactKind = (typeof PAYMENT_FACT_KINDS)[number];

/** The closed signal kinds (D-2); a new kind is a reviewed change to this list and the CHECK. */
export const FRAUD_SIGNAL_KINDS = Object.freeze([
  'AUTHORIZATION_FAILED',
  'CAPTURE_DECLINED',
  'CAPTURED_AFTER_AUTHORIZATION_FAILURE',
] as const);

export type FraudSignalKind = (typeof FRAUD_SIGNAL_KINDS)[number];

/** The Commerce event type each fact kind is recorded from. */
export const PAYMENT_FACT_EVENT_TYPES: Readonly<Record<PaymentFactKind, string>> = Object.freeze({
  AUTHORIZATION_FAILED: 'fixora.commerce.payment_authorization_failed',
  CAPTURE_DECLINED: 'fixora.commerce.payment_capture_failed',
  CAPTURED: 'fixora.commerce.payment_captured',
});

/** The fact kind each signal kind is derived from (the database CHECK says the same). */
export const SIGNAL_SOURCE_FACT_KIND: Readonly<Record<FraudSignalKind, PaymentFactKind>> =
  Object.freeze({
    AUTHORIZATION_FAILED: 'AUTHORIZATION_FAILED',
    CAPTURE_DECLINED: 'CAPTURE_DECLINED',
    CAPTURED_AFTER_AUTHORIZATION_FAILURE: 'CAPTURED',
  });

export function isPaymentFactKind(value: unknown): value is PaymentFactKind {
  return typeof value === 'string' && (PAYMENT_FACT_KINDS as readonly string[]).includes(value);
}

export function isFraudSignalKind(value: unknown): value is FraudSignalKind {
  return typeof value === 'string' && (FRAUD_SIGNAL_KINDS as readonly string[]).includes(value);
}

/** One consumed Commerce payment fact as Trust & Risk records it. */
export interface PaymentFact {
  readonly kind: PaymentFactKind;
  readonly workOrderId: string;
  readonly paymentId: string;
  readonly sourceEventId: string;
  readonly occurredAt: Date;
}

/** A fact to record: the fact and its recording system actor. */
export interface NewPaymentFact extends PaymentFact {
  readonly recordedBy: { readonly type: 'system'; readonly id: string };
}

/** A signal the evaluation asks to record: the kind and the fact it is derived from. */
export interface SignalCandidate {
  readonly kind: FraudSignalKind;
  readonly source: PaymentFact;
}

/** A stored signal. */
export interface FraudSignal {
  readonly id: string;
  readonly kind: FraudSignalKind;
  readonly workOrderId: string;
  readonly paymentId: string;
  readonly sourceEventId: string;
  readonly detectedAt: Date;
  readonly createdBy: { readonly type: 'system'; readonly id: string };
}

/**
 * The factory of a fact to record: every id a lower-case uuid, a closed kind, a valid instant and a
 * system actor; a `TypeError` naming the field, never the value, otherwise.
 */
export function newPaymentFact(input: Readonly<Record<string, unknown>>): NewPaymentFact {
  const kind = input.kind;
  if (!isPaymentFactKind(kind)) throw new TypeError('newPaymentFact: kind is not a fact kind');
  const ids = ['workOrderId', 'paymentId', 'sourceEventId'] as const;
  for (const field of ids) {
    if (!isUuid(input[field])) throw new TypeError(`newPaymentFact: ${field} must be a uuid`);
  }
  const occurredAt = input.occurredAt;
  if (!(occurredAt instanceof Date) || Number.isNaN(occurredAt.getTime())) {
    throw new TypeError('newPaymentFact: occurredAt must be a valid Date');
  }
  const actor = input.recordedBy;
  if (!isRecord(actor) || actor.type !== 'system' || !isUuid(actor.id)) {
    throw new TypeError('newPaymentFact: recordedBy must be a system actor');
  }
  return Object.freeze({
    kind,
    workOrderId: (input.workOrderId as string).toLowerCase(),
    paymentId: (input.paymentId as string).toLowerCase(),
    sourceEventId: (input.sourceEventId as string).toLowerCase(),
    occurredAt,
    recordedBy: Object.freeze({ type: 'system' as const, id: actor.id.toLowerCase() }),
  });
}

/**
 * RiskSignalEvaluation's rule (D-3), pure: given the fact just recorded and every recorded fact of
 * the same work order (the new one included or not), the signals that fact makes due. A signal that
 * is already stored is asked for again and the unique key makes it a no-op, so the rule needs no
 * memory of what it derived before.
 *
 * - An authorization failure: its own `AUTHORIZATION_FAILED`, and `CAPTURED_AFTER_AUTHORIZATION_FAILURE`
 *   for every captured payment of the work order already recorded (the capture arrived first) that
 *   happened at or after the failure.
 * - A declined capture: its own `CAPTURE_DECLINED`.
 * - A capture: `CAPTURED_AFTER_AUTHORIZATION_FAILURE` when the work order has at least one recorded
 *   authorization failure that happened at or before it (the failure arrived first). "At least one" is not a threshold: it is the
 *   existence of the fact the signal names.
 */
/**
 * Review MINOR-2: the failure happened at or before the capture, by the instants Commerce stamped on
 * both events (`occurred_at`, one clock), whatever order they arrived in.
 */
function failedFirst(failure: PaymentFact, capture: PaymentFact): boolean {
  return failure.occurredAt.getTime() <= capture.occurredAt.getTime();
}

export function signalsFor(
  recorded: PaymentFact,
  workOrderFacts: readonly PaymentFact[],
): readonly SignalCandidate[] {
  const sameOrder = workOrderFacts.filter((fact) => fact.workOrderId === recorded.workOrderId);
  switch (recorded.kind) {
    case 'AUTHORIZATION_FAILED':
      return Object.freeze([
        Object.freeze({ kind: 'AUTHORIZATION_FAILED' as const, source: recorded }),
        ...sameOrder
          .filter((fact) => fact.kind === 'CAPTURED' && failedFirst(recorded, fact))
          .map((capture) =>
            Object.freeze({
              kind: 'CAPTURED_AFTER_AUTHORIZATION_FAILURE' as const,
              source: capture,
            }),
          ),
      ]);
    case 'CAPTURE_DECLINED':
      return Object.freeze([
        Object.freeze({ kind: 'CAPTURE_DECLINED' as const, source: recorded }),
      ]);
    case 'CAPTURED':
      return sameOrder.some(
        (fact) => fact.kind === 'AUTHORIZATION_FAILED' && failedFirst(fact, recorded),
      )
        ? Object.freeze([
            Object.freeze({
              kind: 'CAPTURED_AFTER_AUTHORIZATION_FAILURE' as const,
              source: recorded,
            }),
          ])
        : Object.freeze([]);
  }
}
