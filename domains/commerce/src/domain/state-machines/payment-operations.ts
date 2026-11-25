import { type Money, add, compare, equals, sum } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';

import type {
  Dispute,
  DisputeResolution,
  NewDispute,
  NewPayment,
  NewPaymentAuthorization,
  NewPaymentCapture,
  NewRefund,
  Payment,
  PaymentAuthorization,
  PaymentCapture,
  PaymentChange,
  Refund,
  RefundCompletion,
} from '../aggregates/model.js';
import { COMMERCE_LIVE_PAYMENT_EXISTS } from '../errors/commerce-rule-errors.js';
import { assertThat, isProviderReference, isRecord, isUuid } from '../value-objects/checks.js';
import type { PaymentState } from '../value-objects/vocabulary.js';
import {
  type ApprovedPrice,
  type EstablishedFact,
  type TransitionRecord,
  amountRefused,
  assertInstant,
  assertOwnRows,
  assertPayment,
  moveTarget,
  onProviderPath,
  precondition,
  record,
  requireAmount,
  requireApprovedPrice,
  requireFact,
  requireFactAmount,
  requireOperator,
  requirePayer,
  requireState,
} from './common.js';
import { mintChange } from './changes.js';
import {
  PAYMENT_CHILD_OPERATION_STATES,
  PAYMENT_MACHINE,
  PAYMENT_STATES_ALLOWING_ANOTHER,
  type PaymentOperation,
} from './transitions.js';

/**
 * COMMERCE-ONLY. The `Payment` operations of FIX-COM-003 (plan section 3). Each is a pure function of
 * the loaded payment, its children and explicit inputs: it returns a minted root change to save
 * under the version it read (`expectedVersion`, the FIX-COM-001 compare-and-set; the state kept when
 * the payment does not move), one transition record per move, and the child input to write; or it
 * throws and nothing is written. No controller, job or consumer sets a payment state: this is the
 * only code that picks a target, and the repository saves only a change minted here (D-21).
 *
 * Write order (decision D-1, review M4): read the root, then its children, in one transaction; save
 * `change` first under `expectedVersion` (the root version read), so every decision taken from the
 * children read is a compare-and-set on the root; then write the child under the version the save
 * returned.
 */

export interface PaymentResult {
  readonly change: PaymentChange;
  /** The root version the operation read: the save compares it. */
  readonly expectedVersion: number;
  readonly transitions: readonly TransitionRecord[];
}

function move(
  payment: Payment,
  operation: PaymentOperation,
  fact?: EstablishedFact,
): PaymentResult {
  const to = moveTarget(PAYMENT_MACHINE, payment.state, operation);
  return Object.freeze({
    change: mintChange({
      id: payment.id,
      version: payment.version,
      from: payment.state,
      state: to,
    }),
    expectedVersion: payment.version,
    transitions: Object.freeze([
      record(PAYMENT_MACHINE, operation, payment, payment.state, to, fact),
    ]),
  });
}

/** An operation that moves no state still saves the root under the version read (review M4). */
function keep(payment: Payment): PaymentResult {
  return Object.freeze({
    change: mintChange({
      id: payment.id,
      version: payment.version,
      from: payment.state,
      state: payment.state,
    }),
    expectedVersion: payment.version,
    transitions: Object.freeze([]),
  });
}

/** Refuses an operation's pair before any other input is read (the table first). */
function assertMove(payment: Payment, operation: PaymentOperation): void {
  moveTarget(PAYMENT_MACHINE, payment.state, operation);
}

/** The latest confirmed hold: the authorization with the highest number (FIX-COM-001 D-7). */
export function latestHold(
  authorizations: readonly PaymentAuthorization[],
): PaymentAuthorization | undefined {
  let latest: PaymentAuthorization | undefined;
  for (const a of authorizations) {
    if (latest === undefined || a.sequenceNumber > latest.sequenceNumber) latest = a;
  }
  return latest;
}

/** The captured amount of the payment (zero when nothing is captured). */
export const capturedAmount = (payment: Payment, captures: readonly PaymentCapture[]): Money =>
  sum(
    payment.currency,
    captures.map((c) => c.amount),
  );

