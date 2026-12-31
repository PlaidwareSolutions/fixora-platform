import { type Money, add, compare, equals, isZero, sum, zero } from '@fixora/money';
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
  RefundFailure,
} from '../aggregates/model.js';
import {
  COMMERCE_INVALID_STATE_TRANSITION,
  COMMERCE_LIVE_PAYMENT_EXISTS,
} from '../errors/commerce-rule-errors.js';
import { assertThat, isProviderReference, isRecord, isUuid } from '../value-objects/checks.js';
import type { PaymentState } from '../value-objects/vocabulary.js';
import {
  ALREADY_APPLIED,
  type AlreadyApplied,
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
  reportedAmount,
  requireAmount,
  requireApprovedPrice,
  requireFact,
  requireFactAmount,
  requireRecordedAsk,
  requireOperator,
  requirePayer,
  requireState,
  sameAsRecorded,
} from './common.js';
import { mintChange } from './changes.js';
import {
  PAYMENT_CHILD_OPERATION_STATES,
  PAYMENT_MACHINE,
  PAYMENT_STATES_ALLOWING_ANOTHER,
  type PaymentOperation,
  targetOf,
} from './transitions.js';

/**
 * COMMERCE-ONLY. The `Payment` operations of FIX-COM-003 (plan section 3). Each is a pure function of
 * the loaded payment, its children and explicit inputs: it returns a minted root change carrying the
 * version it read (the FIX-COM-001 compare-and-set; the state kept when the payment does not move),
 * one transition record per move, and the child input to write; or it throws and nothing is
 * written. No controller, job or consumer sets a payment state: this is the only code that picks a
 * target, and the repository saves only a change minted here (D-21).
 *
 * Write order (decisions D-1 and D-22): read the root, then its children, in one transaction; save
 * `change` first (the save compares the change's own `version`, the root version read), so every
 * decision taken from the children read is a compare-and-set on the root; then write the child
 * under the version the save returned.
 *
 * A provider-path operation returns `ALREADY_APPLIED` when the row its fact would write is already
 * recorded with the same provider reference and amount (second review m-2). Every row time it
 * writes is `appliedAt`, Fixora's clock; the provider's time is never compared (D-26).
 */

export interface PaymentResult {
  readonly outcome: 'APPLIED';
  readonly change: PaymentChange;
  readonly transitions: readonly TransitionRecord[];
}

function move(
  payment: Payment,
  operation: PaymentOperation,
  fact?: EstablishedFact,
  beside: Pick<PaymentChange, 'besideLive'> = {},
): PaymentResult {
  const to = moveTarget(PAYMENT_MACHINE, payment.state, operation);
  return Object.freeze({
    change: mintChange({
      id: payment.id,
      version: payment.version,
      from: payment.state,
      state: to,
      ...beside,
    }),
    outcome: 'APPLIED',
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
    outcome: 'APPLIED',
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

/** What a refund gives back: the amount two people confirmed at the provider, else the one asked for. */
export const refundedAmount = (refund: Pick<Refund, 'amount' | 'confirmedAmount'>): Money =>
  refund.confirmedAmount ?? refund.amount;

/** What the refunds take of the capture. A failed one took nothing and no longer counts (FIX-COM-005). */
const refundTotal = (payment: Payment, refunds: readonly Refund[]): Money =>
  sum(payment.currency, refunds.filter((r) => r.status !== 'FAILED').map(refundedAmount));

/** Whether these refunds together take more than was captured (G-COM-002-23, asked again at the send). */
export const refundsExceedCapture = (
  payment: Payment,
  captures: readonly PaymentCapture[],
  refunds: readonly Pick<Refund, 'amount' | 'confirmedAmount'>[],
): boolean =>
  compare(sum(payment.currency, refunds.map(refundedAmount)), capturedAmount(payment, captures)) >
  0;

// CreatePayment ---------------------------------------------------------------------------------

/**
 * Decision D-13 (FIX-COM-001 hand-off 1): a work order has at most one live payment. A payment that
 * failed authorization ends it; any other state, terminal or not, keeps it. The caller passes every
 * payment of the work order; the race of two creations is FIX-COM-002's (plan D-2).
 */
export function preparePayment(
  input: NewPayment,
  paymentsOfWorkOrder: readonly Payment[],
  /** Payments beside the live one whose whole charge the homeowner has back (`isGivenBack`). */
  givenBack: ReadonlySet<string> = new Set(),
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
    // one beside the live payment takes no job's place, but its charge is given back first (G-COM-005-16)
    if (p.besideLive && givenBack.has(p.id)) continue;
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

/** Fixora's clock when it applies a provider fact: every row time it writes (decision D-26). */
function appliedTime(value: unknown, operation: string): Date {
  assertInstant(value, operation, 'appliedAt');
  return value;
}

export interface ConfirmAuthorizationInput {
  /** The same approved price the hold was asked for (Commerce stores no pending hold). */
  readonly approvedPrice: ApprovedPrice;
  /** The holds already recorded (none on a first application; a duplicate finds its own). */
  readonly authorizations: readonly PaymentAuthorization[];
  readonly fact: unknown;
  /** Second review Maj2: the operation id Commerce asked the provider under (its own record). */
  readonly askedUnder: string;
  /** ADR-0019 PC-5a option B: the operator confirming a fact that settles a lost answer. */
  readonly confirmer?: unknown;
  readonly appliedAt: Date;
}

/** A recorded hold of that scope version with exactly the fact's reference and amount (m-2). */
function heldAlready(
  authorizations: readonly PaymentAuthorization[],
  scopeVersionId: string,
  fact: EstablishedFact,
  amount: Money,
): boolean {
  return authorizations.some(
    (a) => a.scopeVersionId === scopeVersionId && sameAsRecorded(a, fact, amount),
  );
}

/** A confirmed provider fact: the payment is authorized and the hold is the first authorization row. */
export function confirmAuthorization(
  payment: Payment,
  input: ConfirmAuthorizationInput,
): (PaymentResult & { readonly authorization: NewPaymentAuthorization }) | AlreadyApplied {
  const operation = 'confirmAuthorization';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const price = requireApprovedPrice(
      input.approvedPrice,
      payment.currency,
      operation,
      'approvedPrice',
    );
    assertOwnRows(input.authorizations, payment, operation, 'authorizations');
    const appliedAt = appliedTime(input.appliedAt, operation);
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'AUTHORIZATION', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    requireRecordedAsk(fact, price.amount);
    if (heldAlready(input.authorizations, price.scopeVersionId, fact, reportedAmount(fact))) {
      return ALREADY_APPLIED;
    }
    assertMove(payment, operation);
    const held = requireFactAmount(fact, price.amount);
    return Object.freeze({
      ...move(payment, operation, fact),
      authorization: heldAuthorization(price.scopeVersionId, held, fact, appliedAt),
    });
  });
}

/**
 * A declined provider fact: the authorization failed. Nothing else is written. A repeated decline
 * of an `AUTH_FAILED` payment is already applied (m-2).
 */
export function failAuthorization(
  payment: Payment,
  input: { readonly fact: unknown; readonly askedUnder: string; readonly confirmer?: unknown },
): PaymentResult | AlreadyApplied {
  const operation = 'failAuthorization';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const fact = requireFact(input.fact, 'DECLINED', operation, 'AUTHORIZATION', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    if (payment.state === 'AUTH_FAILED') return ALREADY_APPLIED;
    assertMove(payment, operation);
    return move(payment, operation, fact);
  });
}

/**
 * Why no hold exists: the provider did not take the request, the request was never sent, or the
 * provider made a hold of another amount and Fixora read there that this hold is gone (G-COM-005-15).
 */
export const UNTAKEN_BASES = Object.freeze(['NOT_TAKEN', 'NEVER_SENT', 'WRONG_HOLD_GONE'] as const);
export type UntakenBasis = (typeof UNTAKEN_BASES)[number];

/**
 * G-COM-002-2 (owner decision 2026-12-24, test money only): the request for the hold clearly did
 * nothing at the provider, so the payment ends like a declined one and the homeowner may enter a card
 * again. There is no provider fact to require: the basis is Fixora's own call record, which the caller
 * reads under the intent's lock. An unclear answer is no basis. It is a step of its own, not
 * `failAuthorization`, because nobody declined the card: it announces no
 * `PAYMENT_AUTHORIZATION_FAILED`, which Trust & Risk counts against the homeowner.
 *
 * `WRONG_HOLD_GONE` (FIX-COM-005 box 4, 2026-12-25, test money only) needs a kept read of the provider's
 * record and a named person who confirms it: `ReconcilePayment` checks both before it calls this.
 */
export function endUntakenAuthorization(
  payment: Payment,
  input: { readonly basis: UntakenBasis },
): PaymentResult {
  const operation = 'endUntakenAuthorization';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(
    (UNTAKEN_BASES as readonly unknown[]).includes(input.basis),
    operation,
    'input.basis',
    'NOT_TAKEN, NEVER_SENT or WRONG_HOLD_GONE',
  );
  assertMove(payment, operation);
  return move(payment, operation);
}

/** The hold row records the provider's amount, which equals the amount asked (review M1). */
const heldAuthorization = (
  scopeVersionId: string,
  amount: Money,
  fact: EstablishedFact,
  appliedAt: Date,
): NewPaymentAuthorization =>
  Object.freeze({
    scopeVersionId,
    amount,
    providerReference: fact.providerReference,
    authorizedAt: appliedAt,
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
  input: AdjustmentInput & {
    readonly fact: unknown;
    readonly appliedAt: Date;
    readonly askedUnder: string;
    readonly confirmer?: unknown;
  },
): (PaymentResult & { readonly authorization: NewPaymentAuthorization }) | AlreadyApplied {
  const operation = 'confirmAuthorizationAdjustment';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const appliedAt = appliedTime(input.appliedAt, operation);
    // review C3: a raised hold is its own subject, never a first hold's fact
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'AUTHORIZATION_ADJUSTMENT', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    assertOwnRows(input.authorizations, payment, operation, 'authorizations');
    const asked = requireApprovedPrice(
      input.approvedPrice,
      payment.currency,
      operation,
      'approvedPrice',
    );
    requireRecordedAsk(fact, asked.amount);
    if (heldAlready(input.authorizations, asked.scopeVersionId, fact, reportedAmount(fact))) {
      return ALREADY_APPLIED;
    }
    const price = raisedHold(payment, input, operation);
    const held = requireFactAmount(fact, price.amount);
    return Object.freeze({
      ...keep(payment),
      authorization: heldAuthorization(price.scopeVersionId, held, fact, appliedAt),
    });
  });
}

