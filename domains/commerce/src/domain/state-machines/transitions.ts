import {
  PAYMENT_STATES,
  PAYOUT_STATES,
  type PaymentState,
  type PayoutState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-COM-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold each table EQUAL to the arrows of
 * Commerce specification section 5 (no edge added, none left out), to the plan, and to every state
 * pair. A pair the tables do not list is refused.
 *
 * Gaps the specification leaves open are NOT filled with a guess (plan section 7): there is no
 * `CAPTURED -> REFUNDED` arrow (OD-COM-003-01), and `AUTH_FAILED`, `REFUNDED`, `DISPUTED`, `PAID`
 * and `FAILED` have no exit (OD-COM-003-03).
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const PAYMENT_OPERATIONS = Object.freeze([
  'requestAuthorization',
  'confirmAuthorization',
  'failAuthorization',
  'endUntakenAuthorization',
  'requestCapture',
  'confirmCapture',
  'endUnchargedPayment',
  'completeRefund',
  'takeBackRefund',
  'recordFoundRefund',
  'openDispute',
  'requestAuthorizationRelease',
  'confirmAuthorizationRelease',
  'endRefusedRelease',
  'withdrawReleaseToHold',
  'withdrawReleaseToCharge',
  'confirmReportedCharge',
  'withdrawKeptHoldCharge',
] as const);
export type PaymentOperation = (typeof PAYMENT_OPERATIONS)[number];

export const PAYOUT_OPERATIONS = Object.freeze([
  'markPayoutEligible',
  'placePayoutHold',
  'requestPayoutRelease',
  'retryPayoutRelease',
  'confirmPayoutRelease',
  'failPayoutRelease',
  'confirmPayoutPaid',
  'failReleasedPayout',
  'failPaidPayout',
  'confirmFailedPayoutPaid',
] as const);
export type PayoutOperation = (typeof PAYOUT_OPERATIONS)[number];

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

export const PAYMENT_TRANSITIONS: readonly Transition<PaymentState, PaymentOperation>[] =
  Object.freeze([
    // the chain of specification section 5
    row('CREATED', 'requestAuthorization', 'AUTHORIZATION_PENDING'),
    row('AUTHORIZATION_PENDING', 'confirmAuthorization', 'AUTHORIZED'),
    row('AUTHORIZED', 'requestCapture', 'CAPTURE_PENDING'),
    row('CAPTURE_PENDING', 'confirmCapture', 'CAPTURED'),
    // G-COM-005-14: the hold is gone before it was charged, so nothing can be charged on it any more; as
    // after a hold that was never made, the homeowner enters a card again (a new payment, D-13)
    row('CAPTURE_PENDING', 'endUnchargedPayment', 'AUTH_FAILED'),
    // the same before a charge was asked for: two people ended a raise whose hold is gone (G-COM-002-16)
    row('AUTHORIZED', 'endUnchargedPayment', 'AUTH_FAILED'),
    // the branch under AUTHORIZATION_PENDING
    row('AUTHORIZATION_PENDING', 'failAuthorization', 'AUTH_FAILED'),
    // the same arrow, G-COM-002-2 (owner decision 2026-12-24): the provider clearly did not take the
    // request, so nothing is held and the homeowner may enter a card again (a new payment, D-13)
    row('AUTHORIZATION_PENDING', 'endUntakenAuthorization', 'AUTH_FAILED'),
    // the refund chain and the dispute branch from CAPTURED
    row('CAPTURED', 'completeRefund', 'PARTIALLY_REFUNDED'),
    row('PARTIALLY_REFUNDED', 'completeRefund', 'REFUNDED'),
    // G-COM-005-37: the refund failed at the provider after it was recorded, and two people took it back
    row('REFUNDED', 'takeBackRefund', 'PARTIALLY_REFUNDED'),
    row('PARTIALLY_REFUNDED', 'takeBackRefund', 'CAPTURED'),
    // a refund that Fixora never asked for, found in the provider's list by one person and confirmed by another
    row('CAPTURED', 'recordFoundRefund', 'PARTIALLY_REFUNDED'),
    row('PARTIALLY_REFUNDED', 'recordFoundRefund', 'REFUNDED'),
    row('CAPTURED', 'openDispute', 'DISPUTED'),
    // G-COM-005-16: only a charge that two people took into the record (`openDispute`, `recordedCharge`)
    row('PARTIALLY_REFUNDED', 'openDispute', 'DISPUTED'),
    // G-COM-004-1 step 3 (ADR-0023): the job ended before a charge, so the whole hold is freed. A charge
    // that was held back before it was sent leaves the payment in CAPTURE_PENDING with its hold
    row('AUTHORIZED', 'requestAuthorizationRelease', 'VOID_PENDING'),
    row('CAPTURE_PENDING', 'requestAuthorizationRelease', 'VOID_PENDING'),
    row('VOID_PENDING', 'confirmAuthorizationRelease', 'VOIDED'),
    // the same arrow: the provider refused the release, and a person confirms a read that shows the hold gone
    row('VOID_PENDING', 'endRefusedRelease', 'VOIDED'),
    // the way back, only while the request was never sent: the work was completed first, or the card may
    // have been charged. The payment stands again where it stood before the ask
    row('VOID_PENDING', 'withdrawReleaseToHold', 'AUTHORIZED'),
    row('VOID_PENDING', 'withdrawReleaseToCharge', 'CAPTURE_PENDING'),
    // FIX-COM-005 box 4: the provider answered the release with "it was charged", and a person confirms a
    // read that shows exactly the held amount as charged. The money was taken, so it can be given back
    row('VOID_PENDING', 'confirmReportedCharge', 'CAPTURED'),
    // the same for a kept hold that nobody asked to free: it was reported as charged, and two people found
    // that charge at the provider, for whatever amount
    row('AUTHORIZED', 'confirmReportedCharge', 'CAPTURED'),
    row('CAPTURE_PENDING', 'confirmReportedCharge', 'CAPTURED'),
    // G-COM-005-16: the same for a hold that Fixora never recorded, and for a payment that had ended. The money
    // was taken, so it is recorded and can be given back
    row('AUTHORIZATION_PENDING', 'confirmReportedCharge', 'CAPTURED'),
    row('AUTH_FAILED', 'confirmReportedCharge', 'CAPTURED'),
    // a decided charge of a kept hold that was never made: the work was completed first, or something came
    // in its way. The payment stands again where it stood, so the completed work is charged as usual
    row('CAPTURE_PENDING', 'withdrawKeptHoldCharge', 'AUTHORIZED'),
  ]);

export const PAYOUT_TRANSITIONS: readonly Transition<PayoutState, PayoutOperation>[] =
  Object.freeze([
    row('NOT_ELIGIBLE', 'markPayoutEligible', 'ELIGIBLE'),
    row('ELIGIBLE', 'placePayoutHold', 'HOLD'),
    row('HOLD', 'requestPayoutRelease', 'RELEASE_PENDING'),
    row('RELEASE_PENDING', 'confirmPayoutRelease', 'RELEASED'),
    row('RELEASED', 'confirmPayoutPaid', 'PAID'),
    // the branch under RELEASE_PENDING
    row('RELEASE_PENDING', 'failPayoutRelease', 'FAILED'),
    // owner decision 2026-12-02 (OD-COM-003-03, the failed payout): the provider reports that a
    // released payout failed, and a staff member asks again
    row('RELEASED', 'failReleasedPayout', 'FAILED'),
    row('FAILED', 'retryPayoutRelease', 'RELEASE_PENDING'),
    // FIX-COM-005 box 4 (G-COM-005-26, G-COM-005-19): the provider's own record, read by one staff member
    // and confirmed by another, shows that a payout recorded as paid failed, or the other way round. No
    // report does this by itself, and nothing is sent
    row('PAID', 'failPaidPayout', 'FAILED'),
    row('FAILED', 'confirmFailedPayoutPaid', 'PAID'),
  ]);

/**
 * The section 7 commands whose handler runs each operation (plan section 3, column 4; outline A-2).
 * A provider-backed move has three: the webhook (`RecordProviderEvent`), the command whose own
 * provider call answered, and a reconciliation (`ReconcilePayment`).
 */
export const PAYMENT_ENTRY_POINTS = Object.freeze({
  requestAuthorization: Object.freeze(['AuthorizePayment']),
  confirmAuthorization: Object.freeze([
    'RecordProviderEvent',
    'AuthorizePayment',
    'ReconcilePayment',
  ]),
  failAuthorization: Object.freeze(['RecordProviderEvent', 'AuthorizePayment', 'ReconcilePayment']),
  endUntakenAuthorization: Object.freeze(['AuthorizePayment', 'ReconcilePayment']),
  requestCapture: Object.freeze(['CapturePayment', 'ConfirmKeptHoldCharge']),
  confirmCapture: Object.freeze(['RecordProviderEvent', 'CapturePayment', 'ReconcilePayment']),
  endUnchargedPayment: Object.freeze(['ReconcilePayment', 'ResolveReconciliationItem']),
  completeRefund: Object.freeze(['RecordProviderEvent', 'RefundPayment', 'ReconcilePayment']),
  takeBackRefund: Object.freeze(['ReconcilePayment']),
  recordFoundRefund: Object.freeze(['ReconcilePayment']),
  openDispute: Object.freeze(['RecordProviderEvent', 'OpenDispute', 'ReconcilePayment']),
  requestAuthorizationRelease: Object.freeze(['ReleaseAuthorization', 'FreeKeptHold']),
  confirmAuthorizationRelease: Object.freeze([
    'RecordProviderEvent',
    'ReleaseAuthorization',
    'ReconcilePayment',
  ]),
  endRefusedRelease: Object.freeze(['ReconcilePayment']),
  withdrawReleaseToHold: Object.freeze(['ReleaseAuthorization', 'ReconcilePayment']),
  withdrawReleaseToCharge: Object.freeze(['ReleaseAuthorization', 'ReconcilePayment']),
  confirmReportedCharge: Object.freeze(['ReconcilePayment']),
  withdrawKeptHoldCharge: Object.freeze(['ConfirmKeptHoldCharge', 'ReconcilePayment']),
} satisfies Readonly<Record<PaymentOperation, readonly string[]>>);

export const PAYOUT_ENTRY_POINTS = Object.freeze({
  markPayoutEligible: Object.freeze(['EvaluatePayoutEligibility']),
  placePayoutHold: Object.freeze(['PlacePayoutHold', 'EvaluatePayoutEligibility']),
  requestPayoutRelease: Object.freeze(['ReleasePayout']),
  retryPayoutRelease: Object.freeze(['RetryFailedPayout']),
  confirmPayoutRelease: Object.freeze(['RecordPayoutStatus', 'ReleasePayout', 'ReconcilePayment']),
  failPayoutRelease: Object.freeze(['RecordPayoutStatus', 'ReleasePayout', 'ReconcilePayment']),
  confirmPayoutPaid: Object.freeze(['RecordPayoutStatus', 'ReconcilePayment']),
  failReleasedPayout: Object.freeze(['RecordPayoutStatus', 'ReconcilePayment']),
  failPaidPayout: Object.freeze(['ReconcilePayment']),
  confirmFailedPayoutPaid: Object.freeze(['ReconcilePayment']),
} satisfies Readonly<Record<PayoutOperation, readonly string[]>>);

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: string;
  readonly states: readonly State[];
  /** The state a new row starts in; no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
}

export const PAYMENT_MACHINE: MachineDefinition<PaymentState, PaymentOperation> = Object.freeze({
  aggregate: 'Payment',
  states: PAYMENT_STATES,
  initial: 'CREATED',
  // `AUTH_FAILED` ends a payment too, but for the one arrow of a charge that was made after all (G-COM-005-16), and
  // `REFUNDED` but for a refund that failed later (G-COM-005-37)
  terminal: Object.freeze(['DISPUTED', 'VOIDED'] as const),
  transitions: PAYMENT_TRANSITIONS,
});

export const PAYOUT_MACHINE: MachineDefinition<PayoutState, PayoutOperation> = Object.freeze({
  aggregate: 'Payout',
  states: PAYOUT_STATES,
  initial: 'NOT_ELIGIBLE',
  terminal: Object.freeze([] as const),
  transitions: PAYOUT_TRANSITIONS,
});

export const MACHINES = Object.freeze([PAYMENT_MACHINE, PAYOUT_MACHINE] as const);

/** The one target of a (state, operation) pair, or `undefined` when the table has no such row. */
export function targetOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State | undefined {
  return machine.transitions.find((t) => t.from === from && t.operation === operation)?.to;
}

/** True when some operation moves `from` to `to` directly. */
export function isLegalMove<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  to: State,
): boolean {
  return machine.transitions.some((t) => t.from === from && t.to === to);
}