const refundTotal = (payment: Payment, refunds: readonly Refund[]): Money =>
  sum(
    payment.currency,
    refunds.map((r) => r.amount),
  );

// CreatePayment ---------------------------------------------------------------------------------

/**
 * Decision D-13 (FIX-COM-001 hand-off 1): a work order has at most one live payment. A payment that
 * failed authorization ends it; any other state, terminal or not, keeps it. The caller passes every
 * payment of the work order; the race of two creations is FIX-COM-002's (plan D-2).
 */
export function preparePayment(
  input: NewPayment,
  paymentsOfWorkOrder: readonly Payment[],
): NewPayment {
  const operation = 'preparePayment';
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.workOrderId), operation, 'input.workOrderId', 'a uuid');
  if (!Array.isArray(paymentsOfWorkOrder)) {
    throw new TypeError(`${operation}: paymentsOfWorkOrder must be an array`);
  }
  const allowing: readonly PaymentState[] = PAYMENT_STATES_ALLOWING_ANOTHER;
  for (const p of Array.from(paymentsOfWorkOrder as unknown[])) {
    assertPayment(p, operation);
    if (p.workOrderId !== input.workOrderId) {
      throw new TypeError(`${operation}: paymentsOfWorkOrder must be payments of this work order`);
    }
    if (!allowing.includes(p.state)) throw new AppError(COMMERCE_LIVE_PAYMENT_EXISTS);
  }
  return input;
}

// AuthorizePayment ------------------------------------------------------------------------------

export interface RequestAuthorizationInput {
  readonly actor: unknown;
  /** The price the homeowner approved for the confirmed scope version (Service Execution). */
  readonly approvedPrice: ApprovedPrice;
}

/**
 * Decision D-6 (OD-W6-03, OD-W6-04 option A, OD-W6-18 option A): the payer asks for a hold of the
 * approved price of the confirmed scope version. Returns the hold to ask the provider for.
 */
export function requestAuthorization(
  payment: Payment,
  input: RequestAuthorizationInput,
): PaymentResult & { readonly hold: ApprovedPrice } {
  const operation = 'requestAuthorization';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requirePayer(payment, input.actor, operation);
  const result = move(payment, operation);
  const hold = requireApprovedPrice(
    input.approvedPrice,
    payment.currency,
    operation,
    'approvedPrice',
  );
  return Object.freeze({ ...result, hold });
}

export interface ConfirmAuthorizationInput {
  /** The same approved price the hold was asked for (Commerce stores no pending hold). */
  readonly approvedPrice: ApprovedPrice;
  readonly fact: unknown;
}

/** A confirmed provider fact: the payment is authorized and the hold is the first authorization row. */
export function confirmAuthorization(
  payment: Payment,
  input: ConfirmAuthorizationInput,
): PaymentResult & { readonly authorization: NewPaymentAuthorization } {
  const operation = 'confirmAuthorization';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertMove(payment, operation);
    const price = requireApprovedPrice(
      input.approvedPrice,
      payment.currency,
      operation,
      'approvedPrice',
    );
    const fact = requireFact(input.fact, 'CONFIRMED', operation);
    const held = requireFactAmount(fact, price.amount);
    return Object.freeze({
      ...move(payment, operation, fact),
      authorization: heldAuthorization(price.scopeVersionId, held, fact),
    });
  });
}

/** A declined provider fact: the authorization failed. Nothing else is written. */
export function failAuthorization(
  payment: Payment,
  input: { readonly fact: unknown },
): PaymentResult {
  const operation = 'failAuthorization';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertMove(payment, operation);
    const fact = requireFact(input.fact, 'DECLINED', operation);
    return move(payment, operation, fact);
  });
}

/** The hold row records the provider's amount, which equals the amount asked (review M1). */
const heldAuthorization = (
  scopeVersionId: string,
  amount: Money,
  fact: EstablishedFact,
): NewPaymentAuthorization =>
  Object.freeze({
    scopeVersionId,
    amount,
    providerReference: fact.providerReference,
    authorizedAt: fact.occurredAt,
  });

// AdjustAuthorization ---------------------------------------------------------------------------