/**
 * ADR-0023 RH-11: a second hold for the approved price that takes the place of the latest one. For a price
 * above it, or, once the provider keeps that hold no longer (`lapsed`), for the same price again.
 */
function replacementHold(
  payment: Payment,
  input: AdjustmentInput,
  lapsed: boolean,
  operation: 'prepareAuthorizationReplacement' | 'confirmAuthorizationReplacement',
): { readonly price: ApprovedPrice; readonly replaced: PaymentAuthorization } {
  requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES[operation], operation);
  const replaced = currentHold(payment, input.authorizations, operation);
  const price = requireApprovedPrice(
    input.approvedPrice,
    payment.currency,
    operation,
    'approvedPrice',
  );
  if (!lapsed && input.authorizations.some((a) => a.scopeVersionId === price.scopeVersionId)) {
    throw precondition('SCOPE_VERSION_ALREADY_HELD');
  }
  const difference = compare(price.amount, replaced.amount);
  if (difference < 0 || (difference === 0 && !lapsed)) throw amountRefused('HOLD_NOT_RAISED');
  return { price, replaced };
}

/** The payer asks for a new hold. The payment stays `AUTHORIZED` on the one it has. */
export function prepareAuthorizationReplacement(
  payment: Payment,
  input: AdjustmentInput & { readonly actor: unknown; readonly now: Date },
): PaymentResult & { readonly hold: ApprovedPrice; readonly replaced: PaymentAuthorization } {
  const operation = 'prepareAuthorizationReplacement';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requirePayer(payment, input.actor, operation);
  assertInstant(input.now, operation, 'now');
  const lapsed = isHoldLapsed(input.authorizations, input.now);
  const { price, replaced } = replacementHold(payment, input, lapsed, operation);
  return Object.freeze({ ...keep(payment), hold: price, replaced });
}

/**
 * A confirmed provider fact on the new hold: the next numbered authorization row. The hold it replaces is
 * answered as well, because it is freed now (RH-12): it must still be the latest one, and another object
 * at the provider than the new one.
 */
export function confirmAuthorizationReplacement(
  payment: Payment,
  input: AdjustmentInput & {
    /** The hold that the request named. */
    readonly replacedAuthorizationId: string;
    readonly fact: unknown;
    readonly appliedAt: Date;
    readonly askedUnder: string;
    readonly confirmer?: unknown;
  },
):
  | (PaymentResult & {
      readonly authorization: NewPaymentAuthorization;
      readonly replaced: PaymentAuthorization;
    })
  | AlreadyApplied {
  const operation = 'confirmAuthorizationReplacement';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const appliedAt = appliedTime(input.appliedAt, operation);
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'AUTHORIZATION_REPLACEMENT', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    assertOwnRows(input.authorizations, payment, operation, 'authorizations');
    const asked = requireApprovedPrice(
      input.approvedPrice,
      payment.currency,
      operation,
      'approvedPrice',
    );
    requireRecordedAsk(fact, asked.amount);
    if (heldAlready(input.authorizations, asked.scopeVersionId, fact, reportedAmount(fact))) {
      return ALREADY_APPLIED;
    }
    // that the earlier hold had run out was asked before the request was made
    const { price, replaced } = replacementHold(payment, input, true, operation);
    if (replaced.id !== input.replacedAuthorizationId) throw precondition('HOLD_NOT_CURRENT');
    if (
      fact.providerReference === null ||
      input.authorizations.some((a) => a.providerReference === fact.providerReference)
    ) {
      throw precondition('PROVIDER_REFERENCE_MISMATCH');
    }
    const held = requireFactAmount(fact, price.amount);
    return Object.freeze({
      ...keep(payment),
      authorization: heldAuthorization(price.scopeVersionId, held, fact, appliedAt),
      replaced,
    });
  });
}

/**
 * Whether another hold of the payment counts in place of this one, so that it is freed (RH-12): a later one, or
 * the one that a recorded charge was taken on (RH-14). The hold that was charged is never freed.
 */
