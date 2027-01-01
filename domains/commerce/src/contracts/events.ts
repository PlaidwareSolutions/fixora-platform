/**
 * @fixora/domain-commerce - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. FIX-COM-004 Part 1 (plan D-4, section 4) registers
 * eight of the seventeen events (twelve since FIX-COM-002 Part 3, which adds four payout events) of specification section 9 at version 1; their payload schemas are
 * `contracts/events/commerce/<fact>.v1.schema.json` and the types below mirror them. The other seven
 * non-membership events stay `pending` for Part 2 (disputes and payouts, which nothing produces
 * yet); the two membership events are out of Wave 6 (W6-C7).
 *
 * Every payload is strict (every field required, nothing else): identifiers, closed codes, instants
 * and amounts as the ADR-0018 M-7 object. Never a provider reference, a payer id, a fee, a reason
 * text or a card field. Classification `CONFIDENTIAL` (the amounts of a household's job).
 */
import type { MoneyWire } from '@fixora/money';

export const COMMERCE_PRODUCER = 'commerce';

export interface CommerceEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string, version = 1): CommerceEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.commerce.${constant.toLowerCase()}`,
    version,
  });

export const PAYMENT_CREATED = identity('PAYMENT_CREATED');
export const PAYMENT_AUTHORIZED = identity('PAYMENT_AUTHORIZED');
export const PAYMENT_AUTHORIZATION_FAILED = identity('PAYMENT_AUTHORIZATION_FAILED');
// G-COM-004-1 step 3 (ADR-0023): the whole hold of an ended job is gone; nothing was charged
export const PAYMENT_AUTHORIZATION_VOIDED = identity('PAYMENT_AUTHORIZATION_VOIDED');
export const PAYMENT_CAPTURED = identity('PAYMENT_CAPTURED');
export const PAYMENT_CAPTURE_FAILED = identity('PAYMENT_CAPTURE_FAILED');
export const REFUND_REQUESTED = identity('REFUND_REQUESTED');
export const REFUND_COMPLETED = identity('REFUND_COMPLETED');
// G-COM-004-9: version 2 may name no payment. Published for every item, and only where the worker that
// reads it is live (`docs/implementation/G-COM-004-9-plan.md` section 6)
export const RECONCILIATION_EXCEPTION_CREATED = identity('RECONCILIATION_EXCEPTION_CREATED', 2);
// FIX-COM-002 Part 3 (plan P3-D9): the payout events whose producers exist; Part 5 (P5-D5) adds
// PAYOUT_PAID, produced when a provider fact about a released payout is applied (G-COM-002-8)
export const PAYOUT_ELIGIBLE = identity('PAYOUT_ELIGIBLE');
export const PAYOUT_HELD = identity('PAYOUT_HELD');
export const PAYOUT_RELEASED = identity('PAYOUT_RELEASED');
export const PAYOUT_FAILED = identity('PAYOUT_FAILED');
export const PAYOUT_PAID = identity('PAYOUT_PAID');
// FIX-COM-002 Part 12 (plan P12-D4): produced when a verified provider report opens or closes a dispute
export const DISPUTE_OPENED = identity('DISPUTE_OPENED');
export const DISPUTE_RESOLVED = identity('DISPUTE_RESOLVED');
// FIX-CON-013 Part 3: somebody asked for the payment setup of a company, or for a new address of it
export const PAYEE_SETUP_REQUESTED = identity('PAYEE_SETUP_REQUESTED');

/** The events Part 1 publishes, in specification section 9 order. */
export const COMMERCE_PUBLISHED_EVENTS: readonly CommerceEventIdentity[] = Object.freeze([
  PAYMENT_CREATED,
  PAYMENT_AUTHORIZED,
  PAYMENT_AUTHORIZATION_FAILED,
  PAYMENT_AUTHORIZATION_VOIDED,
  PAYMENT_CAPTURED,
  PAYMENT_CAPTURE_FAILED,
  REFUND_REQUESTED,
  REFUND_COMPLETED,
  DISPUTE_OPENED,
  DISPUTE_RESOLVED,
  PAYOUT_ELIGIBLE,
  PAYOUT_HELD,
  PAYOUT_RELEASED,
  PAYOUT_FAILED,
  PAYOUT_PAID,
  RECONCILIATION_EXCEPTION_CREATED,
  PAYEE_SETUP_REQUESTED,
]);

/** Versions no longer published; still registered, so an event already delivered validates. */
export const RETIRED_COMMERCE_EVENTS: readonly CommerceEventIdentity[] = Object.freeze([
  identity('RECONCILIATION_EXCEPTION_CREATED'),
]);

/** ADR-0018 M-7 on the wire (`toWire` of `@fixora/money`, M-8): whole minor units and the code. */
export type WireAmount = MoneyWire;

export interface PaymentCreatedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly payee_organization_id: string;
  readonly currency: string;
  readonly payment_state: 'CREATED';
}

export interface PaymentAuthorizedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly payment_authorization_id: string;
  readonly sequence_number: number;
  readonly scope_version_id: string;
  readonly amount: WireAmount;
  readonly payment_state: 'AUTHORIZED';
}

export interface PaymentAuthorizationFailedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly payment_state: 'AUTH_FAILED';
}

export interface PaymentAuthorizationVoidedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  /** What the card held, raises included. No fee is taken from it. */
  readonly amount: WireAmount;
  readonly payment_state: 'VOIDED';
}

export interface PaymentCapturedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly payment_capture_id: string;
  readonly amount: WireAmount;
  readonly payment_state: 'CAPTURED';
}

export interface PaymentCaptureFailedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly reconciliation_item_id: string;
  readonly payment_state: 'CAPTURE_PENDING';
}

export interface RefundRequestedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly refund_id: string;
  readonly amount: WireAmount;
}

export interface RefundCompletedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly refund_id: string;
  readonly amount: WireAmount;
  readonly payment_state: 'PARTIALLY_REFUNDED' | 'REFUNDED';
}

export interface DisputeOpenedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly dispute_id: string;
  readonly amount: WireAmount;
  readonly payment_state: 'DISPUTED';
}

export interface DisputeResolvedPayloadV1 {
  readonly payment_id: string;
  readonly work_order_id: string;
  readonly dispute_id: string;
  readonly amount: WireAmount;
  readonly outcome: 'WON' | 'LOST' | 'OTHER';
  readonly payment_state: 'DISPUTED';
}

export interface ReconciliationExceptionCreatedPayloadV2 {
  readonly reconciliation_item_id: string;
  /** Null when the provider's report matches no payment (every `UNMATCHED_*` kind) and for `UNREADABLE_PROVIDER_EVENT`. */
  readonly payment_id: string | null;
  readonly kind: string;
  /** Signed: provider-reported minus Fixora-recorded; zero when the mismatch is not an amount. */
  readonly difference: WireAmount;
}

/**
 * The four payout events (FIX-COM-002 Part 3, P3-D9): one payload shape, the payout as saved by the
 * move. Never a provider or payee reference, a fee or a reason.
 */
export interface PayoutEventPayloadV1<State extends string> {
  readonly payout_id: string;
  readonly payment_id: string;
  readonly payee_organization_id: string;
  readonly amount: WireAmount;
  readonly payout_state: State;
}
export type PayoutEligiblePayloadV1 = PayoutEventPayloadV1<'ELIGIBLE'>;
export type PayoutHeldPayloadV1 = PayoutEventPayloadV1<'HOLD'>;
export type PayoutReleasedPayloadV1 = PayoutEventPayloadV1<'RELEASED'>;
export type PayoutFailedPayloadV1 = PayoutEventPayloadV1<'FAILED'>;
export type PayoutPaidPayloadV1 = PayoutEventPayloadV1<'PAID'>;

/**
 * `PAYEE_SETUP_REQUESTED` v1 (FIX-CON-013 Part 3): the company and the instant. Never a name, an
 * address, a provider reference or a reason.
 */
export interface PayeeSetupRequestedPayloadV1 {
  readonly payee_organization_id: string;
  readonly requested_at: string;
}

/** The consumed event types (specification section 10), as `fixora.<owner>.<constant>`. */
export const COMMERCE_CONSUMED_EVENT_TYPES = Object.freeze({
  SCOPE_CONFIRMED: 'fixora.service_execution.scope_confirmed',
  SCOPE_CHANGE_APPROVED: 'fixora.service_execution.scope_change_approved',
  WORK_COMPLETED: 'fixora.service_execution.work_completed',
  CUSTOMER_SIGNED_OFF: 'fixora.service_execution.customer_signed_off',
  CLAIM_OPENED: 'fixora.trust_risk.claim_opened',
  CLAIM_CLOSED: 'fixora.trust_risk.claim_closed',
  ELIGIBILITY_BLOCK_CREATED: 'fixora.trust_risk.eligibility_block_created',
  /** G-COM-004-1 step 3 (ADR-0023 RH-3): the hold of the cancelled job is freed. */
  WORK_ORDER_CANCELLED: 'fixora.service_execution.work_order_cancelled',
  /** G-COM-DEL-1 (reporting half): the held report of the ADR-0017 account-deletion run. */
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
} as const);