export interface AdjustmentInput {
  readonly authorizations: readonly PaymentAuthorization[];
  /** The approved price of the newer scope version (an approved scope change, Service Execution). */
  readonly approvedPrice: ApprovedPrice;
}

/**
 * Decision D-7 (OD-W6-03: the hold rises when extra work is approved): a scope version not yet held,
 * at a price strictly higher than the latest hold. Equal or lower is not decided (OD-COM-003-02).
 */
function raisedHold(
  payment: Payment,
  input: AdjustmentInput,
  operation: 'prepareAuthorizationAdjustment' | 'confirmAuthorizationAdjustment',
): ApprovedPrice {
  requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES[operation], operation);
  assertOwnRows(input.authorizations, payment, operation, 'authorizations');
  const price = requireApprovedPrice(
    input.approvedPrice,
    payment.currency,
    operation,
    'approvedPrice',
  );
  const latest = latestHold(input.authorizations);
  if (latest === undefined) throw precondition('NO_AUTHORIZATION');
  if (input.authorizations.some((a) => a.scopeVersionId === price.scopeVersionId)) {
    throw precondition('SCOPE_VERSION_ALREADY_HELD');
  }
  if (compare(price.amount, latest.amount) <= 0) throw amountRefused('HOLD_NOT_RAISED');
  return price;
}

/** The payer asks for the raised hold. The payment stays `AUTHORIZED`: its confirmed hold is unchanged. */
export function prepareAuthorizationAdjustment(
  payment: Payment,
  input: AdjustmentInput & { readonly actor: unknown },
): PaymentResult & { readonly hold: ApprovedPrice } {
  const operation = 'prepareAuthorizationAdjustment';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requirePayer(payment, input.actor, operation);
  return Object.freeze({ ...keep(payment), hold: raisedHold(payment, input, operation) });
}

/**
 * A confirmed provider fact on the raised hold: the next numbered authorization row, under the
 * version read. An unknown or declined outcome writes nothing and the earlier hold stands.
 */
export function confirmAuthorizationAdjustment(
  payment: Payment,
  input: AdjustmentInput & { readonly fact: unknown },
): PaymentResult & { readonly authorization: NewPaymentAuthorization } {
  const operation = 'confirmAuthorizationAdjustment';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const price = raisedHold(payment, input, operation);
    const fact = requireFact(input.fact, 'CONFIRMED', operation);
    const held = requireFactAmount(fact, price.amount);
    return Object.freeze({
      ...keep(payment),
      authorization: heldAuthorization(price.scopeVersionId, held, fact),
    });
  });
}

// CapturePayment --------------------------------------------------------------------------------

/** The hold a capture takes: the fee is computed from its scope version and price (ADR-0018 M-12). */
export interface CapturedHold {
  readonly paymentAuthorizationId: string;
  readonly scopeVersionId: string;
  readonly amount: Money;
}

export interface RequestCaptureInput {
  readonly actor: unknown;
  readonly authorizations: readonly PaymentAuthorization[];
  /** The approved price of the current approved scope version (Service Execution). */
  readonly currentApprovedPrice: ApprovedPrice;
  /** The amount the person asks to charge: exactly the held approved price (OD-COM-001-01). */
  readonly amount: Money;
}

function currentHold(
  payment: Payment,
  authorizations: readonly PaymentAuthorization[],
  operation: string,
): PaymentAuthorization {
  assertOwnRows(authorizations, payment, operation, 'authorizations');
  const latest = latestHold(authorizations);
  if (latest === undefined) throw precondition('NO_AUTHORIZATION');
  return latest;
}

/**
 * Decision D-8 (OD-W6-03 option D: a person presses charge, never a job; OD-COM-001-01 placeholder):
 * the latest hold must be the current approved scope version at exactly its price, and the amount
 * must equal it.
 */