export function isHoldReplaced(
  authorizations: readonly PaymentAuthorization[],
  authorizationId: string | null,
  /** The provider's reference of the recorded charge; `null` while there is none. */
  chargedReference: string | null,
): boolean {
  const hold = authorizations.find((a) => a.id === authorizationId);
  if ((hold?.providerReference ?? null) === null || hold === undefined) return false;
  if (chargedReference !== null) return hold.providerReference !== chargedReference;
  return latestHold(authorizations)?.id !== hold.id;
}

/**
 * The provider confirmed that this replaced hold, in full, takes nothing any more (RH-12). It is never the one
 * that counts (`isHoldReplaced`), and the payment does not move: nothing is written but the answer to the request.
 */
export function confirmReplacedHoldRelease(
  payment: Payment,
  input: {
    readonly authorizations: readonly PaymentAuthorization[];
    readonly replacedAuthorizationId: string;
    /** The provider's reference of the recorded charge; `null` while there is none. */
    readonly chargedReference: string | null;
    readonly fact: unknown;
    readonly askedUnder: string;
    readonly confirmer?: unknown;
  },
): void {
  const operation = 'confirmReplacedHoldRelease';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  onProviderPath(() => {
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'AUTHORIZATION_RELEASE', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    currentHold(payment, input.authorizations, operation);
    const replaced = input.authorizations.find((a) => a.id === input.replacedAuthorizationId);
    if (
      replaced === undefined ||
      !isHoldReplaced(input.authorizations, replaced.id, input.chargedReference)
    ) {
      throw precondition('HOLD_NOT_CURRENT');
    }
    requireFactAmount(fact, replaced.amount);
    if (fact.providerReference !== replaced.providerReference) {
      throw precondition('PROVIDER_REFERENCE_MISMATCH');
    }
  });
}

// ReleaseAuthorization (G-COM-004-1 step 3; ADR-0023) --------------------------------------------

/** What Fixora's own records say about the earlier requests of a payment whose hold is to be freed. */
export interface ReleaseStanding {
  /** No charge was ever sent, or the provider's own answer is that it took nothing and none is reported. */
  readonly chargeRuledOut: boolean;
  /** A hold or a raise is still open, or its answer is unclear. */
  readonly earlierRequestUndecided: boolean;
}

/**
 * The job ended before a charge, so the whole hold is freed (RH-2). Fixora asks by itself: no person is
 * the actor. Whether the job ended is the caller's question to the other domains. Returns the latest
 * hold, raises included, to ask the provider for.
 */
export function requestAuthorizationRelease(
  payment: Payment,
  input: {
    readonly authorizations: readonly PaymentAuthorization[];
    readonly standing: ReleaseStanding;
  },
): PaymentResult & { readonly hold: PaymentAuthorization } {
  const operation = 'requestAuthorizationRelease';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const result = move(payment, operation);
  const hold = currentHold(payment, input.authorizations, operation);
  assertThat(isRecord(input.standing), operation, 'standing', 'an object');
  if (!input.standing.chargeRuledOut) throw precondition('EARLIER_REQUEST_UNDECIDED');
  if (input.standing.earlierRequestUndecided) {
    throw precondition('EARLIER_REQUEST_UNDECIDED');
  }
  return Object.freeze({ ...result, hold });
}

/** The provider confirmed that this very hold, in full, takes nothing any more (RH-9: also a lapsed one). */
export function confirmAuthorizationRelease(
  payment: Payment,
  input: {
    readonly authorizations: readonly PaymentAuthorization[];
    readonly fact: unknown;
    readonly askedUnder: string;
    readonly confirmer?: unknown;
  },
): PaymentResult | AlreadyApplied {
  const operation = 'confirmAuthorizationRelease';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'AUTHORIZATION_RELEASE', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    const hold = currentHold(payment, input.authorizations, operation);
    requireFactAmount(fact, hold.amount);
    if (fact.providerReference !== hold.providerReference) {
      throw precondition('PROVIDER_REFERENCE_MISMATCH');
    }
    if (payment.state === 'VOIDED') return ALREADY_APPLIED;
    return move(payment, operation, fact);
  });
}

/**
 * The provider refused the release, and its own record shows since that the hold is gone: it lapsed, or
 * somebody cancelled it there. The caller proves that read, and that nothing ever said that the hold was
 * charged, under the request's and the payment's lock.
 */
export function endRefusedRelease(
  payment: Payment,
  input: { readonly standing: Pick<ReleaseStanding, 'chargeRuledOut'> },
): PaymentResult {
  const operation = 'endRefusedRelease';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isRecord(input.standing), operation, 'standing', 'an object');
  const result = move(payment, operation);
  if (!input.standing.chargeRuledOut) throw precondition('EARLIER_REQUEST_UNDECIDED');
  return result;
}

/**
 * Takes the ask for the release back (the hold was never touched): the payment stands again where it
 * stood before, `CAPTURE_PENDING` once a charge was asked for. Only for a request that was never sent;
 * the caller proves that from the call's record, under the request's lock.
 */
export function withdrawUnsentRelease(
  payment: Payment,
  input: { readonly chargeAsked: boolean },
): PaymentResult {
  const operation = input.chargeAsked ? 'withdrawReleaseToCharge' : 'withdrawReleaseToHold';
  assertPayment(payment, operation);
  return move(payment, operation);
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
  return Object.freeze({ ...result, capture: heldPrice(payment, input, operation) });
}

/** The latest hold, which must be the current approved price, and the amount exactly it (D-8). */
function heldPrice(payment: Payment, input: RequestCaptureInput, operation: string): CapturedHold {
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
  return capturedHold(latest);
}

/**
 * FIX-COM-005 box 4 (recommended option taken under the part-owner's standing instruction, 2026-12-28; test
 * money only): the decided charge of a kept hold, for work that was started and not completed. A person asks
 * for a part or all of the hold, once, never more than `limit`: the hold, or the price the homeowner approved
 * when that is lower. Zero is a release, never a charge. That the job ended so, the evidence and the second
 * person are the caller's to prove. After a declined charge the rule for another try holds as well.
 */
export function requestKeptHoldCharge(
  payment: Payment,
  input: {
    readonly actor: unknown;
    readonly authorizations: readonly PaymentAuthorization[];
    readonly limit: Money;
    readonly amount: Money;
    /** What the earlier charges of the payment say; null when there was none. */
    readonly standing: CaptureStanding | null;
    readonly now: Date;
  },
): PaymentResult & { readonly capture: CapturedHold } {
  const operation = 'requestKeptHoldCharge';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  const first = payment.state === 'AUTHORIZED';
  if (!first) requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES[operation], operation);
  const latest = currentHold(payment, input.authorizations, operation);
  const { standing } = input;
  if (standing !== null) {
    requireRetryStillSafe({ ...input, standing });
    if (standing.otherItemOpen) throw precondition('RECONCILIATION_ITEM_OPEN');
    if (standing.doubtClosedByActor) throw precondition('SECOND_PERSON_NEEDED');
  } else if (isHoldLapsed(input.authorizations, input.now)) throw precondition('HOLD_LAPSED');
  const limit = requireAmount(input.limit, payment.currency, operation, 'limit');
  const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
  if (compare(amount, limit) > 0 || compare(limit, latest.amount) > 0) {
    throw amountRefused('CHARGE_ABOVE_LIMIT');
  }
  const result = first ? move(payment, 'requestCapture') : keep(payment);
  return Object.freeze({ ...result, capture: Object.freeze({ ...capturedHold(latest), amount }) });
}

