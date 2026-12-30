/**
 * The closed vocabularies of the `commerce` schema (FIX-COM-001 decisions D-4, D-10, D-16). Each
 * list is held equal to its named CHECK constraint of migration `0055` by the schema suite. The
 * payment and payout states are those of Commerce specification section 5, exactly: where the
 * business plan (sections 9.5, 9.6) lists other states, the specification wins (its status line;
 * outline A-1); the moves between them are FIX-COM-003's. Refund and dispute statuses are the
 * suffixes of the section 9 events (`REFUND_REQUESTED`, `REFUND_COMPLETED`, `DISPUTE_OPENED`,
 * `DISPUTE_RESOLVED`); no failure status is invented. A reconciliation item is open until a person
 * records its resolution (OD-W6-25 option A).
 */

export const PAYMENT_STATES = Object.freeze([
  'CREATED',
  'AUTHORIZATION_PENDING',
  'AUTHORIZED',
  'CAPTURE_PENDING',
  'CAPTURED',
  'AUTH_FAILED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
  // G-COM-004-1 step 3 (ADR-0023 RH-4): the hold of an ended job is being freed, and was freed
  'VOID_PENDING',
  'VOIDED',
] as const);
export type PaymentState = (typeof PAYMENT_STATES)[number];

export const PAYOUT_STATES = Object.freeze([
  'NOT_ELIGIBLE',
  'ELIGIBLE',
  'HOLD',
  'RELEASE_PENDING',
  'RELEASED',
  'PAID',
  'FAILED',
] as const);
export type PayoutState = (typeof PAYOUT_STATES)[number];

/** `FAILED` (FIX-COM-005, 2026-12-24): declined, and replaced by a new refund. It has no event. */
export const REFUND_STATUSES = Object.freeze(['REQUESTED', 'COMPLETED', 'FAILED'] as const);
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const DISPUTE_STATUSES = Object.freeze(['OPENED', 'RESOLVED'] as const);
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

/**
 * FIX-COM-002 Part 12 (plan P12-D3; migration 0148): the provider's outcome of a closed dispute.
 * `WON`: the charge stands; `LOST`: it was returned to the cardholder; `OTHER`: any other closing.
 */
/** The states of a payment whose card was charged. */
export const PAYMENT_STATES_CHARGED: readonly PaymentState[] = Object.freeze([
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
]);

export const DISPUTE_OUTCOMES = Object.freeze(['WON', 'LOST', 'OTHER'] as const);
export type DisputeOutcome = (typeof DISPUTE_OUTCOMES)[number];

/**
 * FIX-COM-005 (G-COM-005-5; migration 0161): what a staff check of every dispute of a payment found.
 * Only `ALL_WON` lets a payout go; the others say why it stays refused.
 */
export const DISPUTE_CHECK_FINDINGS = Object.freeze([
  'ALL_WON',
  'OPEN',
  'LOST',
  'OTHER',
  'UNKNOWN_DISPUTE',
  'MISSING_DISPUTE',
  'NOT_READ',
] as const);
export type DisputeCheckFinding = (typeof DISPUTE_CHECK_FINDINGS)[number];

export const RECONCILIATION_ITEM_STATUSES = Object.freeze(['OPEN', 'RESOLVED'] as const);
export type ReconciliationItemStatus = (typeof RECONCILIATION_ITEM_STATUSES)[number];

/** The aggregate roots an operation id is recorded against (decision D-16). */
export const OPERATION_AGGREGATES = Object.freeze([
  'Payment',
  'Payout',
  'ReconciliationItem',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isPaymentState = member(PAYMENT_STATES);
export const isPayoutState = member(PAYOUT_STATES);
export const isRefundStatus = member(REFUND_STATUSES);
export const isDisputeStatus = member(DISPUTE_STATUSES);
export const isDisputeOutcome = member(DISPUTE_OUTCOMES);
export const isDisputeCheckFinding = member(DISPUTE_CHECK_FINDINGS);
export const isReconciliationItemStatus = member(RECONCILIATION_ITEM_STATUSES);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