export function requestCapture(
  payment: Payment,
  input: RequestCaptureInput,
): PaymentResult & { readonly capture: CapturedHold } {
  const operation = 'requestCapture';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  const result = move(payment, operation);
  const latest = currentHold(payment, input.authorizations, operation);
  const price = requireApprovedPrice(
    input.currentApprovedPrice,
    payment.currency,
    operation,
    'currentApprovedPrice',
  );
  if (latest.scopeVersionId !== price.scopeVersionId || !equals(latest.amount, price.amount)) {
    throw precondition('HOLD_NOT_CURRENT');
  }
  const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
  if (!equals(amount, latest.amount)) throw amountRefused('CAPTURE_NOT_HELD_PRICE');
  return Object.freeze({ ...result, capture: capturedHold(latest) });
}

const capturedHold = (latest: PaymentAuthorization): CapturedHold =>
  Object.freeze({
    paymentAuthorizationId: latest.id,
    scopeVersionId: latest.scopeVersionId,
    amount: latest.amount,
  });

/**
 * A confirmed provider fact: the payment is captured, once, for exactly the latest hold. Returns the
 * capture row and the hold it took (the fee's basis, FIX-COM-001 hand-off 2).
 */
export function confirmCapture(
  payment: Payment,
  input: {
    readonly authorizations: readonly PaymentAuthorization[];
    readonly captures: readonly PaymentCapture[];
    readonly fact: unknown;
  },
): PaymentResult & { readonly capture: NewPaymentCapture; readonly hold: CapturedHold } {
  const operation = 'confirmCapture';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertMove(payment, operation);
    assertOwnRows(input.captures, payment, operation, 'captures');
    if (input.captures.length > 0) throw precondition('CAPTURE_ALREADY_RECORDED');
    const latest = currentHold(payment, input.authorizations, operation);
    const fact = requireFact(input.fact, 'CONFIRMED', operation);
    const captured = requireFactAmount(fact, latest.amount);
    return Object.freeze({
      ...move(payment, operation, fact),
      capture: Object.freeze({
        amount: captured,
        providerReference: fact.providerReference,
        capturedAt: fact.occurredAt,
      }),
      hold: capturedHold(latest),
    });
  });
}

// RefundPayment ---------------------------------------------------------------------------------

export interface PrepareRefundInput {
  readonly actor: unknown;
  readonly captures: readonly PaymentCapture[];
  readonly refunds: readonly Refund[];
  readonly amount: Money;
  readonly requestedAt: Date;
}

/**
 * Decision D-9 (OD-W6-06 placeholder: a person only, nothing automatic): a refund request never
 * takes the requested and completed refunds above the captured amount. A single refund of the whole
 * capture from `CAPTURED` is refused: section 5 has no `CAPTURED -> REFUNDED` arrow (OD-COM-003-01).
 */
export function prepareRefund(
  payment: Payment,
  input: PrepareRefundInput,
): PaymentResult & { readonly refund: NewRefund } {
  const operation = 'prepareRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES.prepareRefund, operation);
  assertOwnRows(input.captures, payment, operation, 'captures');
  assertOwnRows(input.refunds, payment, operation, 'refunds');
  assertInstant(input.requestedAt, operation, 'requestedAt');
  if (input.captures.length === 0) throw precondition('NO_CAPTURE');
  const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
  const captured = capturedAmount(payment, input.captures);
  const committed = add(refundTotal(payment, input.refunds), amount);
  if (compare(committed, captured) > 0) throw amountRefused('REFUND_EXCEEDS_REFUNDABLE');
  if (payment.state === 'CAPTURED' && equals(amount, captured)) {
    throw precondition('FULL_REFUND_FROM_CAPTURED');
  }
  return Object.freeze({
    ...keep(payment),
    refund: Object.freeze({ amount, requestedAt: input.requestedAt }),
  });
}

/**
 * A confirmed provider fact on a requested refund. From `CAPTURED` the payment becomes
 * `PARTIALLY_REFUNDED`; from `PARTIALLY_REFUNDED` it becomes `REFUNDED` when the completed refunds
 * reach the captured amount, and otherwise does not move (the completion only).
 */