/**
 * Takes a decided charge back that the provider never made: the payment stands again where it stood. The
 * caller proves it from the call's record, under the request's and the payment's lock. After an earlier charge
 * the payment waited for its charge before the decision, and waits again.
 */
export function withdrawKeptHoldCharge(
  payment: Payment,
  input: { readonly chargeAskedBefore: boolean },
): PaymentResult {
  const operation = 'withdrawKeptHoldCharge';
  assertPayment(payment, operation);
  assertMove(payment, operation);
  return input.chargeAskedBefore ? keep(payment) : move(payment, operation);
}

/** What Fixora knows about the earlier attempts to charge a payment (plan R-4 to R-6). */
export interface CaptureStanding {
  /** At least one attempt, and each took no money: the provider's own answer says so, or it was never sent. */
  readonly everyDeclineProven: boolean;
  /** Something said that an attempt did charge, or may have: never tried again. */
  readonly chargeReported: boolean;
  /** An open item that is not about a declined charge. */
  readonly otherItemOpen: boolean;
  /** The person who asks closed an item that put an earlier attempt in doubt (OD-COM-002-05). */
  readonly doubtClosedByActor: boolean;
}

/**
 * How long a card hold counts as kept while the provider's own time for it is not known (ADR-0021: 7 days, and a raise
 * does not extend it). A fact about the provider, not a business rule.
 */
export const HOLD_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * `RetryDeclinedCapture` (owner's answer of 2026-12-24, OD-COM-003-03; test money): a person, never
 * the payer and never a job, asks for the same charge again after the provider proved that the
 * earlier ones took no money. The payment stays `CAPTURE_PENDING`.
 */
export function retryDeclinedCapture(
  payment: Payment,
  input: RequestCaptureInput & { readonly standing: CaptureStanding; readonly now: Date },
): PaymentResult & { readonly capture: CapturedHold } {
  const operation = 'retryDeclinedCapture';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES[operation], operation);
  requireRetryStillSafe(input);
  if (input.standing.otherItemOpen) throw precondition('RECONCILIATION_ITEM_OPEN');
  if (input.standing.doubtClosedByActor) throw precondition('SECOND_PERSON_NEEDED');
  const capture = heldPrice(payment, input, operation);
  return Object.freeze({ ...keep(payment), capture });
}

/**
 * The part of the rule that must still hold when the second call is about to be sent (R-7, R-9): a
 * call may be sent days after the press, by a staff `READ` or a replayed request.
 */
export function requireRetryStillSafe(input: {
  readonly standing: CaptureStanding;
  readonly authorizations: readonly PaymentAuthorization[];
  readonly now: Date;
}): void {
  // the reported charge first: it is the more important thing for a person to know. Then the hold:
  // once it lapsed no try is ever possible, whatever is still unclear about the earlier ones
  if (input.standing.chargeReported) throw precondition('CHARGE_REPORTED');
  if (isHoldLapsed(input.authorizations, input.now)) throw precondition('HOLD_LAPSED');
  if (!input.standing.everyDeclineProven) throw precondition('DECLINE_NOT_PROVEN');
}

/**
 * Why nothing was charged and nothing can be any more: Fixora read at the provider that the hold is gone,
 * or no charge was ever sent and the hold is older than the provider keeps one.
 */
export const UNCHARGED_BASES = Object.freeze(['HOLD_GONE', 'NEVER_SENT_AND_LAPSED'] as const);
export type UnchargedBasis = (typeof UNCHARGED_BASES)[number];

/**
 * When this hold was made, in milliseconds. A raise does not extend it, so it is as old as the first row with its
 * reference; a hold that took the place of another starts anew.
 */
export const holdMadeAt = (
  authorizations: readonly PaymentAuthorization[],
  hold: PaymentAuthorization | undefined,
): number =>
  Math.min(
    ...authorizations
      .filter((a) => a.providerReference === hold?.providerReference)
      .map((a) => a.authorizedAt.getTime()),
  );

/**
 * Whether the provider keeps the latest hold no longer: its own record showed that it ended, or the time it named has
 * passed (G-COM-006-1). Only while no such time is known, `HOLD_VALIDITY_MS` after the hold was made.
 */
export function isHoldLapsed(authorizations: readonly PaymentAuthorization[], now: Date): boolean {
  const hold = latestHold(authorizations);
  if (hold?.holdEnded === true) return true;
  const endsAt = hold?.holdEndsAt ?? null;
  return endsAt === null ? isPastValidity(authorizations, now) : !(now < endsAt);
}

/**
 * The same, but only by what the provider itself said: its record showed the end, or the time it named has passed.
 * While it named none, the seven days let a new hold be asked for, and prove nothing: nobody is told then that the
 * hold is gone, and the bank may show both.
 */
export function isHoldKnownOver(
  authorizations: readonly PaymentAuthorization[],
  now: Date,
): boolean {
  const hold = latestHold(authorizations);
  const isNamed = hold?.holdEnded === true || (hold?.holdEndsAt ?? null) !== null;
  return isNamed && isHoldLapsed(authorizations, now);
}

const isPastValidity = (authorizations: readonly PaymentAuthorization[], now: Date): boolean =>
  !(now.getTime() - holdMadeAt(authorizations, latestHold(authorizations)) < HOLD_VALIDITY_MS);

/**
 * The same for `NEVER_SENT_AND_LAPSED`, which ends the payment without a question to the provider, so that a card may
 * be entered again: the later of the two times. Two holds must not stand at once.
 */
export const isHoldLongOver = (
  authorizations: readonly PaymentAuthorization[],
  now: Date,
): boolean => isPastValidity(authorizations, now) && isHoldLapsed(authorizations, now);

/**
 * G-COM-005-14 (test money): the hold ended before it was charged, so the payment ends as after a hold
 * that was never made, and the homeowner may enter a card again. No card was declined and no money moved,
 * so nothing is announced about the homeowner. The caller proves the basis under the request's and the
 * payment's lock, and that nothing ever said that the hold was charged.
 */
export function endUnchargedPayment(
  payment: Payment,
  input: { readonly basis: UnchargedBasis; readonly captures: readonly PaymentCapture[] },
): PaymentResult {
  const operation = 'endUnchargedPayment';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(
    (UNCHARGED_BASES as readonly unknown[]).includes(input.basis),
    operation,
    'input.basis',
    'HOLD_GONE or NEVER_SENT_AND_LAPSED',
  );
  assertMove(payment, operation);
  assertOwnRows(input.captures, payment, operation, 'captures');
  if (input.captures.length > 0) throw precondition('CAPTURE_ALREADY_RECORDED');
  return move(payment, operation);
}

const capturedHold = (latest: PaymentAuthorization): CapturedHold =>
  Object.freeze({
    paymentAuthorizationId: latest.id,
    scopeVersionId: latest.scopeVersionId,
    amount: latest.amount,
  });

export interface ConfirmCaptureInput {
  readonly authorizations: readonly PaymentAuthorization[];
  readonly captures: readonly PaymentCapture[];
  readonly fact: unknown;
  readonly askedUnder: string;
  readonly confirmer?: unknown;
  readonly appliedAt: Date;
  /** A decided charge of a kept hold: the amount asked for, at most the hold. Else the whole hold. */
  readonly decidedAmount?: Money;
}