/**
 * The payment states in which each operation that moves no state may run (plan section 3). A raised
 * hold, or a new one in place of it, only while the payment is authorized (D-7; ADR-0023 RH-11); a refund request only once captured (D-9); a
 * refund completion that leaves the payment partially refunded (D-9); a dispute resolution, and one
 * more dispute of the same payment (G-COM-005-5), only on a disputed payment (D-10); a second try of
 * a declined charge only while the capture is pending, and a declined refund sent again where a refund
 * may be asked (OD-COM-003-03, adopted by the lead for test money); a refund that was never sent withdrawn
 * in every state a refund can be left waiting in (G-COM-005-13); the decided charge of a kept hold after an
 * earlier charge that took nothing (FIX-COM-005 box 4; before one it is the arrow `requestCapture`).
 *
 * Not in this list, because it is no rule of the state alone: a refund of a `DISPUTED` payment whose charge two
 * people took into the record, once every dispute of it has ended (`PrepareRefundInput.returned`; G-COM-005-16),
 * and the record of a refund, or that it failed afterwards, that two people confirm on any `DISPUTED` payment
 * (`completeRefund`, `takeBackRefund`; G-COM-002-26).
 */
export const PAYMENT_CHILD_OPERATION_STATES = Object.freeze({
  prepareAuthorizationAdjustment: Object.freeze(['AUTHORIZED'] as const),
  confirmAuthorizationAdjustment: Object.freeze(['AUTHORIZED'] as const),
  prepareAuthorizationReplacement: Object.freeze(['AUTHORIZED'] as const),
  confirmAuthorizationReplacement: Object.freeze(['AUTHORIZED'] as const),
  prepareRefund: Object.freeze(['CAPTURED', 'PARTIALLY_REFUNDED'] as const),
  openFurtherDispute: Object.freeze(['DISPUTED'] as const),
  resolveDispute: Object.freeze(['DISPUTED'] as const),
  retryDeclinedCapture: Object.freeze(['CAPTURE_PENDING'] as const),
  requestKeptHoldCharge: Object.freeze(['CAPTURE_PENDING'] as const),
  retryDeclinedRefund: Object.freeze(['CAPTURED', 'PARTIALLY_REFUNDED'] as const),
  giveBackOutside: Object.freeze(['CAPTURED', 'PARTIALLY_REFUNDED'] as const),
  withdrawUnsentRefund: Object.freeze([
    'CAPTURED',
    'PARTIALLY_REFUNDED',
    'REFUNDED',
    'DISPUTED',
  ] as const),
} satisfies Readonly<Record<string, readonly PaymentState[]>>);
export type PaymentChildOperation = keyof typeof PAYMENT_CHILD_OPERATION_STATES;

/**
 * Decision D-13: the states a payment of a work order may end in for a new payment of the same work
 * order to be created. Only a declined authorization: `AUTH_FAILED` holds no card, so a new card is a
 * new payment. After a capture, refund or dispute no second payment is decided, and the work order of a
 * released hold has ended (ADR-0023).
 */
export const PAYMENT_STATES_ALLOWING_ANOTHER = Object.freeze(['AUTH_FAILED'] as const);