export function completeRefund(
  payment: Payment,
  input: {
    readonly captures: readonly PaymentCapture[];
    readonly refunds: readonly Refund[];
    readonly refundId: string;
    readonly fact: unknown;
  },
): PaymentResult & { readonly completion: RefundCompletion } {
  const operation = 'completeRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertMove(payment, operation);
    assertOwnRows(input.captures, payment, operation, 'captures');
    assertOwnRows(input.refunds, payment, operation, 'refunds');
    assertThat(isUuid(input.refundId), operation, 'refundId', 'a uuid');
    const refund = input.refunds.find((r) => r.id === input.refundId);
    if (refund === undefined) throw precondition('REFUND_UNKNOWN');
    if (refund.status !== 'REQUESTED') throw precondition('REFUND_NOT_REQUESTED');
    const fact = requireFact(input.fact, 'CONFIRMED', operation);
    const refunded = requireFactAmount(fact, refund.amount);
    // review m1: a completion the provider dates before the request is clock skew, not a fact to apply
    if (fact.occurredAt.getTime() < refund.requestedAt.getTime()) {
      throw precondition('PROVIDER_TIME_BEFORE_REQUEST');
    }
    const completedAfter = add(
      refundTotal(
        payment,
        input.refunds.filter((r) => r.status === 'COMPLETED'),
      ),
      refunded,
    );
    const full = equals(completedAfter, capturedAmount(payment, input.captures));
    const completion: RefundCompletion = Object.freeze({
      refundId: refund.id,
      completedAt: fact.occurredAt,
      providerReference: fact.providerReference,
    });
    if (payment.state === 'CAPTURED' && full) throw precondition('FULL_REFUND_FROM_CAPTURED');
    if (payment.state === 'PARTIALLY_REFUNDED' && !full) {
      return Object.freeze({ ...keep(payment), completion });
    }
    return Object.freeze({ ...move(payment, operation, fact), completion });
  });
}

// OpenDispute / ResolveDispute ------------------------------------------------------------------

/**
 * Decision D-10: the provider's dispute, from a confirmed provider fact, only on a `CAPTURED`
 * payment and never above the captured amount.
 */
export function openDispute(
  payment: Payment,
  input: {
    readonly captures: readonly PaymentCapture[];
    readonly amount: Money;
    readonly providerReference: string;
    readonly fact: unknown;
  },
): PaymentResult & { readonly dispute: NewDispute } {
  const operation = 'openDispute';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertMove(payment, operation);
    assertOwnRows(input.captures, payment, operation, 'captures');
    assertThat(
      isProviderReference(input.providerReference),
      operation,
      'providerReference',
      'an opaque provider reference',
    );
    if (input.captures.length === 0) throw precondition('NO_CAPTURE');
    const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
    if (compare(amount, capturedAmount(payment, input.captures)) > 0) {
      throw amountRefused('DISPUTE_EXCEEDS_CAPTURED');
    }
    const fact = requireFact(input.fact, 'CONFIRMED', operation);
    const disputed = requireFactAmount(fact, amount);
    return Object.freeze({
      ...move(payment, operation, fact),
      dispute: Object.freeze({
        amount: disputed,
        providerReference: input.providerReference,
        openedAt: fact.occurredAt,
      }),
    });
  });
}

/**
 * A provider fact resolves an open dispute. The payment stays `DISPUTED`: no arrow leaves it and the
 * outcome is counsel's and the founder's (OD-W6-13, OD-COM-003-03).
 */
export function resolveDispute(
  payment: Payment,
  input: {
    readonly disputes: readonly Dispute[];
    readonly disputeId: string;
    readonly fact: unknown;
  },
): PaymentResult & { readonly resolution: DisputeResolution } {
  const operation = 'resolveDispute';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES.resolveDispute, operation);
    assertOwnRows(input.disputes, payment, operation, 'disputes');
    assertThat(isUuid(input.disputeId), operation, 'disputeId', 'a uuid');
    const dispute = input.disputes.find((d) => d.id === input.disputeId);
    if (dispute === undefined) throw precondition('DISPUTE_UNKNOWN');
    if (dispute.status !== 'OPENED') throw precondition('DISPUTE_NOT_OPEN');
    const fact = requireFact(input.fact, 'CONFIRMED', operation);
    return Object.freeze({
      ...keep(payment),
      resolution: Object.freeze({ disputeId: dispute.id, resolvedAt: fact.occurredAt }),
    });
  });
}