export type ConfirmReportedChargeInput = Omit<ConfirmCaptureInput, 'decidedAmount'> & {
  /**
   * What the request asked for by which two people read and confirmed the charge: the hold itself, or its
   * release. Any amount is then recorded as it is, also more than the hold (G-COM-005-16): the money was taken,
   * and what is recorded can be given back. Without it, exactly the hold.
   */
  readonly heldAsk?: Money;
  /** The payment had ended, and another payment of the job stands beside it. */
  readonly besideLive?: boolean;
};
export type CaptureConfirmation =
  | (PaymentResult & { readonly capture: NewPaymentCapture; readonly hold: CapturedHold })
  | AlreadyApplied;
export type ReportedChargeConfirmation =
  (PaymentResult & { readonly capture: NewPaymentCapture }) | AlreadyApplied;

/**
 * A confirmed provider fact: the payment is captured, once, for exactly the latest hold, or for exactly the
 * decided amount of a kept one. Returns the capture row and the hold it took (the fee's basis, FIX-COM-001
 * hand-off 2).
 */
export const confirmCapture = (payment: Payment, input: ConfirmCaptureInput): CaptureConfirmation =>
  captureConfirmed(payment, input, 'confirmCapture');

/**
 * FIX-COM-005 box 4: the provider answered the release of a hold with "it was charged", and a person confirms
 * its own record, which shows exactly the held amount as charged. Fixora never asked for that charge, so it
 * records the money and no fee: nobody knows which one was taken, and none is invented. It can be refunded.
 * Another amount, or one that something contradicts, needs two people (`heldAsk`).
 * From every other state the same: the caller proves that two people read and confirmed that charge (`heldAsk`).
 * Fixora may never have recorded the hold it was made on, and its payment may have ended (G-COM-005-16).
 */
export function confirmReportedCharge(
  payment: Payment,
  input: ConfirmReportedChargeInput,
): ReportedChargeConfirmation {
  const operation = 'confirmReportedCharge';
  assertThat(input.confirmer !== undefined, operation, 'confirmer', 'a person');
  const { heldAsk } = input;
  if (heldAsk === undefined) {
    assertThat(
      targetOf(PAYMENT_MACHINE, payment.state, operation) === undefined ||
        payment.state === 'VOID_PENDING',
      operation,
      'heldAsk',
      'the ask of the hold',
    );
    return captureConfirmed(payment, input, operation);
  }
  assertThat(
    input.besideLive !== true || payment.state === 'AUTH_FAILED',
    operation,
    'besideLive',
    'an ended payment',
  );
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const { fact, reported, appliedAt } = captureFact(payment, input, operation);
    requireRecordedAsk(fact, heldAsk);
    if (input.captures.some((c) => sameAsRecorded(c, fact, reported))) return ALREADY_APPLIED;
    assertMove(payment, operation);
    if (input.captures.length > 0) throw precondition('CAPTURE_ALREADY_RECORDED');
    if (isZero(reported)) throw precondition('NO_CAPTURE');
    return Object.freeze({
      ...move(payment, operation, fact, input.besideLive === true ? { besideLive: true } : {}),
      capture: Object.freeze({
        amount: reported,
        providerReference: fact.providerReference,
        capturedAt: appliedAt,
      }),
    });
  });
}

/** The provider's charge that a confirmation records, checked against the payment and what was asked. */
function captureFact(
  payment: Payment,
  input: ConfirmCaptureInput,
  operation: 'confirmCapture' | 'confirmReportedCharge',
) {
  // third review Maj2: caller-supplied child rows are the payment's own
  assertOwnRows(input.authorizations, payment, operation, 'authorizations');
  assertOwnRows(input.captures, payment, operation, 'captures');
  const appliedAt = appliedTime(input.appliedAt, operation);
  const fact = requireFact(input.fact, 'CONFIRMED', operation, 'CAPTURE', {
    confirmer: input.confirmer,
    payment,
    askedUnder: input.askedUnder,
  });
  return { appliedAt, fact, reported: reportedAmount(fact) };
}

function captureConfirmed(
  payment: Payment,
  input: ConfirmCaptureInput,
  operation: 'confirmCapture' | 'confirmReportedCharge',
): CaptureConfirmation {
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    const { fact, reported, appliedAt } = captureFact(payment, input, operation);
    const held = latestHold(input.authorizations);
    if (held !== undefined) requireRecordedAsk(fact, input.decidedAmount ?? held.amount);
    if (input.captures.some((c) => sameAsRecorded(c, fact, reported))) return ALREADY_APPLIED;
    assertMove(payment, operation);
    if (input.captures.length > 0) throw precondition('CAPTURE_ALREADY_RECORDED');
    const latest = currentHold(payment, input.authorizations, operation);
    const decided = input.decidedAmount;
    if (decided !== undefined && compare(decided, latest.amount) > 0) {
      throw amountRefused('CHARGE_ABOVE_LIMIT');
    }
    const captured = requireFactAmount(fact, decided ?? latest.amount);
    return Object.freeze({
      ...move(payment, operation, fact),
      capture: Object.freeze({
        amount: captured,
        providerReference: fact.providerReference,
        capturedAt: appliedAt,
      }),
      hold: Object.freeze({ ...capturedHold(latest), amount: captured }),
    });
  });
}

// RefundPayment ---------------------------------------------------------------------------------

/**
 * Section 5 has no `CAPTURED -> REFUNDED` arrow (OD-COM-003-01), so nothing completes such a refund. The same while
 * an ordinary charge is disputed: what the captured payment could not record, the disputed one cannot either.
 */
export const isWholeRefundOfCaptured = (
  payment: Payment,
  input: {
    readonly captures: readonly PaymentCapture[];
    readonly refunds: readonly Refund[];
    readonly amount: Money;
    /** Two people took the charge into the record. */
    readonly recordedCharge: boolean;
  },
): boolean =>
  (payment.state === 'CAPTURED' ||
    (payment.state === 'DISPUTED' &&
      !input.recordedCharge &&
      !input.refunds.some((r) => r.status === 'COMPLETED'))) &&
  equals(
    add(
      refundTotal(
        payment,
        input.refunds.filter((r) => r.status === 'COMPLETED'),
      ),
      input.amount,
    ),
    capturedAmount(payment, input.captures),
  );

export interface PrepareRefundInput {
  readonly actor: unknown;
  readonly captures: readonly PaymentCapture[];
  readonly refunds: readonly Refund[];
  readonly amount: Money;
  readonly requestedAt: Date;
  /**
   * What the disputes of a charge that two people took into the record gave back, once all of them have ended
   * (G-COM-005-16). Only with it does a refund leave a `DISPUTED` payment: such a charge has no payout, and what
   * a won dispute left with Fixora is still owed.
   */
  readonly returned?: Money;
  /** What was given back outside the provider (`outsideTotal`): it leaves no second time (G-COM-005-40). */
  readonly outside?: Money;
}

/** `requireState`, and a `DISPUTED` payment whose disputes have ended (`PrepareRefundInput.returned`). */
function requireRefundable(
  payment: Payment,
  operation: 'prepareRefund' | 'retryDeclinedRefund' | 'giveBackOutside',
  returned: Money | undefined,
): void {
  if (payment.state === 'DISPUTED' && returned !== undefined) return;
  requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES[operation], operation);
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
  requireRefundable(payment, operation, input.returned);
  assertOwnRows(input.captures, payment, operation, 'captures');
  assertOwnRows(input.refunds, payment, operation, 'refunds');
  assertInstant(input.requestedAt, operation, 'requestedAt');
  if (input.captures.length === 0) throw precondition('NO_CAPTURE');
  const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
  const captured = capturedAmount(payment, input.captures);
  const returned = input.returned ?? zero(payment.currency);
  const outside = input.outside ?? zero(payment.currency);
  const committed = sum(payment.currency, [
    refundTotal(payment, input.refunds),
    returned,
    outside,
    amount,
  ]);
  if (compare(committed, captured) > 0) throw amountRefused('REFUND_EXCEEDS_REFUNDABLE');
  if (payment.state === 'CAPTURED' && equals(amount, captured)) {
    throw precondition('FULL_REFUND_FROM_CAPTURED');
  }
  return Object.freeze({
    ...keep(payment),
    refund: Object.freeze({ amount, requestedAt: input.requestedAt }),
  });
}

/** The record of that refund that nobody confirmed or withdrew yet: only the newest one can still be decided. */
export const outsideWaiting = ({ outside = [] }: Pick<Refund, 'outside'>) => {
  const newest = outside.at(-1);
  return newest?.confirmedAt === null && newest.withdrawnAt === null ? newest : undefined;
};

/** What people gave back outside the provider and a second one confirmed (G-COM-005-40), for these refunds. */
export const outsideTotal = (currency: Money['currency'], refunds: readonly Refund[]): Money =>
  sum(
    currency,
    refunds
      .flatMap((r) => (r.outside ?? []).filter((o) => o.confirmedAt !== null))
      .map((o) => o.amount),
  );

/**
 * G-COM-005-40 (test money): money of a refund that the provider did not pay out was given back another way. One
 * person writes it down and another one confirms it; both are checked by this. Fixora moves nothing: the payment
 * and the refund stay as they are, and what is still owed is less by it. Never more than is owed for this refund,
 * and never more than was charged, together with every other refund that counts.
 */
export function giveBackOutside(
  payment: Payment,
  input: {
    readonly actor: unknown;
    readonly captures: readonly PaymentCapture[];
    /** The other refunds that count against the charge. */
    readonly counted: readonly Refund[];
    readonly refund: Refund;
    readonly amount: Money;
    /**
     * What is left to give back for it, with what only refunds made by hand cover of it (G-COM-005-47); `null` when
     * nobody can say that it is owed.
     */
    readonly stillOwed: Money | null;
    /** All that was given back outside before, for every refund of the payment. */
    readonly outside: Money;
    readonly returned?: Money;
  },
): PaymentResult {
  const operation = 'giveBackOutside';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  requireRefundable(payment, operation, input.returned);
  assertOwnRows(input.captures, payment, operation, 'captures');
  assertOwnRows(input.counted, payment, operation, 'counted');
  assertOwnRows([input.refund], payment, operation, 'refund');
  const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
  if (input.refund.status !== 'REQUESTED') throw precondition('REFUND_NOT_REQUESTED');
  if (input.stillOwed === null || isZero(input.stillOwed)) throw precondition('REFUND_NOT_OWED');
  if (compare(amount, input.stillOwed) > 0) throw precondition('MORE_THAN_OWED');
  const back = sum(payment.currency, [
    refundTotal(payment, input.counted),
    input.outside,
    input.returned ?? zero(payment.currency),
    amount,
  ]);
  if (compare(back, capturedAmount(payment, input.captures)) > 0) {
    throw amountRefused('REFUND_EXCEEDS_REFUNDABLE');
  }
  return Object.freeze(keep(payment));
}

/** What Fixora knows about a declined refund and the ones it replaced (plan F-2 to F-6). */
export interface RefundStanding {
  /** The provider's own answer to each request is a decline, and each was sent exactly once. */
  readonly declineProven: boolean;
  /** Something said that one of them was paid, or may have been: never sent again. */
  readonly paidReported: boolean;
  /** An open item that is not about a decline. */
  readonly otherItemOpen: boolean;
  /** The person who asks closed an item in which two answers about one of them disagreed. */
  readonly conflictClosedByActor: boolean;
}

/** Each refund that `refundId` replaced, directly or through another. */
export function replacedRefunds(refunds: readonly Refund[], refundId: string): readonly Refund[] {
  const chain: Refund[] = [];
  let next = refunds.find((r) => r.id === refundId)?.replacesRefundId ?? null;
  while (next !== null) {
    const refund = refunds.find((r) => r.id === next);
    if (refund === undefined || chain.includes(refund)) {
      throw new TypeError('replacedRefunds: the refunds must be all those of the payment');
    }
    chain.push(refund);
    next = refund.replacesRefundId;
  }
  return Object.freeze(chain);
}

/**
 * `RetryDeclinedRefund` (OD-COM-003-03, test money only): a person, never the payer and never a job,
 * sends a refund again that the provider proved it declined. The declined refund fails and stops
 * counting, and one for the same amount replaces it, checked as every other refund request. Not once others
 * gave back a part of it: then staff ask for a refund of the rest.
 */
export function retryDeclinedRefund(
  payment: Payment,
  input: Omit<PrepareRefundInput, 'amount'> & {
    readonly refundId: string;
    readonly standing: RefundStanding;
    /** What others did not give back since (`amountsStillOwed`); `null` when nobody can say that it is owed. */
    readonly stillOwed: Money | null;
  },
): PaymentResult & { readonly refund: NewRefund; readonly failure: RefundFailure } {
  const operation = 'retryDeclinedRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  requireRefundable(payment, operation, input.returned);
  assertOwnRows(input.refunds, payment, operation, 'refunds');
  const { standing } = input;
  const declined = input.refunds.find((r) => r.id === input.refundId);
  if (declined === undefined) throw precondition('REFUND_UNKNOWN');
  if (declined.status !== 'REQUESTED') throw precondition('REFUND_NOT_REQUESTED');
  // the reported payment first: it is the most important thing for a person to know
  if (standing.paidReported) throw precondition('REFUND_REPORTED_PAID');
  const { stillOwed } = input;
  if (stillOwed !== null && isZero(stillOwed)) throw precondition('REFUND_COVERED');
  if (stillOwed !== null && !equals(stillOwed, declined.amount)) {
    throw precondition('REFUND_PARTLY_COVERED');
  }
  if (!standing.declineProven) throw precondition('DECLINE_NOT_PROVEN');
  if (standing.otherItemOpen) throw precondition('RECONCILIATION_ITEM_OPEN');
  if (standing.conflictClosedByActor) throw precondition('SECOND_PERSON_NEEDED');
  const asked = prepareRefund(payment, {
    actor: input.actor,
    captures: input.captures,
    refunds: input.refunds.filter((r) => r !== declined),
    amount: declined.amount,
    requestedAt: input.requestedAt,
    ...(input.returned === undefined ? {} : { returned: input.returned }),
    ...(input.outside === undefined ? {} : { outside: input.outside }),
  });
  return Object.freeze({
    ...asked,
    refund: Object.freeze({ ...asked.refund, replacesRefundId: declined.id }),
    failure: Object.freeze({ refundId: declined.id, failedAt: input.requestedAt }),
  });
}

/** What Fixora knows about the request of a refund that a person withdraws. */
export interface UnsentRefundStanding {
  /** Its request is still open, so it may be sent at any moment. */
  readonly requestOpen: boolean;
  /** A call was made for it, whatever came of it. */
  readonly sent: boolean;
  /** Something said that it was paid, or may have been. */
  readonly paidReported: boolean;
}

/**
 * `WithdrawUnsentRefund` (G-COM-005-13, test money only): a person, never the payer and never a job,
 * withdraws a refund that Fixora stopped before it was ever sent. It fails and stops counting, so that
 * amount can be refunded again. Nothing about the provider is judged: it was never asked.
 */
export function withdrawUnsentRefund(
  payment: Payment,
  input: {
    readonly actor: unknown;
    readonly refunds: readonly Refund[];
    readonly refundId: string;
    readonly standing: UnsentRefundStanding;
    readonly withdrawnAt: Date;
  },
): PaymentResult & { readonly failure: RefundFailure } {
  const operation = 'withdrawUnsentRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireOperator(payment, input.actor, operation);
  requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES[operation], operation);
  assertOwnRows(input.refunds, payment, operation, 'refunds');
  assertInstant(input.withdrawnAt, operation, 'withdrawnAt');
  const { standing } = input;
  const refund = input.refunds.find((r) => r.id === input.refundId);
  if (refund === undefined) throw precondition('REFUND_UNKNOWN');
  if (refund.status !== 'REQUESTED') throw precondition('REFUND_NOT_REQUESTED');
  if (standing.sent) throw precondition('REFUND_SENT');
  if (standing.paidReported) throw precondition('REFUND_REPORTED_PAID');
  if (standing.requestOpen) throw precondition('REFUND_REQUEST_OPEN');
  return Object.freeze({
    ...keep(payment),
    failure: Object.freeze({ refundId: refund.id, failedAt: input.withdrawnAt }),
  });
}

/**
 * G-COM-005-37 (test money): a refund that is recorded as paid failed at the provider afterwards, one person
 * asked the provider and another one confirms it. The refund is asked for and not paid again, and the payment
 * stands where the other refunds leave it; a `DISPUTED` one stays `DISPUTED`. One that Fixora never asked for
 * (`recordedByUserId`, G-COM-005-42) has no request to be paid by, so it has failed for good. The caller proves it
 * under the request's and the payment's lock.
 */
export function takeBackRefund(
  payment: Payment,
  input: {
    readonly refunds: readonly Refund[];
    readonly refundId: string;
    readonly readByUserId: string;
    /** Whoever recorded a refund that Fixora never asked for: that person's own record is in question. */
    readonly recordedByUserId?: string;
    readonly confirmedByUserId: string;
  },
): PaymentResult & { readonly completedAt: Date } {
  const operation = 'takeBackRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertOwnRows(input.refunds, payment, operation, 'refunds');
  const disputed = payment.state === 'DISPUTED';
  if (!disputed) assertMove(payment, operation);
  const refund = input.refunds.find((r) => r.id === input.refundId);
  if (refund === undefined) throw precondition('REFUND_UNKNOWN');
  if (refund.status !== 'COMPLETED' || refund.completedAt === null) {
    throw precondition('REFUND_NOT_REQUESTED');
  }
  if ([input.readByUserId, input.recordedByUserId].includes(input.confirmedByUserId)) {
    throw precondition('SECOND_PERSON_NEEDED');
  }
  const othersPaid = input.refunds.some((r) => r.id !== refund.id && r.status === 'COMPLETED');
  const stays = disputed || (payment.state === 'PARTIALLY_REFUNDED' && othersPaid);
  return Object.freeze({
    ...(stays ? keep(payment) : move(payment, operation)),
    completedAt: refund.completedAt,
  });
}

/**
 * A refund that Fixora never asked for (FIX-COM-005 box 4, test money): the provider's whole list shows it as
 * paid, one person asked for that list and another one confirms exactly this refund. It is recorded as given back,
 * so it counts against what can still be refunded. Together never more than was charged, and never the whole charge
 * in one step (OD-COM-003-01): then nothing is recorded and a person keeps the item. The caller proves the list
 * under the request's and the payment's lock.
 */
export function recordFoundRefund(
  payment: Payment,
  input: {
    readonly captures: readonly PaymentCapture[];
    readonly refunds: readonly Refund[];
    readonly amount: Money;
    readonly providerReference: string;
    readonly readByUserId: string;
    readonly confirmedByUserId: string;
    /** What was given back outside the provider (`outsideTotal`, G-COM-005-40): it counts against the charge too. */
    readonly outside: Money;
  },
): PaymentResult {
  const operation = 'recordFoundRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertOwnRows(input.captures, payment, operation, 'captures');
  assertOwnRows(input.refunds, payment, operation, 'refunds');
  assertMove(payment, operation);
  if (input.readByUserId === input.confirmedByUserId) throw precondition('SECOND_PERSON_NEEDED');
  const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
  if (input.refunds.some((r) => r.providerReference === input.providerReference)) {
    throw precondition('PROVIDER_REFERENCE_MISMATCH');
  }
  const paid = input.refunds.filter((r) => r.status === 'COMPLETED');
  const after = add(refundTotal(payment, paid), amount);
  const captured = capturedAmount(payment, input.captures);
  if (compare(add(after, input.outside), captured) > 0) {
    throw amountRefused('REFUND_EXCEEDS_REFUNDABLE');
  }
  const full = equals(after, captured);
  if (payment.state === 'CAPTURED' && full) throw precondition('FULL_REFUND_FROM_CAPTURED');
  return payment.state === 'PARTIALLY_REFUNDED' && !full ? keep(payment) : move(payment, operation);
}

/**
 * A confirmed provider fact on a requested refund. From `CAPTURED` the payment becomes
 * `PARTIALLY_REFUNDED`; from `PARTIALLY_REFUNDED` it becomes `REFUNDED` when the completed refunds
 * reach the captured amount, and otherwise does not move (the completion only). A `DISPUTED` payment whose
 * charge two people took into the record stays `DISPUTED` (G-COM-005-16). So does an ordinary one whose refund was
 * paid while the dispute was being reported (G-COM-002-26), but only when two people confirm it: a fact alone
 * never records a refund beside a dispute.
 *
 * `confirmedByTwo` (G-COM-005-17): one person asked the provider and another one confirms what it shows, so the
 * refund is recorded with that amount, also when it is not the one asked for. Never more than was charged.
 */
export function completeRefund(
  payment: Payment,
  input: {
    readonly captures: readonly PaymentCapture[];
    readonly refunds: readonly Refund[];
    readonly refundId: string;
    readonly fact: unknown;
    readonly askedUnder: string;
    readonly confirmer?: unknown;
    readonly confirmedByTwo?: boolean;
    readonly appliedAt: Date;
    /** Two people took the charge into the record, and it has no payout. */
    readonly recordedCharge?: boolean;
  },
): (PaymentResult & { readonly completion: RefundCompletion }) | AlreadyApplied {
  const operation = 'completeRefund';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertOwnRows(input.captures, payment, operation, 'captures');
    assertOwnRows(input.refunds, payment, operation, 'refunds');
    assertThat(isUuid(input.refundId), operation, 'refundId', 'a uuid');
    const appliedAt = appliedTime(input.appliedAt, operation);
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'REFUND', {
      confirmer: input.confirmer,
      payment,
      askedUnder: input.askedUnder,
    });
    const refund = input.refunds.find((r) => r.id === input.refundId);
    if (refund !== undefined) requireRecordedAsk(fact, refund.amount);
    if (
      refund?.status === 'COMPLETED' &&
      sameAsRecorded(
        { providerReference: refund.providerReference, amount: refundedAmount(refund) },
        fact,
        reportedAmount(fact),
      )
    ) {
      return ALREADY_APPLIED;
    }
    const byTwo = input.confirmedByTwo === true;
    const recordedCharge = input.recordedCharge === true;
    const disputed = payment.state === 'DISPUTED' && (recordedCharge || byTwo);
    if (!disputed) assertMove(payment, operation);
    if (refund === undefined) throw precondition('REFUND_UNKNOWN');
    if (refund.status !== 'REQUESTED') throw precondition('REFUND_NOT_REQUESTED');
    if (byTwo && input.confirmer === undefined) {
      throw new TypeError(`${operation}: two people confirm, so the second one is named`);
    }
    const refunded = byTwo
      ? requireAmount(reportedAmount(fact), payment.currency, operation, 'amount')
      : requireFactAmount(fact, refund.amount);
    // D-26: both times are Fixora's clock, so an earlier application is the caller's bug
    if (appliedAt.getTime() < refund.requestedAt.getTime()) {
      throw new TypeError(`${operation}: appliedAt must not be before the refund's requestedAt`);
    }
    // one refund at the provider is one refund here: another one of the payment already holds this one
    if (
      fact.providerReference !== null &&
      input.refunds.some(
        (r) => r.id !== refund.id && r.providerReference === fact.providerReference,
      )
    ) {
      throw precondition('PROVIDER_REFERENCE_MISMATCH');
    }
    const completedAfter = add(
      refundTotal(
        payment,
        input.refunds.filter((r) => r.status === 'COMPLETED'),
      ),
      refunded,
    );
    const captured = capturedAmount(payment, input.captures);
    if (byTwo && compare(completedAfter, captured) > 0) {
      throw amountRefused('REFUND_EXCEEDS_REFUNDABLE');
    }
    const full = equals(completedAfter, captured);
    const completion: RefundCompletion = Object.freeze({
      refundId: refund.id,
      completedAt: appliedAt,
      providerReference: fact.providerReference,
    });
    const { captures, refunds } = input;
    if (isWholeRefundOfCaptured(payment, { captures, refunds, amount: refunded, recordedCharge })) {
      throw precondition('FULL_REFUND_FROM_CAPTURED');
    }
    if (disputed || (payment.state === 'PARTIALLY_REFUNDED' && !full)) {
      return Object.freeze({ ...keep(payment), completion });
    }
    return Object.freeze({ ...move(payment, operation, fact), completion });
  });
}

// OpenDispute / ResolveDispute ------------------------------------------------------------------

/**
 * Decision D-10: the provider's dispute, from a confirmed provider fact, only on a `CAPTURED`
 * payment and never above the captured amount. A dispute already recorded with the same provider
 * reference and amount is already applied (m-2). Also on a `PARTIALLY_REFUNDED` one when two people took its
 * charge into the record (G-COM-005-16): the rest is still owed, so it must be known who decides about it.
 */
export function openDispute(
  payment: Payment,
  input: {
    readonly captures: readonly PaymentCapture[];
    readonly disputes: readonly Dispute[];
    readonly amount: Money;
    readonly providerReference: string;
    readonly fact: unknown;
    readonly confirmer?: unknown;
    readonly appliedAt: Date;
    /** Two people took the charge into the record, and it has no payout. */
    readonly recordedCharge?: boolean;
  },
): (PaymentResult & { readonly dispute: NewDispute }) | AlreadyApplied {
  const operation = 'openDispute';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertOwnRows(input.captures, payment, operation, 'captures');
    assertOwnRows(input.disputes, payment, operation, 'disputes');
    assertThat(
      isProviderReference(input.providerReference),
      operation,
      'providerReference',
      'an opaque provider reference',
    );
    const appliedAt = appliedTime(input.appliedAt, operation);
    const fact = requireFact(input.fact, 'CONFIRMED', operation, 'DISPUTE', {
      confirmer: input.confirmer,
      payment,
      // a dispute is the provider's own initiative: there is no ask to name
      askedUnder: undefined,
    });
    const reported = reportedAmount(fact);
    if (
      input.disputes.some(
        (d) =>
          d.providerReference === input.providerReference &&
          d.amount.currency === reported.currency &&
          equals(d.amount, reported),
      )
    ) {
      return ALREADY_APPLIED;
    }
    // G-COM-005-5: one more dispute of a payment already `DISPUTED` moves no state
    const further = (
      PAYMENT_CHILD_OPERATION_STATES.openFurtherDispute as readonly string[]
    ).includes(payment.state);
    if (!further) assertMove(payment, operation);
    if (payment.state === 'PARTIALLY_REFUNDED' && input.recordedCharge !== true) {
      throw new AppError(COMMERCE_INVALID_STATE_TRANSITION, {
        details: { aggregate: PAYMENT_MACHINE.aggregate, from: payment.state, operation },
      });
    }
    if (input.captures.length === 0) throw precondition('NO_CAPTURE');
    const amount = requireAmount(input.amount, payment.currency, operation, 'amount');
    if (compare(amount, capturedAmount(payment, input.captures)) > 0) {
      throw amountRefused('DISPUTE_EXCEEDS_CAPTURED');
    }
    const disputed = requireFactAmount(fact, amount);
    return Object.freeze({
      ...(further ? keep(payment) : move(payment, operation, fact)),
      dispute: Object.freeze({
        amount: disputed,
        providerReference: input.providerReference,
        openedAt: appliedAt,
      }),
    });
  });
}

/**
 * A provider fact resolves an open dispute. The payment stays `DISPUTED`: no arrow leaves it and the
 * outcome is counsel's and the founder's (OD-W6-13, OD-COM-003-03). A resolved dispute's resolution
 * repeated is already applied (m-2).
 */
export function resolveDispute(
  payment: Payment,
  input: {
    readonly disputes: readonly Dispute[];
    readonly disputeId: string;
    readonly fact: unknown;
    readonly confirmer?: unknown;
    readonly appliedAt: Date;
  },
): (PaymentResult & { readonly resolution: DisputeResolution }) | AlreadyApplied {
  const operation = 'resolveDispute';
  assertPayment(payment, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  return onProviderPath(() => {
    assertOwnRows(input.disputes, payment, operation, 'disputes');
    assertThat(isUuid(input.disputeId), operation, 'disputeId', 'a uuid');
    const appliedAt = appliedTime(input.appliedAt, operation);
    requireFact(input.fact, 'CONFIRMED', operation, 'DISPUTE', {
      confirmer: input.confirmer,
      payment,
      // a dispute is the provider's own initiative: there is no ask to name
      askedUnder: undefined,
    });
    const dispute = input.disputes.find((d) => d.id === input.disputeId);
    if (dispute?.status === 'RESOLVED') return ALREADY_APPLIED;
    requireState(payment.state, PAYMENT_CHILD_OPERATION_STATES.resolveDispute, operation);
    if (dispute === undefined) throw precondition('DISPUTE_UNKNOWN');
    // D-26: both times are Fixora's clock
    if (appliedAt.getTime() < dispute.openedAt.getTime()) {
      throw new TypeError(`${operation}: appliedAt must not be before the dispute's openedAt`);
    }
    return Object.freeze({
      ...keep(payment),
      resolution: Object.freeze({ disputeId: dispute.id, resolvedAt: appliedAt }),
    });
  });
}
