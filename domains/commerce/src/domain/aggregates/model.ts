import type { CurrencyCode, Money, Rate } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import type { EventOrder } from '@fixora/platform-payments';

import type {
  DisputeCheckFinding,
  DisputeOutcome,
  DisputeStatus,
  OperationAggregate,
  PaymentState,
  PayoutState,
  ReconciliationItemStatus,
  RefundStatus,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Commerce (FIX-COM-001 decisions D-1 to D-16).
 * Domain-private: `contracts/public.ts` exports vocabularies only. Every repository method takes
 * the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The repositories
 * write no audit row and no event, evaluate no policy and decide no state move: commands do
 * (FIX-COM-002, FIX-COM-003, FIX-COM-004). A root save is a compare-and-set on `version`, and EVERY
 * child write compares and bumps its root's version in the same transaction, so it is written only
 * under the version the command read (FIX-SVC-001 review M2, applied from the start).
 *
 * Every amount is a `Money` of `@fixora/money` (ADR-0018 M-1): read from the database as text and
 * built with `BigInt` (M-8), written as `bigint`. Ids of other domains (work order, scope version,
 * user, organization) are opaque lower-case uuids: no repository reads another schema. Provider
 * identifiers are opaque strings (Constitution section 14 rule 3); no provider is chosen (OD-W6-17).
 */

/** What a child write returns: the row and the root version it bumped to. */
export type UnderVersion<K extends string, T> = Readonly<Record<K, T>> & {
  readonly rootVersion: number;
};

// payment aggregate: the root -------------------------------------------------------------------

export interface Payment {
  readonly id: string;
  readonly workOrderId: string;
  readonly payerUserId: string;
  /** The contractor company (FD-11). */
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly providerPaymentReference: string | null;
  /** The one currency of every amount of this payment (M-5). */
  readonly currency: CurrencyCode;
  readonly state: PaymentState;
  readonly stateChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /**
   * It had ended and was found charged while another payment of the job stands (G-COM-005-16): it can only be
   * refunded or disputed, and all of it is given back.
   */
  readonly besideLive: boolean;
}

export interface NewPayment {
  readonly id?: string;
  readonly workOrderId: string;
  readonly payerUserId: string;
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly currency: string;
}

/**
 * A save compares `version` and bumps it. The state moves (which moves are legal is FIX-COM-003's);
 * the provider's reference may be written once (omitted leaves it as it is). Since FIX-COM-003
 * (D-21) only a change an operation minted is saved, and only onto a row still in `from`.
 */
export interface PaymentChange {
  readonly id: string;
  readonly version: number;
  /** The state the change was computed from: the save applies it only to a row in this state. */
  readonly from: PaymentState;
  readonly state: PaymentState;
  readonly providerPaymentReference?: string;
  /** Set once: `Payment.besideLive`. */
  readonly besideLive?: true;
}

// payment aggregate: the children ---------------------------------------------------------------

/**
 * A hold the provider confirmed for the approved price of a scope version (OD-W6-04 option A: the
 * homeowner approves that exact price); a raised hold is the next numbered row (append only, D-7).
 */
export interface PaymentAuthorization {
  readonly id: string;
  readonly paymentId: string;
  readonly sequenceNumber: number;
  readonly scopeVersionId: string;
  /** The approved price of that scope version, held in full. */
  readonly amount: Money;
  readonly providerReference: string | null;
  readonly authorizedAt: Date;
  readonly createdAt: Date;
  /**
   * G-COM-006-1: until when the provider keeps this hold, as its own record last said; `null` while Fixora has not
   * read it, or when it does not say so. The rows of a hold that was raised all carry it: it is the same hold.
   */
  readonly holdEndsAt: Date | null;
  /** Whether the provider's record showed that this hold ended without a charge. */
  readonly holdEnded: boolean;
  /** The newest look that showed this hold as charged, by its order; `null` when none did. */
  readonly holdChargedOrder: EventOrder | null;
}

export interface NewPaymentAuthorization {
  readonly scopeVersionId: string;
  /** Positive, in the payment's currency (the database refuses another). */
  readonly amount: Money;
  readonly providerReference?: string | null;
  readonly authorizedAt: Date;
}

export interface PaymentCapture {
  readonly id: string;
  readonly paymentId: string;
  readonly amount: Money;
  readonly providerReference: string | null;
  readonly capturedAt: Date;
  readonly createdAt: Date;
}

export interface NewPaymentCapture {
  readonly amount: Money;
  readonly providerReference?: string | null;
  readonly capturedAt: Date;
}

/**
 * Fixora's fee on one capture (D-9): the approved price of a named scope version times the rate,
 * rounded down (ADR-0018 M-12).
 */
export interface PlatformFee {
  readonly id: string;
  readonly paymentId: string;
  readonly paymentCaptureId: string;
  readonly paymentAuthorizationId: string;
  readonly scopeVersionId: string;
  /** The approved price (M-12's "price"). */
  readonly basis: Money;
  readonly rate: Rate;
  readonly amount: Money;
  readonly policyName: string;
  readonly policyVersion: number;
  readonly computedAt: Date;
  readonly createdAt: Date;
}

/** The contractor company's share of one capture: exactly the rest after the fee (D-6, D-9). */
export interface PayeeAmount {
  readonly id: string;
  readonly paymentId: string;
  readonly paymentCaptureId: string;
  readonly platformFeeId: string;
  readonly payeeOrganizationId: string;
  readonly basis: Money;
  readonly platformFee: Money;
  readonly amount: Money;
  readonly createdAt: Date;
}

export interface FeeSplitRecord {
  readonly platformFee: PlatformFee;
  readonly payeeAmount: PayeeAmount;
}

/**
 * The split of one capture, computed once at write by `@fixora/money` `splitFee` from the approved
 * price of a named scope version and the rate of the named policy version (ADR-0018 M-12). The
 * database holds the basis equal to the price the authorization of that scope version holds, the
 * capture equal to it too (the interim rule of OD-COM-001-01) and the parts to the round-down rule.
 * With no active fee policy there is no split (OD-W6-05): FIX-COM-002 fails closed before this.
 */
export interface NewFeeSplit {
  readonly paymentCaptureId: string;
  readonly paymentAuthorizationId: string;
  readonly scopeVersionId: string;
  /** The approved price of that scope version. */
  readonly basis: Money;
  readonly rate: Rate;
  readonly policyName: string;
  readonly policyVersion: number;
  readonly computedAt: Date;
  /** A decided charge of a kept hold: the basis is the amount decided, not the approved price. */
  readonly keptHoldDecisionId?: string | null;
}

/**
 * The card processing fee the provider charged on one capture, which the contractor absorbs out of
 * its share (founder round 18, OD-W6-05; decision D-29). Its amount is the provider's, learned
 * through the port (FIX-COM-006); nothing here computes it.
 */
export interface ProcessingFee {
  readonly id: string;
  readonly paymentId: string;
  readonly paymentCaptureId: string;
  readonly amount: Money;
  readonly providerReference: string | null;
  readonly recordedAt: Date;
  readonly createdAt: Date;
}

export interface NewProcessingFee {
  readonly paymentCaptureId: string;
  /** Zero or more, in the payment's currency. */
  readonly amount: Money;
  readonly providerReference?: string | null;
  readonly recordedAt: Date;
}

export interface Refund {
  readonly id: string;
  readonly paymentId: string;
  /** What was asked for. What the refund counts for is `refundedAmount`. */
  readonly amount: Money;
  /** What the provider gave back, once two people confirmed it (G-COM-005-17); else `null`. */
  readonly confirmedAmount: Money | null;
  readonly status: RefundStatus;
  readonly providerReference: string | null;
  readonly requestedAt: Date;
  /**
   * When it was asked for, and when it was paid or failed, among everything that is counted (G-COM-005-49). Each is
   * left out of a row that was written before that was numbered: then only its time is known.
   */
  readonly requestedOrder?: EventOrder;
  readonly endedOrder?: EventOrder;
  readonly completedAt: Date | null;
  /** When two people last took its completion back (G-COM-005-37); left out when they never did. */
  readonly takenBackAt?: Date;
  /** The same as a number; left out as above. */
  readonly takenBackOrder?: EventOrder;
  /** Two people recorded it from the provider's list: Fixora never asked for it. Left out for every other one. */
  readonly isFound?: true;
  /** When that record was made, among everything that is counted (G-COM-005-39); only beside `isFound`. */
  readonly recordedOrder?: EventOrder;
  /**
   * It was recorded from the provider's list, and taken back since (G-COM-005-42): `FAILED` for good, with no
   * request that could be sent again. Left out for every other one.
   */
  readonly isTakenOut?: true;
  /** Money of it that was given back another way (G-COM-005-40), oldest first; left out when there is none. */
  readonly outside?: readonly RefundOutsideRecord[];
  /** Set exactly while `FAILED` (FIX-COM-005): the provider declined it and another replaced it. */
  readonly failedAt: Date | null;
  /** The failed refund this one was asked in place of. */
  readonly replacesRefundId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * Money of a refund that the provider did not pay out and that staff gave back another way (G-COM-005-40). One
 * staff member writes it down; it counts only once another one confirmed exactly this record. A wrong one is
 * withdrawn instead. It is decided once.
 */
export interface RefundOutsideRecord {
  readonly id: string;
  readonly amount: Money;
  /** The day the customer got it, `YYYY-MM-DD`. */
  readonly givenBackOn: string;
  /** What staff find that payment by. CONFIDENTIAL: for staff only, never logged. */
  readonly reference: string;
  readonly proposedByUserId: string;
  readonly proposedAt: Date;
  readonly confirmedByUserId: string | null;
  readonly confirmedAt: Date | null;
  /** When that was, among everything that is counted; left out of one that has only its time. */
  readonly confirmedOrder?: EventOrder;
  readonly withdrawnByUserId: string | null;
  readonly withdrawnAt: Date | null;
}

export type NewRefundOutsideRecord = Omit<
  RefundOutsideRecord,
  'confirmedByUserId' | 'confirmedAt' | 'confirmedOrder' | 'withdrawnByUserId' | 'withdrawnAt'
> & { readonly refundId: string };

export interface RefundOutsideDecision {
  readonly recordId: string;
  readonly refundId: string;
  readonly proposedByUserId: string;
  readonly outcome: 'CONFIRMED' | 'WITHDRAWN';
  readonly decidedByUserId: string;
  readonly decidedAt: Date;
}

export interface NewRefund {
  readonly id?: string;
  readonly amount: Money;
  readonly providerReference?: string | null;
  readonly requestedAt: Date;
  readonly replacesRefundId?: string | null;
}

export interface RefundFailure {
  readonly refundId: string;
  readonly failedAt: Date;
}

export interface RefundCompletion {
  readonly refundId: string;
  readonly completedAt: Date;
  /** Written once: omitted (or null) leaves the stored reference as it is. */
  readonly providerReference?: string | null;
}

/** Two people settled what a refund really gave back: one asked the provider, another one confirmed it. */
export interface RefundConfirmation {
  readonly refundId: string;
  readonly providerReadId: string;
  readonly readByUserId: string;
  readonly confirmedByUserId: string;
  readonly amount: Money;
}

/**
 * Two people took back the record of a refund that failed at the provider after it was recorded as paid
 * (G-COM-005-37): one asked the provider, another one confirmed it.
 */
export interface RefundTakeBack {
  readonly refundId: string;
  readonly operationId: string;
  readonly providerReadId: string;
  readonly readByUserId: string;
  readonly confirmedByUserId: string;
  /** The completion that is taken back. */
  readonly completedAt: Date;
  /** Since when it is owed again, by the clock of `Refund.requestedAt`. */
  readonly takenBackAt: Date;
  /** When the provider was asked: what it reported before says no longer that the refund was paid. */
  readonly readAt: Date;
  readonly readOrder: EventOrder;
}

/** One paid refund in the provider's list that no request of Fixora is known for (migration `0190`). */
export interface FoundRefund {
  readonly id: string;
  /** The request that was asked about when the list was read. */
  readonly operationId: string;
  readonly providerReference: string;
  readonly amount: Money;
  readonly readByUserId: string;
  /** Fixora's time (database clock) just before the provider was asked. */
  readonly startedAt: Date;
  readonly startedOrder: EventOrder;
}

/** A refund that two people recorded from a `FoundRefund`: it has no request of Fixora. */
export interface RecordedFoundRefund {
  readonly refundId: string;
  readonly paymentId: string;
  readonly providerReference: string;
  /** The request that was asked about when it was found. */
  readonly operationId: string;
  /** When the look that found it began: that look showed it as paid. */
  readonly startedOrder: EventOrder;
  /** When the newest look was kept that did not show it as paid; `null` when none was. */
  readonly notShownPaidOrder: EventOrder | null;
}

/** One whose record was taken back, and of which the last word is that it was paid once more, or is on its way. */
export interface PaidOnceMore {
  readonly refundId: string;
  readonly providerReference: string;
  /** The request that was asked about when the refund was found: its alert is under that one. */
  readonly operationId: string;
}

/** The newest look at the provider's list shows a refund recorded that way as failed (migration `0193`). */
export interface FailedFoundLook {
  readonly id: string;
  readonly refundId: string;
  /** The request that was asked about when the list was read. */
  readonly operationId: string;
  readonly providerReference: string;
  readonly readByUserId: string;
  /** Who confirmed the record that is to be taken back. */
  readonly recordedByUserId: string;
  /** Fixora's time (database clock) just before the provider was asked. */
  readonly startedAt: Date;
  readonly startedOrder: EventOrder;
}

/** Somebody else than whoever looked or recorded it took such a record back. */
export interface FoundRefundTakeBack {
  readonly look: FailedFoundLook;
  readonly confirmedByUserId: string;
  readonly completedAt: Date;
  readonly takenBackAt: Date;
}

/** Two people recorded a refund that Fixora never asked for: one asked the provider, another one confirmed it. */
export interface FoundRefundRecord {
  readonly refundId: string;
  readonly found: FoundRefund;
  readonly confirmedByUserId: string;
  readonly recordedAt: Date;
}

export interface Dispute {
  readonly id: string;
  readonly paymentId: string;
  readonly amount: Money;
  /** The payment's provider key (held equal by the database). */
  readonly provider: string;
  readonly providerReference: string;
  readonly status: DisputeStatus;
  /** FIX-COM-002 Part 12: the provider's outcome, written once with the resolution. */
  readonly outcome: DisputeOutcome | null;
  readonly openedAt: Date;
  readonly resolvedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * One report of a dispute Fixora holds for a payment (the ended-dispute amendment of 2026-12-24):
 * joined by the payment, by the charge one of its captures holds, or by its dispute's reference.
 */
export interface DisputeReport {
  /** Commerce's id of the recorded provider event. */
  readonly id: string;
  /** `null` on a row written before the stage was kept (migration 0149). */
  readonly stage: ProviderDisputeStage | null;
  readonly providerReference: string | null;
  /** The amount the report names; `null` when it named none. */
  readonly amount: Money | null;
  /** The provider's own time. */
  readonly occurredAt: Date;
  /** Applied to a dispute, or kept as a report about one; not refused, waiting or given up. */
  readonly recorded: boolean;
  /** Whether the provider confirmed it: one that it does not confirm tells of no dispute. */
  readonly confirmed: boolean;
  /** Whether an item about it is still `OPEN`. */
  readonly itemOpen: boolean;
  /** Fixora's time (database clock) when the report was received. */
  readonly receivedAt: Date;
}

/** What the provider showed when a staff member asked for every dispute of a payment (G-COM-005-5). */
export interface DisputeCheck {
  readonly finding: DisputeCheckFinding;
  /** Fixora's time (database clock) just before the provider was asked. */
  readonly startedAt: Date;
  /** The dispute reports from before that time which were known when the finding was made. */
  readonly knownReports: number;
  /**
   * What the bank gave back in all, when the provider showed exactly the known disputes and every one ended
   * (G-COM-005-16), or no dispute at all of an ordinary payment (G-COM-005-34); `null` otherwise.
   */
  readonly returned: Money | null;
  /**
   * The most the bank can have given back in all, when the provider's list lacks a dispute that Fixora knows
   * (G-COM-005-34 (b)); `null` otherwise, and when the reports do not name the amounts.
   */
  readonly most: Money | null;
}

export interface NewDisputeCheck extends DisputeCheck {
  /** The order of `startedAt` (G-COM-005-39): it says which check of the payment is the latest. */
  readonly startedOrder: EventOrder;
  readonly paymentId: string;
  readonly askedByUserId: string;
}

/**
 * What the provider showed when a staff member asked about a refund that did not go through, and for every
 * refund of its payment (G-COM-005-13; migration `0172`).
 */
export interface RefundCheck {
  /** That refund was not paid, and the provider keeps no paid or pending one Fixora did not record. */
  readonly clear: boolean;
  readonly refundsShown: RefundsShown;
  /** Fixora's time (database clock) just before the provider was asked. */
  readonly startedAt: Date;
  /**
   * What came first, whatever the clock says (G-COM-005-39). `null`: the version before the counter kept it during a
   * deploy, so nobody knows. Then it proves nothing, and what it shows against the records still counts.
   */
  readonly startedOrder: EventOrder | null;
  /** Fixora's time (database clock) when the answer was kept. */
  readonly keptAt: Date;
  readonly keptOrder: EventOrder;
  readonly readByUserId: string;
  readonly operationId: string;
}

/**
 * The provider's list of refunds beside Fixora's records, without the refund the read itself found:
 * `DIFFERENT`: a paid or pending one Fixora did not record, or a recorded one that is not there as recorded.
 * `NOT_WHOLE`: the list proves nothing.
 */
export type RefundsShown = 'AS_RECORDED' | 'DIFFERENT' | 'NOT_WHOLE';

export interface NewRefundCheck extends Omit<RefundCheck, 'keptAt' | 'keptOrder' | 'startedOrder'> {
  readonly startedOrder: EventOrder;
  /** `null`: only the list was read, for a refund that is recorded as paid. */
  readonly providerReadId: string | null;
  readonly paymentId: string;
  /** The paid refunds of a list that did not agree and that no request of Fixora is known for. */
  readonly found: readonly Pick<FoundRefund, 'providerReference' | 'amount'>[];
  /** The refunds recorded from such a list that this one does not show as paid. */
  readonly notShownPaid: readonly {
    readonly refundId: string;
    readonly shown: 'FAILED' | 'MISSING' | 'OTHERWISE';
  }[];
  /** Those whose record was taken back since and that this list shows as paid, or on its way, once more. */
  readonly paidOnceMore: readonly string[];
  /** What the provider said about Fixora's fee beside the list; `null`: it did not say it. */
  readonly platformFee: { readonly taken: Money; readonly returned: Money } | null;
}

/**
 * Fixora's fee of one charge as the provider last showed it to a staff member (G-COM-005-41). A refund that
 * fails later does not have to bring back the share it returned. Fixora only shows it, and never works it out.
 */
export interface PlatformFeeReading {
  readonly taken: Money;
  readonly returned: Money;
  /** Fixora's time (database clock) just before the provider was asked. */
  readonly readAt: Date;
}

/**
 * What the provider showed when a staff member asked whether a request with an unknown outcome ever arrived
 * (G-COM-002-16; migration `0173`).
 */
export interface NotTakenCheck {
  readonly id: string;
  /** The provider's own record shows that this request never arrived. */
  readonly nothingTaken: boolean;
  /**
   * The hold of the raise is gone at the provider and was never charged, or every hold that a first request can
   * have made (G-COM-005-15), or the one that a lost request for a hold made (G-COM-005-46). Nothing can be charged on it any more, whether or not the request arrived.
   */
  readonly holdGone: boolean;
  /** Fixora's time (database clock) just before the provider was asked. */
  readonly startedAt: Date;
  /** What came first, whatever the clock says (G-COM-005-39). */
  readonly startedOrder: EventOrder;
  readonly readByUserId: string;
  /**
   * The holds of a first request that the homeowner's list showed, gone or not (G-COM-005-15), or the one hold
   * of a lost request that was shown as gone (G-COM-005-46).
   * Empty for every other read.
   */
  readonly shownHolds: readonly string[];
}

export interface NewNotTakenCheck extends NotTakenCheck {
  readonly paymentId: string;
  readonly operationId: string;
}

export interface NewDispute {
  readonly id?: string;
  readonly amount: Money;
  readonly providerReference: string;
  readonly openedAt: Date;
}

export interface DisputeResolution {
  readonly disputeId: string;
  readonly resolvedAt: Date;
  /** FIX-COM-002 Part 12: the provider's outcome; omitted (or null) records none. */
  readonly outcome?: DisputeOutcome | null;
}

/**
 * Every child write takes the payment, the version the caller read and the child, compares and
 * bumps the payment version, then writes; a stale version is `VERSION_CONFLICT` and writes nothing,
 * an unknown payment `COMMERCE_PAYMENT_NOT_FOUND` (decision D-2).
 */
export interface PaymentRepository {
  createPayment(tx: Transaction, input: NewPayment): Promise<Payment>;
  loadPayment(tx: Transaction, id: string): Promise<Payment | undefined>;
  listPaymentsForWorkOrder(tx: Transaction, workOrderId: string): Promise<readonly Payment[]>;
  /**
   * G-COM-004-1 step 3: the payments at `provider` that hold money and were not charged (`AUTHORIZED`,
   * `CAPTURE_PENDING`), oldest first, at most `limit` (1 to 1000), after `afterPaymentId`.
   */
  listHeldPayments(
    tx: Transaction,
    input: { readonly provider: string; readonly limit: number; readonly afterPaymentId?: string },
  ): Promise<readonly Payment[]>;
  /**
   * G-COM-002-27: the ordinary charges at `provider` that were not given back by refunds, for a job whose
   * completion Commerce has not heard of and that no open `CHARGED_JOB_ENDED` item names, oldest first, at
   * most `limit` (1 to 1000), after `afterPaymentId`. Not one that two people decided or recorded.
   */
  listChargesWithoutCompletion(
    tx: Transaction,
    input: { readonly provider: string; readonly limit: number; readonly afterPaymentId?: string },
  ): Promise<readonly Payment[]>;
  savePayment(tx: Transaction, next: PaymentChange): Promise<Payment>;

  /** Appends the next numbered authorization (two writers cannot both make number n). */
  appendAuthorization(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewPaymentAuthorization,
  ): Promise<UnderVersion<'authorization', PaymentAuthorization>>;
  listAuthorizations(tx: Transaction, paymentId: string): Promise<readonly PaymentAuthorization[]>;

  recordCapture(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewPaymentCapture,
  ): Promise<UnderVersion<'capture', PaymentCapture>>;
  listCaptures(tx: Transaction, paymentId: string): Promise<readonly PaymentCapture[]>;

  /** A second split of the same capture is `COMMERCE_WRITE_CONFLICT`. */
  recordFeeSplit(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewFeeSplit,
  ): Promise<UnderVersion<'split', FeeSplitRecord>>;
  listFeeSplits(tx: Transaction, paymentId: string): Promise<readonly FeeSplitRecord[]>;

  /** A second processing fee for the same capture is `COMMERCE_WRITE_CONFLICT`. */
  recordProcessingFee(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewProcessingFee,
  ): Promise<UnderVersion<'processingFee', ProcessingFee>>;
  listProcessingFees(tx: Transaction, paymentId: string): Promise<readonly ProcessingFee[]>;
  /**
   * G-COM-002-6: the captures of one provider that carry a provider reference and no processing
   * fee yet, and whose payment holds no `PAYOUT_NOT_CREATED` item (a person has it). Oldest first.
   */
  listCapturesAwaitingProcessingFee(
    tx: Transaction,
    input: { readonly provider: string; readonly limit: number },
  ): Promise<readonly PaymentCapture[]>;
  /**
   * G-COM-005-9, rule E: the captures without a processing fee whose payment holds a
   * `PAYOUT_NOT_CREATED` item, open or closed, and none that shows a difference: only their fee could
   * not be read. By id, after `afterId`.
   */
  listCapturesWithUnreadableFee(
    tx: Transaction,
    input: { readonly provider: string; readonly afterId?: string; readonly limit: number },
  ): Promise<readonly PaymentCapture[]>;

  requestRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewRefund,
  ): Promise<UnderVersion<'refund', Refund>>;
  /** A refund of another payment is `COMMERCE_REFUND_NOT_FOUND`; a completed one conflicts. */
  completeRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: RefundCompletion,
  ): Promise<UnderVersion<'refund', Refund>>;
  /** Before `completeRefund`, in the same transaction. The database refuses one person for both. */
  recordRefundConfirmation(
    tx: Transaction,
    paymentId: string,
    input: RefundConfirmation,
  ): Promise<void>;
  /** G-COM-005-37: a completed refund that failed afterwards is `REQUESTED` again, by two people only. */
  takeBackRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: RefundTakeBack,
  ): Promise<UnderVersion<'refund', Refund>>;
  /** A refund that Fixora never asked for is `COMPLETED` from the start, by two people only. */
  recordFoundRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: FoundRefundRecord,
  ): Promise<UnderVersion<'refund', Refund>>;
  /** G-COM-005-42: such a refund failed afterwards and is `FAILED` for good. The database refuses a wrong person. */
  takeBackFoundRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: FoundRefundTakeBack,
  ): Promise<UnderVersion<'refund', Refund>>;
  /** G-COM-005-40: one person writes down that money was given back outside the provider. It counts for nothing yet. */
  recordRefundOutside(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewRefundOutsideRecord,
  ): Promise<number>;
  /**
   * Another person confirms it, or somebody withdraws it. The database refuses a second decision, a confirmation by
   * whoever wrote it down, and one of more than the refund.
   */
  decideRefundOutside(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: RefundOutsideDecision,
  ): Promise<number>;
  /** FIX-COM-005: a requested refund the provider declined, in the transaction that replaces it. */
  failRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: RefundFailure,
  ): Promise<UnderVersion<'refund', Refund>>;
  /** FIX-COM-005: a failed refund that something says was paid is `REQUESTED` again. */
  reopenRefund(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: { readonly refundId: string },
  ): Promise<UnderVersion<'refund', Refund>>;
  listRefunds(tx: Transaction, paymentId: string): Promise<readonly Refund[]>;

  /** The same provider dispute twice is `COMMERCE_WRITE_CONFLICT`. */
  openDispute(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: NewDispute,
  ): Promise<UnderVersion<'dispute', Dispute>>;
  resolveDispute(
    tx: Transaction,
    paymentId: string,
    expectedVersion: number,
    input: DisputeResolution,
  ): Promise<UnderVersion<'dispute', Dispute>>;
  listDisputes(tx: Transaction, paymentId: string): Promise<readonly Dispute[]>;
  /**
   * G-COM-005-3: the payment, its row locked `FOR UPDATE` for the rest of the transaction. A writer
   * that inserts a row naming the payment (a provider event, an item) before it saves the payment
   * takes this first, after the lock of the call's record. `undefined` when there is none.
   */
  lockPayment(tx: Transaction, id: string): Promise<Payment | undefined>;
  /**
   * FIX-COM-002 Part 12 (plan P12-D2): the payment a provider's capture reference belongs to, for a
   * dispute that names the disputed charge, its row locked `FOR UPDATE` for the rest of the
   * transaction (G-COM-005-3). `undefined` when no capture of that provider holds it.
   */
  lockPaymentOfCapture(
    tx: Transaction,
    provider: string,
    providerReference: string,
  ): Promise<string | undefined>;
  /** G-COM-005-8: the payment a recorded dispute belongs to, locked the same way. */
  lockPaymentOfDispute(
    tx: Transaction,
    provider: string,
    providerReference: string,
  ): Promise<string | undefined>;
}

// payout aggregate ------------------------------------------------------------------------------

/** The payout of one payee share less its processing fee to the contractor company (D-11, D-29). */
export interface Payout {
  readonly id: string;
  readonly payeeAmountId: string;
  readonly processingFeeId: string;
  readonly paymentId: string;
  readonly paymentCaptureId: string;
  readonly payeeOrganizationId: string;
  readonly payeeShare: Money;
  readonly processingFee: Money;
  /** `payeeShare − processingFee`, held by the database; always positive. */
  readonly amount: Money;
  readonly provider: string;
  readonly providerPayoutReference: string | null;
  readonly state: PayoutState;
  readonly stateChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * The share and the processing fee are the recorded rows' values (held by the database); the
 * repository writes their difference. A share not larger than its processing fee cannot be paid out
 * and is the caller's `TypeError`: who carries that loss is open (FD-11 follow-up F-6).
 */
export interface NewPayout {
  readonly id?: string;
  readonly payeeAmountId: string;
  readonly processingFeeId: string;
  readonly paymentId: string;
  readonly paymentCaptureId: string;
  readonly payeeOrganizationId: string;
  readonly payeeShare: Money;
  readonly processingFee: Money;
  readonly provider: string;
}

/** Minted by an operation and applied only to a row still in `from` (FIX-COM-003 D-21). */
export interface PayoutChange {
  readonly id: string;
  readonly version: number;
  readonly from: PayoutState;
  readonly state: PayoutState;
  readonly providerPayoutReference?: string;
  /**
   * `retryPayoutRelease` only: the failed attempt's provider reference is cleared, so the new
   * attempt's answer records its own. The failed attempt keeps its reference on its call record.
   */
  readonly clearProviderPayoutReference?: true;
}

export interface PayoutAdjustment {
  readonly id: string;
  readonly payoutId: string;
  /** Signed: positive increases what the payee receives (M-6); never zero. */
  readonly amount: Money;
  readonly recordedAt: Date;
  readonly createdAt: Date;
}

export interface NewPayoutAdjustment {
  readonly amount: Money;
  readonly recordedAt: Date;
}

export interface PayoutRepository {
  /** A second payout of the same payee share is `COMMERCE_WRITE_CONFLICT`. */
  createPayout(tx: Transaction, input: NewPayout): Promise<Payout>;
  loadPayout(tx: Transaction, id: string): Promise<Payout | undefined>;
  loadPayoutForPayeeAmount(tx: Transaction, payeeAmountId: string): Promise<Payout | undefined>;
  /** The payout of Fixora that has this provider payout on record: never more than one (G-COM-005-56). */
  loadPayoutOfReference(
    tx: Transaction,
    provider: string,
    providerReference: string,
  ): Promise<Payout | undefined>;
  savePayout(tx: Transaction, next: PayoutChange): Promise<Payout>;
  appendAdjustment(
    tx: Transaction,
    payoutId: string,
    expectedVersion: number,
    input: NewPayoutAdjustment,
  ): Promise<UnderVersion<'adjustment', PayoutAdjustment>>;
  listAdjustments(tx: Transaction, payoutId: string): Promise<readonly PayoutAdjustment[]>;
  /**
   * FIX-TECH-013 (plan D-7): the status of every payout to `payeeOrganizationId` whose payment is of
   * one of the work orders, oldest first per work order (ties by id). No amount column is read.
   */
  listPayoutStatusesForWorkOrders(
    tx: Transaction,
    workOrderIds: readonly string[],
    payeeOrganizationId: string,
  ): Promise<readonly PayoutStatusOfWorkOrder[]>;
  /**
   * FIX-CON-010 (plan D-5, D-6): the payouts paid to `payeeOrganizationId`, newest recorded first
   * (ties by id, descending), at most `limit` (1 to 101). Ids, state, times and the amount paid out
   * only: no payee share, processing fee, provider or reference is read.
   */
  listPayoutsOfPayee(
    tx: Transaction,
    payeeOrganizationId: string,
    limit: number,
  ): Promise<readonly PayoutOfPayee[]>;
  /** FIX-OPSW-008: the payouts of one payment, oldest first (ties by id), at most `limit` (1 to 51). */
  listPayoutsOfPayment(
    tx: Transaction,
    paymentId: string,
    limit: number,
  ): Promise<readonly Payout[]>;
  /**
   * FIX-COM-002 Part 9 (the `EvaluatePayouts` job): the payouts still `NOT_ELIGIBLE`, by id, after
   * `afterId` when given, at most `limit` (1 to 500). A run that reads fewer than `limit` has reached
   * the end and starts again from the first.
   */
  listPayoutsAwaitingEvaluation(
    tx: Transaction,
    input: { readonly afterId?: string; readonly limit: number },
  ): Promise<readonly Payout[]>;
  /**
   * FIX-COM-005 box 4: the payments whose company's pay may wait for an owner's rule, by id, after
   * `afterPaymentId` when given, at most `limit` (1 to 500): one with a payout in a state of `waiting` beside a
   * completed refund or a dispute, and a charge that two people recorded. Not one
   * that an open item of a kind in `toldBy` names. More than have a cause: the caller decides under the lock.
   */
  listPaymentsWithUndecidedPay(
    tx: Transaction,
    input: {
      readonly waiting: readonly PayoutState[];
      readonly toldBy: readonly string[];
      readonly afterPaymentId?: string;
      readonly limit: number;
    },
  ): Promise<readonly string[]>;
}

/** FIX-CON-010: one payout as its payee company's report reads it. */
export interface PayoutOfPayee {
  readonly payoutId: string;
  readonly workOrderId: string;
  readonly state: PayoutState;
  readonly stateChangedAt: Date;
  readonly createdAt: Date;
  /** What is paid out to the company (the share less the processing fee). */
  readonly amount: Money;
}

/** FIX-TECH-013: a payout's state against its payment's work order; ids, state and time only. */
export interface PayoutStatusOfWorkOrder {
  readonly workOrderId: string;
  readonly payoutId: string;
  readonly state: PayoutState;
  readonly stateChangedAt: Date;
}

// reconciliation item ---------------------------------------------------------------------------

export interface ReconciliationItem {
  readonly id: string;
  readonly kind: string;
  readonly paymentId: string | null;
  readonly payoutId: string | null;
  readonly providerEventId: string | null;
  /** Signed: provider-reported minus Fixora-recorded; zero when the mismatch is not an amount. */
  readonly difference: Money;
  readonly status: ReconciliationItemStatus;
  readonly detectedAt: Date;
  readonly resolvedByUserId: string | null;
  /** Who stated what `resolvedByUserId` confirmed, when it was settled outside Fixora by two people. */
  readonly statedByUserId: string | null;
  readonly resolvedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly openedOrder: EventOrder;
  /** `null` while it is open. */
  readonly closedOrder: EventOrder | null;
}

/**
 * What an item is about: a request for the homeowner's customer record at the provider, a payout of the
 * payment, or the payment itself (a hold, a charge, a refund, a dispute).
 */
export type ReconciliationItemSubject = 'CUSTOMER_RECORD' | 'PAYOUT' | 'PAYMENT';

/** FIX-COM-005: the subject, and the refund whose request the item is about (`null` for any other item). */
export interface ReconciliationItemAbout {
  readonly about: ReconciliationItemSubject;
  readonly refundId: string | null;
  /** The item is about a request for a customer record, and one of this payer at this company is recorded. */
  readonly recordHeld: boolean;
}

export interface NewReconciliationItem {
  readonly id?: string;
  readonly kind: string;
  readonly paymentId?: string | null;
  readonly payoutId?: string | null;
  readonly providerEventId?: string | null;
  readonly difference: Money;
  readonly detectedAt: Date;
}

export interface ReconciliationResolution {
  readonly id: string;
  readonly version: number;
  readonly resolvedByUserId: string;
  readonly resolvedAt: Date;
}

/** What the provider's report behind an item is about (G-COM-004-9). CONFIDENTIAL: staff only, never logged. */
export interface ReportedProviderRecord {
  /** The provider's identifier of the record; null when the report named none. */
  readonly reference: string | null;
  /** Null when the report named no amount. */
  readonly amount: Money | null;
  /** When it happened, as the provider says. */
  readonly occurredAt: Date;
  /** The reports of the same kind about the same record that came after it; null when none came. */
  readonly later: LaterReports | null;
}

export interface LaterReports {
  readonly count: number;
  /** What the newest of them says. */
  readonly outcome: ProviderEventFact['outcome'];
  readonly amount: Money | null;
  readonly occurredAt: Date;
}

export interface ReconciliationRepository {
  createReconciliationItem(
    tx: Transaction,
    input: NewReconciliationItem,
  ): Promise<ReconciliationItem>;
  loadReconciliationItem(tx: Transaction, id: string): Promise<ReconciliationItem | undefined>;
  /** FIX-COM-002: the items of one payment, oldest first. */
  listReconciliationItemsForPayment(
    tx: Transaction,
    paymentId: string,
  ): Promise<readonly ReconciliationItem[]>;
  /** FIX-OPSW-008 P-7: what each item of the payment is about, by the item's id. */
  listItemSubjectsForPayment(
    tx: Transaction,
    paymentId: string,
  ): Promise<ReadonlyMap<string, ReconciliationItemAbout>>;
  /**
   * FIX-OPSW-008: the open items, oldest first (ties by id), at most `limit` (1 to 51). The item of a
   * company's onboarding request also names that company (G-COM-002-11 (b)). An item the provider's own
   * report opened also names the provider's record and the reported amount, for staff (G-COM-004-9).
   */
  listOpenReconciliationItems(
    tx: Transaction,
    limit: number,
  ): Promise<
    readonly {
      readonly item: ReconciliationItem;
      readonly payeeOrganizationId: string | null;
      /** The item is about a company's onboarding request, and the company's account is recorded. */
      readonly recordHeld: boolean;
      readonly providerRecord: ReportedProviderRecord | null;
    }[]
  >;
  /**
   * G-COM-005-7: whether the provider reported a dispute that no payment has, and nobody has looked at
   * it: its `UNMATCHED_DISPUTE` item is open, or not opened yet and still to come. A report that a payment has since got
   * does not count, also while its item is open: it refuses that payment's payout alone. While it is true
   * no payout is released or sent.
   */
  hasUnmatchedDispute(tx: Transaction): Promise<boolean>;
  /**
   * G-COM-005-7: a dispute that no payment has leaves nothing to lock, so its report (`REPORT`) and the claim of
   * a payout (`SEND`) queue here until they commit: the claim sees the report, or was made before it. Reports do
   * not wait for each other; claims, which are short, do. Taken before every other lock, by both.
   */
  lockDisputeReports(tx: Transaction, by: 'REPORT' | 'SEND'): Promise<void>;
  /**
   * G-COM-004-9: serialises, until the transaction ends, everyone who may open an item about this
   * object of the provider (a refund, a dispute, a payout), so two reports of it open one item.
   */
  lockProviderObject(tx: Transaction, provider: string, providerReference: string): Promise<void>;
  /**
   * G-COM-004-9 (plan D-3): the item of `kind` about no payment that already covers the report: its
   * own, or one about the same provider object that is `OPEN` or was opened after the report was
   * recorded (the person who looked saw it). `undefined`: nobody has been told.
   */
  findUnmatchedItemFor(
    tx: Transaction,
    providerEventId: string,
    kind: string,
  ): Promise<string | undefined>;
  /**
   * G-COM-005-4: whether this person closed any item about a dispute of the payment. A
   * `PROVIDER_FACT_REFUSED` item counts only when the refused report is about a dispute. An
   * `UNMATCHED_DISPUTE` item names no payment, so it counts when its report turned out to be about a
   * dispute of this one (G-COM-004-9).
   * Whoever asked the provider for the payment's disputes counts as well (G-COM-005-5).
   */
  closedDisputeItem(
    tx: Transaction,
    paymentId: string,
    userId: string,
    sinceRepeatId?: string,
  ): Promise<boolean>;
  /**
   * G-COM-005-28: whether this person closed an item that held the payout because of a refund of the
   * payment: one about a refund whose answers disagree or that needs a person to confirm it, or an
   * `UNMATCHED_REFUND` item that was closed after a refund of this payment was asked for. That one
   * names no payment, and held every one with a refund that took nothing.
   * Whoever confirmed what the provider shows of a refund of the payment counts as well: that it was paid,
   * that it took nothing, or that one recorded as paid had failed (G-COM-005-23). The same for one that Fixora
   * never asked for: whoever recorded it, and whoever took that record back (G-COM-005-42); its item can stand
   * under any request of the payment. Whoever only asked the provider does not: the read decides nothing until
   * another person confirms it.
   */
  closedRefundItem(
    tx: Transaction,
    paymentId: string,
    userId: string,
    sinceRepeatId?: string,
  ): Promise<boolean>;
  /** G-COM-005-9: whether this person closed an item recorded for this provider call. */
  closedItemOfOperation(
    tx: Transaction,
    operationId: string,
    userId: string,
    sinceRepeatId?: string,
  ): Promise<boolean>;
  /**
   * OD-COM-002-04: whether this person closed a `PROVIDER_ANSWER_CONFLICT` item about the payout: one
   * that names the payout, or names or is linked by any of its release requests.
   */
  /** The companies whose provider accounts sent the payout reports this item is about. */
  companiesOfPayoutReport(
    tx: Transaction,
    reconciliationItemId: string,
  ): Promise<readonly string[]>;
  closedPayoutConflict(
    tx: Transaction,
    payoutId: string,
    userId: string,
    sinceRepeatId?: string,
  ): Promise<boolean>;
  /** Compare-and-set on the item's version; a resolved item stays resolved. */
  resolveReconciliationItem(
    tx: Transaction,
    input: ReconciliationResolution,
  ): Promise<ReconciliationItem>;
  /**
   * FIX-COM-004 Part 2 review MINOR-B (migration 0092): the provider-call operation an item of an
   * already resolved intent is about, written once with the item.
   */
  recordItemOperation(
    tx: Transaction,
    reconciliationItemId: string,
    operationId: string,
  ): Promise<void>;
  /** FIX-COM-002 Part 2 (review MINOR-1): the operation an unlinked item was recorded for, if any. */
  operationOfItem(tx: Transaction, reconciliationItemId: string): Promise<string | undefined>;
  /** G-COM-002-14: every item about the operation, linked to its request or recorded for it. */
  listItemsOfOperation(
    tx: Transaction,
    operationId: string,
  ): Promise<readonly ReconciliationItem[]>;
  /** The oldest OPEN item of that kind recorded for the operation, if any; of several kinds, the first one's. */
  findOpenItemOfOperation(
    tx: Transaction,
    operationId: string,
    kind: string | readonly string[],
  ): Promise<string | undefined>;
  /**
   * G-COM-005-15: one more report belongs to this open item. Its version moves, so a person who loaded the page
   * before the report cannot close the item. A resolved item stays as it is, and so does one that this report
   * joined before: the regular check looks at a report once more, which is no news. Answers whether the item is
   * open, under its lock: `false` when somebody closed it meanwhile, so the report needs an item of its own.
   */
  reportJoinedItem(tx: Transaction, itemId: string, providerEventId: string): Promise<boolean>;
  /** G-COM-002-13: whether an item of that kind was ever recorded for the operation, open or closed. */
  hasItemOfOperation(tx: Transaction, operationId: string, kind: string): Promise<boolean>;
}

// an alert settled outside Fixora -----------------------------------------------------------------

/** What staff may say that they found and settled at the provider. A loss that somebody accepts is not among them. */
export const ITEM_FINDINGS = Object.freeze([
  'EXTRA_MONEY_CAME_BACK',
  'REPORT_WAS_WRONG',
  'BELONGS_TO_OTHER_RECORD',
  'HOLD_ENDED_AT_PROVIDER',
  'SETTLED_WITH_THE_PERSON',
  'FOR_ANOTHER_PURPOSE',
] as const);
export type ItemFinding = (typeof ITEM_FINDINGS)[number];

/** One person's statement about an alert, and the second person's confirmation (FIX-COM-005 box 4). */
export interface ItemSettlement {
  readonly id: string;
  readonly reconciliationItemId: string;
  readonly finding: ItemFinding;
  /** A digest of what Fixora knew when it was stated. */
  readonly evidence: string;
  readonly status: 'STATED' | 'CONFIRMED' | 'WITHDRAWN' | 'VOID';
  readonly statedByUserId: string;
  readonly statedAt: Date;
  readonly confirmedByUserId: string | null;
}

export interface ItemSettlementRepository {
  /** Serialises everyone who states, confirms or withdraws about the item, until the transaction ends. */
  lockItem(tx: Transaction, itemId: string): Promise<void>;
  record(
    tx: Transaction,
    input: Pick<
      ItemSettlement,
      'id' | 'reconciliationItemId' | 'finding' | 'evidence' | 'statedByUserId' | 'statedAt'
    >,
  ): Promise<void>;
  /** Keeps who confirmed what became of a request for money, or sent it once more, for `actorsOf`. */
  recordConfirmer(
    tx: Transaction,
    input: {
      readonly operationId: string;
      readonly confirmedByUserId: string;
      readonly confirmedAt: Date;
    },
  ): Promise<void>;
  /** The statement that waits for a second person, by the item's id. */
  waiting(
    tx: Transaction,
    itemIds: readonly string[],
  ): Promise<ReadonlyMap<string, ItemSettlement>>;
  /** Ends a statement that waits; `false` when it does not wait any more. */
  end(
    tx: Transaction,
    id: string,
    input:
      | { readonly status: 'CONFIRMED'; readonly confirmedByUserId: string; readonly at: Date }
      | { readonly status: 'WITHDRAWN' | 'VOID'; readonly at: Date },
  ): Promise<boolean>;
  /** Everything that is known about the payment and its payouts, one line each, in no order. */
  knownOfPayment(tx: Transaction, paymentId: string): Promise<readonly string[]>;
  /** Everything that is known about the provider's object that the item's report is about. */
  knownOfReport(tx: Transaction, itemId: string): Promise<readonly string[]>;
  /** The provider's object that the item's report is about, or `null` when it named none. */
  reportedObjectOf(
    tx: Transaction,
    itemId: string,
  ): Promise<{ readonly provider: string; readonly reference: string } | null>;
  /** Whoever asked for the money of this request, or recorded what became of it. */
  actorsOf(tx: Transaction, operationId: string): Promise<readonly string[]>;
  /**
   * The order of the last closing by two people of an alert about this request, or of a conflict that the
   * requests of its payout share; or `null`.
   */
  lastSettledOf(tx: Transaction, operationId: string): Promise<EventOrder | null>;
  /** The order of the newest report of a refund under this request, or `null`. */
  latestRefundReport(tx: Transaction, operationId: string): Promise<EventOrder | null>;
}

// provider event --------------------------------------------------------------------------------

export interface ProviderEvent {
  readonly id: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly eventKind: string;
  readonly providerObjectReference: string | null;
  readonly paymentId: string | null;
  readonly payoutId: string | null;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly createdAt: Date;
}

export interface NewProviderEvent {
  readonly id?: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly eventKind: string;
  readonly providerObjectReference?: string | null;
  readonly paymentId?: string | null;
  readonly payoutId?: string | null;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
}

/**
 * FIX-COM-004 Part 2 (plan P2-D2, P2-D4; migration 0092): what the recorder did with a webhook fact.
 * `HELD`: joined to no call yet (re-joined later); `KEPT`: recorded for a person or a later step
 * (a dispute, a call Commerce never asked, an intent already with a person).
 */
export const PROVIDER_EVENT_DISPOSITIONS = Object.freeze([
  'APPLIED',
  'ALREADY_APPLIED',
  'RECONCILIATION',
  'HELD',
  'KEPT',
] as const);
export type ProviderEventDisposition = (typeof PROVIDER_EVENT_DISPOSITIONS)[number];

/** G-COM-005-2: the stages a dispute's webhook can state (the payments port's; ADR-0021 SC-3). */
export const PROVIDER_DISPUTE_STAGES = Object.freeze([
  'OPENED',
  'UPDATED',
  'FUNDS_WITHDRAWN',
  'FUNDS_REINSTATED',
  'CLOSED_WON',
  'CLOSED_LOST',
  'CLOSED_OTHER',
] as const);
export type ProviderDisputeStage = (typeof PROVIDER_DISPUTE_STAGES)[number];

/**
 * The fact a verified payment webhook carried, kept with its provider event (ADR-0019 PC-7). The
 * asked amount is not copied: a re-join reads it again from the provider-call record.
 */
export interface ProviderEventFact {
  readonly providerEventId: string;
  readonly subject: string;
  readonly outcome: 'CONFIRMED' | 'DECLINED' | 'UNKNOWN';
  readonly amount: Money | null;
  readonly echoedOperationId: string | null;
  /**
   * G-COM-002-20 (migration 0160): the request a payout report's own data names, when it belongs to
   * the company whose account sent the report; `UNCLEAR` otherwise, `null` when it names none. It
   * stops a retry and is shown to a person; it never applies the report.
   */
  readonly namedRequest: string | null;
  /**
   * G-COM-002-20 part 3 (migration 0188): the company whose provider account sent a payout report, when
   * Fixora holds that account; `null` otherwise and for every other subject.
   */
  readonly payeeProviderReferenceId: string | null;
  readonly ask:
    | {
        readonly kind: 'RECORDED';
        readonly operationId: string;
        /**
         * FIX-COM-004 Part 3 (plan P3-D3; migration 0113): whether the provider echoed this
         * operation id in the webhook. `null` on a row written before the column (none in any
         * environment); the recorder always writes it.
         */
        readonly echoed?: boolean | null;
      }
    | { readonly kind: 'HELD' }
    | { readonly kind: 'NONE' };
  /**
   * G-COM-005-2 (migration 0149): what a dispute's webhook stated, so a report kept before its
   * capture was recorded can still find its payment. `null` on any other fact, and on a dispute
   * whose webhook stated nothing.
   */
  readonly dispute: {
    readonly stage: ProviderDisputeStage;
    readonly disputedReference: string | null;
  } | null;
  readonly needsConfirmation: boolean;
  readonly disposition: ProviderEventDisposition;
  readonly reconciliationItemId: string | null;
  readonly recordedAt: Date;
}

/** A report as it was kept, with its order (G-COM-005-39). */
export interface StoredEventFact extends ProviderEventFact {
  readonly storedOrder: EventOrder;
}

/**
 * FIX-COM-004 Part 3 (plan P3-D4, P3-D5, P3-D8; migration 0113): what the provider sweep concluded
 * about one kept fact, written once. `restored` is `null` when nothing could be rebuilt (no receipt,
 * or the sweep failed on the fact).
 */
export const FACT_SWEEP_OUTCOMES = Object.freeze([
  'APPLIED',
  'ALREADY_APPLIED',
  'RECONCILIATION',
  'KEPT_WITH_ITEM',
  'AWAITING_PERSON',
  'SETTLEMENT_CHECKED',
] as const);
export type FactSweepOutcome = (typeof FACT_SWEEP_OUTCOMES)[number];
export const FACT_AWAITING_REASONS = Object.freeze([
  'STILL_HELD',
  'DISPUTE',
  'NO_INTENT',
  'NO_RECEIPT',
  'SWEEP_FAILED',
] as const);
export type FactAwaitingReason = (typeof FACT_AWAITING_REASONS)[number];
export type FactSettlement = 'SETTLED' | 'NOT_OPEN' | 'NONE';

export interface ProviderEventFactSweep {
  readonly providerEventId: string;
  readonly restored: {
    readonly askKind: 'RECORDED' | 'HELD' | 'NONE';
    readonly operationId: string | null;
    readonly needsConfirmation: boolean;
  } | null;
  readonly settlement: FactSettlement | null;
  readonly outcome: FactSweepOutcome;
  readonly reason: FactAwaitingReason | null;
  readonly reconciliationItemId: string | null;
  readonly sweptAt: Date;
}

/** A fact that awaits a person (`listFactsAwaitingPerson`). */
export interface FactAwaitingPerson {
  readonly providerEventId: string;
  readonly reason: FactAwaitingReason;
  /** When the sweep handed it over; for an unmatched dispute, when the report was recorded. */
  readonly since: Date;
}

/** One provider report about a payout, as `listPayoutRequestReports` answers it. */
export interface PayoutRequestReport {
  /** `null`: the report is joined to the payout and names none of its requests. */
  readonly operationId: string | null;
  /** The provider payout it names, when it names one. */
  readonly providerReference: string | null;
  readonly subject: ProviderEventFact['subject'];
  readonly outcome: ProviderEventFact['outcome'];
  /** Its key and the payout's own data name two requests, or the data names none that is clear. */
  readonly namesTwo: boolean;
}

/** A company's account whose list of payouts is due to be compared (FIX-COM-005 box 4, row 17). */
export interface AccountToCompare {
  readonly payeeProviderReferenceId: string;
  readonly providerPayeeReference: string;
  /** The list is read from here on. */
  readonly readFrom: Date;
}

/** One payout of the provider's list that nothing in Fixora names. */
export interface FoundPayout {
  readonly provider: string;
  readonly providerReference: string;
  readonly payeeProviderReferenceId: string;
  /** The request of this company that the payout's own data names. */
  readonly operationId: string | null;
  readonly shown: 'PENDING' | 'SUCCEEDED';
  readonly amount: Money;
  readonly occurredAt: Date;
}

/** The regular comparison of a company's payouts with the provider's whole list. */
export interface PayoutComparisonRepository {
  /**
   * The accounts that are due, the longest waiting first. One stays due until a whole look began `coverMs`
   * after its last request. Its list begins at the first request that is not covered so, or `settlesAfterMs`
   * before the last whole look when that is earlier, and never before `earliest`.
   */
  listAccountsToCompare(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly coverMs: number;
      readonly settlesAfterMs: number;
      readonly earliest: Date;
      /** Due when the last whole look began before this ... */
      readonly wholeBefore: Date;
      /** ... and the last look of any kind before this. */
      readonly triedBefore: Date;
      readonly limit: number;
    },
  ): Promise<readonly AccountToCompare[]>;
  /**
   * Those with a request from before `wholeBefore` that is not covered, and no whole look since then: how many, and
   * the first `limit` of them, the longest without one first; one never looked at whole counts from its first
   * request. Each id is a uuid that stays the same for that company and says nothing about it: staff see it
   * as the id of a record (G-COM-005-55). The query of `docs/runbooks/payment-provider-outage.md` shows it beside the company.
   */
  listNotCompared(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly coverMs: number;
      readonly wholeBefore: Date;
      readonly limit: number;
    },
  ): Promise<{ readonly recordIds: readonly string[]; readonly total: number }>;
  recordCheck(
    tx: Transaction,
    input: {
      readonly payeeProviderReferenceId: string;
      readonly whole: boolean;
      readonly startedAt: Date;
    },
  ): Promise<void>;
  /** Whether a payout of Fixora, a report or an earlier comparison names it, and not only as one that failed. */
  isPayoutNamed(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<boolean>;
  recordFound(
    tx: Transaction,
    found: FoundPayout & { readonly reconciliationItemId: string },
  ): Promise<void>;
}

/** What a look at a card hold found (G-COM-006-1); `NOT_SHOWN` when the provider's record did not say. */
export const HOLD_LOOKS_SHOWN = Object.freeze(['HELD', 'ENDED', 'CHARGED', 'NOT_SHOWN'] as const);
export type HoldLookShown = (typeof HOLD_LOOKS_SHOWN)[number];
/** What staff are told of a hold, each once. */
export const HOLD_NOTICES = Object.freeze(['ENDS_SOON', 'LAPSED'] as const);
export type HoldNotice = (typeof HOLD_NOTICES)[number];

export interface HoldLook {
  readonly paymentAuthorizationId: string;
  readonly shown: HoldLookShown;
  /** Until when the provider keeps it; only of a hold that stands, `null` when it does not say so. */
  readonly endsAt: Date | null;
  readonly lookedAt: Date;
  readonly told: { readonly notice: HoldNotice; readonly reconciliationItemId: string } | null;
}

/** The regular look at each card hold that stands and is not charged yet. */
export interface HoldLookRepository {
  /**
   * The holds that are due, the longest waiting first: not seen since `shownBefore`, or since its known end, or since
   * the moment `noticeMs` before its end. Where the provider names no end, `shortestMs` after the hold was made stands
   * for it. A look that found nothing is not repeated before `failedBefore`. A hold that staff were told of as
   * lapsed is never due again; any other one is, for as long as its payment waits.
   */
  listHoldsToLookAt(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly now: Date;
      readonly shownBefore: Date;
      readonly failedBefore: Date;
      readonly shortestMs: number;
      readonly noticeMs: number;
      readonly limit: number;
    },
  ): Promise<readonly { readonly paymentId: string; readonly providerReference: string }[]>;
  /** How many were made before `shownBefore` and were not seen since. */
  countNotShown(
    tx: Transaction,
    input: { readonly provider: string; readonly shownBefore: Date },
  ): Promise<number>;
  /** What staff were told of this hold, oldest first. */
  listHoldNotices(
    tx: Transaction,
    input: { readonly paymentId: string; readonly providerReference: string },
  ): Promise<readonly HoldNotice[]>;
  recordHoldLook(tx: Transaction, look: HoldLook): Promise<void>;
}

/** G-COM-002-20 part 3: one report about a company's payout that names no request of Fixora. */
export interface UnplacedPayoutReport {
  /** The provider payout it names, when it names one. */
  readonly providerReference: string | null;
  /** No person has closed its item yet, or it has none yet. */
  readonly waits: boolean;
  /** Who closed its item; with `sinceRepeatId`, only who did so since that repeat was asked for. */
  readonly closedByUserIds: readonly string[];
}

/** A kept fact with its event, for the provider sweep. */
export interface SweepFact {
  readonly event: ProviderEvent;
  readonly fact: StoredEventFact;
  /** True once the sweep wrote its record of this fact. */
  readonly swept: boolean;
}

/** One report about a refund, a charge or a hold, as `listRequestReports` answers it. */
export interface RequestReport {
  readonly outcome: ProviderEventFact['outcome'];
  readonly providerReference: string | null;
  readonly amount: Money | null;
  readonly storedAt: Date;
  /** What came first, whatever the clock says (G-COM-005-39). */
  readonly storedOrder: EventOrder;
}

export interface ProviderEventRepository {
  /** The same `(provider, providerEventId)` twice is `COMMERCE_WRITE_CONFLICT` (invariant 3). */
  recordProviderEvent(tx: Transaction, input: NewProviderEvent): Promise<ProviderEvent>;
  loadProviderEvent(
    tx: Transaction,
    provider: string,
    providerEventId: string,
  ): Promise<ProviderEvent | undefined>;
  /** FIX-COM-004 Part 2: written once per event, never changed (`COMMERCE_WRITE_CONFLICT` twice). */
  recordProviderEventFact(tx: Transaction, input: ProviderEventFact): Promise<StoredEventFact>;
  /**
   * FIX-COM-004 Part 2 re-review MINOR-2: whether a confirmed webhook fact was applied to the step
   * Fixora asked under this operation id, when it was received or later by the provider sweep.
   */
  hasAppliedConfirmation(tx: Transaction, operationId: string): Promise<boolean>;
  /**
   * FIX-COM-005 (a declined refund may be sent again): whether the provider ever reported the refund
   * asked under this operation id as anything but declined; applied or not, joined or not, and
   * whatever became of its item. A report that came before the call answered may name only the
   * provider's reference: it counts once the sweep joined it to this operation, and before that when
   * it names one of `references`, the provider objects the call itself named, or one that another report
   * of this refund named (G-COM-002-25: "declined" with the request's id, then "paid" without it). A report
   * that names one of `except` does not count: it is about another refund.
   */
  hasReportedRefund(
    tx: Transaction,
    input: {
      readonly operationId: string;
      readonly references: readonly string[];
      readonly except?: readonly string[];
    },
  ): Promise<boolean>;
  /**
   * G-COM-005-37: the items that tell of a report, not declined, about another refund at the provider than
   * `providerReference`, although it names this request. Taking this refund back does not settle them.
   */
  itemsAboutOtherRefunds(
    tx: Transaction,
    input: { readonly operationId: string; readonly providerReference: string },
  ): Promise<ReadonlySet<string>>;
  /**
   * G-COM-005-13 point 6: the provider's names of the other refunds of the payment recorded as paid, once two
   * people confirmed that this request took nothing; before that none.
   */
  refundsSetAside(tx: Transaction, operationId: string): Promise<readonly string[]>;
  /** The order of the provider's last report that this very refund failed; `null`: never. */
  latestRefundDecline(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<EventOrder | null>;
  /**
   * The same reports, without those that were applied: whether one waits for the sweep or for a person,
   * and when a person last closed the item of one (the database's clock).
   */
  refundReportStanding(
    tx: Transaction,
    input: { readonly operationId: string; readonly references: readonly string[] },
  ): Promise<{
    readonly unsettled: boolean;
    readonly settledAt: Date | null;
    readonly settledOrder: EventOrder | null;
  }>;
  /**
   * G-COM-002-14: the provider reference each decline reported about this operation named (`null`
   * when it named none), whatever was done with the report.
   */
  reportedDeclineReferences(
    tx: Transaction,
    operationId: string,
  ): Promise<readonly (string | null)[]>;
  /**
   * FIX-COM-005 (a declined charge may be tried again, plan R-5): whether the provider ever reported
   * a capture of this payment as anything but declined. Found by the payment, by one of the asks (the
   * one joined or the one echoed) or by the hold's own reference; applied or not, joined or not, and
   * whatever became of its item.
   */
  hasReportedCharge(
    tx: Transaction,
    input: {
      readonly paymentId: string;
      readonly provider: string;
      readonly operationIds: readonly string[];
      readonly holdReferences: readonly string[];
      /** The other holds of the payment: a report that names one of them is about that one (ADR-0023 RH-14). */
      readonly otherHolds: readonly string[];
      /** Only reports recorded from this order on (G-COM-005-39); null: every report. */
      readonly since: EventOrder | null;
    },
  ): Promise<boolean>;
  /**
   * G-COM-005-27: whether a recorded dispute names one of these provider objects as the charge it
   * disputes. Only a charge can be disputed, so the object was charged; whatever became of the dispute.
   */
  isDisputedCharge(
    tx: Transaction,
    input: { readonly provider: string; readonly references: readonly string[] },
  ): Promise<boolean>;
  /** G-COM-002-2: whether any provider report about this call is recorded (`since` then), joined to it or still held. */
  hasReportOfCall(tx: Transaction, operationId: string, since?: EventOrder): Promise<boolean>;
  /** By the `commerce.provider_events` row id. */
  loadProviderEventFact(
    tx: Transaction,
    providerEventId: string,
  ): Promise<StoredEventFact | undefined>;
  /**
   * FIX-COM-004 Part 3 (P3-D4): the kept facts the provider sweep has not concluded, `HELD` ones at
   * once and the others once recorded before `recordedBefore`, by the provider's `occurred_at` then
   * the event row id (P2-D9), up to `limit`. G-COM-005-2: a kept dispute that names its charge is
   * listed as soon as a capture holds that charge, and not before.
   */
  listSweepFacts(
    tx: Transaction,
    input: { readonly recordedBefore: Date; readonly limit: number },
  ): Promise<readonly SweepFact[]>;
  /** One kept fact with its event; `lock` holds the fact row for the rest of the transaction. */
  loadSweepFact(
    tx: Transaction,
    providerEventId: string,
    options?: { readonly lock?: boolean },
  ): Promise<SweepFact | undefined>;
  /**
   * G-COM-005-12, G-COM-005-13: every report recorded about one of these requests, by the calls it
   * joined or named, or by the provider's reference, applied or not. `storedAt` is the database's own
   * time.
   */
  listRequestReports(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly subject:
        | 'REFUND'
        | 'CAPTURE'
        | 'AUTHORIZATION'
        | 'AUTHORIZATION_ADJUSTMENT'
        | 'AUTHORIZATION_REPLACEMENT'
        | 'AUTHORIZATION_RELEASE';
      readonly operationIds: readonly string[];
      /** `null`: only the reports that joined one of these requests. */
      readonly providerReference: string | null;
    },
  ): Promise<readonly RequestReport[]>;
  /**
   * G-COM-002-10: the paid and failed reports recorded about a payout call, by the call it joined or
   * by the payout's provider reference (a report not joined yet), that were not applied.
   */
  listUnappliedPayoutReports(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly operationId: string;
      readonly providerReference: string;
    },
  ): Promise<readonly StoredEventFact[]>;
  /**
   * G-COM-005-9: every provider report about the payout, with the request it is about, in the order
   * the provider says they happened, then in the order they were received. A report that names none of
   * its requests is about the request for which `named`, or a report that names it, holds the same
   * provider payout (G-COM-002-20): the provider's own "paid" and "failed" reports carry no request.
   */
  listPayoutRequestReports(
    tx: Transaction,
    payoutId: string,
    named: readonly { readonly operationId: string; readonly providerReference: string }[],
  ): Promise<readonly PayoutRequestReport[]>;
  /**
   * G-COM-002-20 part 3: the payout reports of this company's account since then that do not say
   * "failed", joined no call and name no request of Fixora. The payout they name may still be a known one.
   */
  listUnplacedPayoutReports(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly payeeProviderReferenceId: string;
      readonly since: Date;
      readonly sinceRepeatId?: string;
    },
  ): Promise<readonly UnplacedPayoutReport[]>;
  /** G-COM-005-15: the request for a hold whose own report names this hold, the earliest. */
  findHoldRequestOfReference(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<string | undefined>;
  /**
   * G-COM-005-28: whether this provider reported a refund as anything but declined that no request of
   * Fixora's is known for, and that no person has dealt with.
   */
  hasUnplacedRefundReport(tx: Transaction, provider: string): Promise<boolean>;
  /** The order of the newest report of such a refund, whoever dealt with it; `null` when there is none. */
  latestUnplacedRefundReport(tx: Transaction, provider: string): Promise<EventOrder | null>;
  /**
   * G-COM-005-15: whether this provider reported a hold, not declined, since then that names no request of
   * Fixora's, no hold that Fixora recorded, and none of `except`; whatever became of the item about it.
   */
  hasUnplacedHoldReport(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly since: EventOrder;
      readonly except: readonly string[];
    },
  ): Promise<boolean>;
  /** Append only: what one check of a refund found. */
  recordRefundCheck(tx: Transaction, input: NewRefundCheck): Promise<void>;
  /** The check that was kept with this read, and who asked; `undefined` when no person did. */
  loadRefundCheckOfRead(
    tx: Transaction,
    providerReadId: string,
  ): Promise<Pick<RefundCheck, 'refundsShown' | 'readByUserId'> | undefined>;
  /** The checks of every refund of this payment, in the order they were kept. */
  listRefundChecks(tx: Transaction, paymentId: string): Promise<readonly RefundCheck[]>;
  /** What the newest check of this payment found that no request of Fixora is known for and nobody recorded. */
  listFoundRefunds(tx: Transaction, paymentId: string): Promise<readonly FoundRefund[]>;
  /** Those that are recorded as paid and that the newest check of this payment showed as failed. */
  listFailedFoundLooks(tx: Transaction, paymentId: string): Promise<readonly FailedFoundLook[]>;
  /**
   * Whether the newest list that was read to its end shows as failed a refund that is still recorded that way. A
   * newer look that proved nothing does not change that, as for `listFoundRefunds`.
   */
  isFoundRefundShownFailed(tx: Transaction, paymentId: string): Promise<boolean>;
  /**
   * Those whose record was taken back and that a report, or a look at the whole list, called paid since, while no
   * whole list that was asked for after that shows them otherwise. A report of one that is still on its way counts.
   */
  listPaidOnceMore(tx: Transaction, paymentId: string): Promise<readonly PaidOnceMore[]>;
  /** The refunds of this payment that were recorded from what the provider showed and that nobody took back. */
  listFoundRefundRecords(
    tx: Transaction,
    paymentId: string,
  ): Promise<readonly RecordedFoundRefund[]>;
  /** The payment that this provider refund was recorded on that way, and the request that was asked about. */
  findFoundRefundOfReference(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<
    | (Pick<RecordedFoundRefund, 'paymentId' | 'operationId'> & { readonly isTakenOut: boolean })
    | undefined
  >;
  /** Whether any payment of this provider has a refund of this name, whatever became of it. */
  isProviderRefundKnown(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<boolean>;
  /** Whether a report, stored since, says that this provider refund was not paid, or says anything else. */
  isRefundReported(
    tx: Transaction,
    as: 'FAILED' | 'OTHERWISE',
    input: {
      readonly provider: string;
      readonly providerReference: string;
      readonly since: EventOrder;
    },
  ): Promise<boolean>;
  /** The newest check of this payment that brought Fixora's fee; `undefined` when none did. */
  latestPlatformFee(tx: Transaction, paymentId: string): Promise<PlatformFeeReading | undefined>;
  /** The refund request that a report names together with this provider refund, the earliest. */
  findRefundRequestOfReference(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<string | undefined>;
  /** G-COM-002-20: the payout request whose own report names this provider payout, the earliest. */
  findPayoutRequestOfReference(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<string | undefined>;
  /**
   * G-COM-005-56: every payout request that a report names for this provider payout, by its call, its key or
   * the payout's own data, and the order of the last report that names one.
   */
  payoutClaims(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<{ readonly operationIds: readonly string[]; readonly namedLast: EventOrder | null }>;
  /**
   * Every payout request that a report, or a payout found in the provider's list, names together with this provider
   * payout, in the order they were asked (G-COM-002-20): the locks are taken in that order.
   */
  listPayoutRequestsOfReference(
    tx: Transaction,
    input: { readonly provider: string; readonly providerReference: string },
  ): Promise<readonly string[]>;
  /**
   * FIX-COM-002 Part 14: the provider payout each report applied to this release call named (`null`
   * when it named none), applied when it was received or later by the provider sweep.
   */
  appliedPayoutReferences(
    tx: Transaction,
    input: { readonly provider: string; readonly operationId: string },
  ): Promise<readonly (string | null)[]>;
  /**
   * G-COM-005-9: the provider payout each report about this release call named (`null` when it named
   * none), one entry for each report: joined to the call, still held, or without any request id but
   * about one of `providerReferences` or a payout another report of this call named.
   * `namedOnly` (G-COM-002-20): only the payout's own data at the provider names this call.
   */
  payoutReportsOfCall(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly operationId: string;
      readonly providerReferences: readonly string[];
    },
  ): Promise<
    readonly {
      readonly providerReference: string | null;
      readonly declined: boolean;
      readonly namedOnly: boolean;
      /** Its key and the payout's own data name two requests, or the data names none that is clear. */
      readonly namesTwo: boolean;
      readonly storedOrder: EventOrder;
    }[]
  >;
  /**
   * G-COM-002-19: whether a report that the payout named `providerReference` failed was applied to
   * this release call. The same report again then says nothing new.
   */
  hasAppliedPayoutFailure(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly operationId: string;
      readonly providerReference: string;
    },
  ): Promise<boolean>;
  /** G-COM-005-2: kept disputes recorded before `recordedBefore` whose charge no capture holds. */
  countUnjoinedDisputes(tx: Transaction, input: { readonly recordedBefore: Date }): Promise<number>;
  /**
   * G-COM-004-9 (plan section 2, row 6): of those disputes, the ones no `UNMATCHED_DISPUTE` item
   * covers yet, oldest first. They stay unconcluded, so a late capture still joins them.
   */
  listUntoldDisputes(
    tx: Transaction,
    input: { readonly recordedBefore: Date; readonly limit: number },
  ): Promise<readonly string[]>;
  /**
   * G-COM-005-2: whether the provider reported a dispute of a capture of this payment that nobody has
   * dealt with: still to be joined, or handed to a person whose item is `OPEN`. A report the provider
   * declined is none, and a report whose item a person closed no longer counts, but for one that was kept
   * before its charge was recorded: that counts until the regular check joined it (G-COM-005-16).
   */
  hasReportedDispute(tx: Transaction, paymentId: string): Promise<boolean>;
  /** Every dispute report held for the payment, whatever became of it (amendment 2026-12-24). */
  listDisputeReports(tx: Transaction, paymentId: string): Promise<readonly DisputeReport[]>;
  /** G-COM-005-5: the database clock, read just before the provider is asked for the disputes. */
  providerAskStart(
    tx: Transaction,
  ): Promise<{ readonly startedAt: Date; readonly startedOrder: EventOrder }>;
  /** Append only: what one check found. */
  recordDisputeCheck(tx: Transaction, input: NewDisputeCheck): Promise<void>;
  /** The check that started last, or `null` when nobody asked. */
  latestDisputeCheck(tx: Transaction, paymentId: string): Promise<DisputeCheck | null>;
  /**
   * G-COM-005-34: whether any check of the payment, not only the latest, listed a dispute as lost, or found
   * something that does not rule it out (an open or unknown dispute, or a known one missing and nothing settled).
   */
  hasCheckOfPossibleLoss(tx: Transaction, paymentId: string): Promise<boolean>;
  /**
   * Whether any check of the payment showed something that the reports do not bound (G-COM-005-34 (b)): every
   * finding but `NOT_READ` and a `MISSING_DISPUTE` whose amounts were all reported.
   */
  hasCheckBeyondReports(tx: Transaction, paymentId: string): Promise<boolean>;
  /**
   * G-COM-005-2: one failed attempt of the sweep on a fact, recorded unless the last one recorded is
   * less than `spacingMs` before it; the number recorded so far.
   */
  recordSweepFailure(
    tx: Transaction,
    input: {
      readonly providerEventId: string;
      readonly errorCode: string;
      readonly failedAt: Date;
      readonly spacingMs: number;
    },
  ): Promise<number>;
  /** Written once per fact (`COMMERCE_WRITE_CONFLICT` twice); never changed. */
  recordFactSweep(tx: Transaction, input: ProviderEventFactSweep): Promise<ProviderEventFactSweep>;
  /**
   * P3-D5 (G-COM-004-9): the facts that await a person, oldest first, up to `limit`. G-COM-005-2: a
   * dispute recorded before `unmatchedBefore` whose charge no capture holds is listed too, without
   * being concluded, so a capture recorded later still joins it.
   */
  listFactsAwaitingPerson(
    tx: Transaction,
    input: { readonly limit: number; readonly unmatchedBefore: Date },
  ): Promise<readonly FactAwaitingPerson[]>;
}

// the failures in a row of a scheduled check (G-COM-002-31) ------------------------------------

/** The scheduled checks whose failures in a row are counted. */
export const COUNTED_CHECKS = Object.freeze([
  /** `ReconcilePayments`, record-only: open requests, saved answers and the evaluation run itself. */
  'PAYMENT_REQUESTS',
  /** `ReconcileProviderFacts` and `CreateCapturePayouts`: what the provider reported. */
  'PROVIDER_REPORTS',
  /** The reads those two ask the provider for: no question got an answer. */
  'PROVIDER_ANSWERS',
  /** `ComparePayouts`: a company's payouts have not been compared with the provider's list for days. */
  'PAYOUT_LISTS',
  /** `WatchCardHolds`: a card hold that stands has not been seen at the provider for days. */
  'CARD_HOLDS',
  /** `EvaluatePayouts`, for one payout. */
  'PAYOUT_ELIGIBILITY',
] as const);
export type CountedCheck = (typeof COUNTED_CHECKS)[number];

/** What failed: a check as a whole, or the check of one payout. */
export type CheckSubject =
  | { readonly check: Exclude<CountedCheck, 'PAYOUT_ELIGIBILITY'> }
  | { readonly check: 'PAYOUT_ELIGIBILITY'; readonly payoutId: string };

export interface CheckFailureRepository {
  /**
   * One failure, counted unless it is less than `spacingMs` from the last counted one. Answers the
   * failures in a row and whether this one was counted. Two replicas count one after the other.
   */
  countFailure(
    tx: Transaction,
    subject: CheckSubject,
    input: { readonly errorCode: string; readonly failedAt: Date; readonly spacingMs: number },
  ): Promise<{ readonly failures: number; readonly counted: boolean }>;
  /** The check works again: back to none. Answers the failures there were. */
  clearFailures(tx: Transaction, subject: CheckSubject): Promise<number>;
}

// customer payment profile reference ------------------------------------------------------------

export interface CustomerPaymentProfileReference {
  readonly id: string;
  readonly payerUserId: string;
  readonly provider: string;
  /**
   * G-COM-002-1 (ADR-0021 SC-2 option A, direct charges): the payee contractor company on whose
   * provider account the customer was created; a payer has one reference per provider and payee.
   */
  readonly payeeOrganizationId: string;
  readonly providerCustomerReference: string;
  readonly createdAt: Date;
}

export interface NewCustomerPaymentProfileReference {
  readonly id?: string;
  readonly payerUserId: string;
  readonly provider: string;
  readonly payeeOrganizationId: string;
  readonly providerCustomerReference: string;
}

export interface CustomerPaymentProfileRepository {
  /** A second reference of the payer at the provider for the payee is `COMMERCE_WRITE_CONFLICT`. */
  recordProfileReference(
    tx: Transaction,
    input: NewCustomerPaymentProfileReference,
  ): Promise<CustomerPaymentProfileReference>;
  loadProfileReference(
    tx: Transaction,
    payerUserId: string,
    provider: string,
    payeeOrganizationId: string,
  ): Promise<CustomerPaymentProfileReference | undefined>;
  /** Whoever the provider's customer record is stored for (G-COM-002-9). */
  loadProfileByReference(
    tx: Transaction,
    provider: string,
    providerCustomerReference: string,
  ): Promise<CustomerPaymentProfileReference | undefined>;
}

/** G-COM-002-1 (plan D-3): the resolution of a customer-reference ask, written once. */
export const CUSTOMER_REFERENCE_RESOLUTIONS = Object.freeze(['RECORDED', 'NOT_APPLIED'] as const);
export type CustomerReferenceResolution = (typeof CUSTOMER_REFERENCE_RESOLUTIONS)[number];

/**
 * What a payer's `PreparePaymentEntry` asked the provider for when it created the payer's customer
 * reference on the payee's account (G-COM-002-1 plan D-3; ADR-0019 PC-1, PC-4), recorded before the
 * call under the operation id the provider receives. What was asked is fixed; the resolution is
 * written once. At most one open ask per payer, provider and payee.
 */
export interface CustomerReferenceIntent {
  readonly operationId: string;
  readonly payerUserId: string;
  readonly provider: string;
  readonly payeeOrganizationId: string;
  readonly payeeProviderReferenceId: string;
  readonly paymentId: string;
  readonly askedAt: Date;
  readonly resolution: CustomerReferenceResolution | null;
  readonly resolvedAt: Date | null;
}

export type NewCustomerReferenceIntent = Omit<CustomerReferenceIntent, 'resolution' | 'resolvedAt'>;

export interface CustomerReferenceIntentRepository {
  /** A second open ask of the same payer, provider and payee is `COMMERCE_WRITE_CONFLICT`. */
  recordIntent(
    tx: Transaction,
    input: NewCustomerReferenceIntent,
  ): Promise<CustomerReferenceIntent>;
  /** Lets one transaction at a time look for, and record, an ask of a payer, provider and payee. */
  lockAsks(
    tx: Transaction,
    payerUserId: string,
    provider: string,
    payeeOrganizationId: string,
  ): Promise<void>;
  /** The open ask of a payer, provider and payee, if any. */
  loadOpenIntent(
    tx: Transaction,
    payerUserId: string,
    provider: string,
    payeeOrganizationId: string,
  ): Promise<CustomerReferenceIntent | undefined>;
  /** The newest ask of a payer, provider and payee, open or resolved, if any. */
  loadLastIntent(
    tx: Transaction,
    payerUserId: string,
    provider: string,
    payeeOrganizationId: string,
  ): Promise<CustomerReferenceIntent | undefined>;
  /** One ask by its operation id, locked for the caller's transaction. */
  lockIntent(tx: Transaction, operationId: string): Promise<CustomerReferenceIntent | undefined>;
  /** Writes the resolution once; a resolved ask is refused by the schema. */
  resolveIntent(
    tx: Transaction,
    operationId: string,
    resolution: CustomerReferenceResolution,
    resolvedAt: Date,
  ): Promise<CustomerReferenceIntent>;
}

/** FIX-COM-002 Part 11 (plan P11-D3): the resolution of a payee onboarding ask, written once. */
export const PAYEE_ONBOARDING_RESOLUTIONS = Object.freeze(['RECORDED', 'NOT_APPLIED'] as const);
export type PayeeOnboardingResolution = (typeof PAYEE_ONBOARDING_RESOLUTIONS)[number];

/**
 * What a staff member's `StartPayeeOnboarding` asked the provider for when it created a payee
 * company's provider account (FIX-COM-002 Part 11, plan P11-D3; ADR-0019 PC-1, PC-4), recorded
 * before the call under the operation id the provider receives. What was asked is fixed; the
 * resolution is written once. At most one open ask per payee and provider.
 */
export interface PayeeOnboardingIntent {
  readonly operationId: string;
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly askedByUserId: string;
  readonly askedAt: Date;
  readonly resolution: PayeeOnboardingResolution | null;
  readonly resolvedAt: Date | null;
}

export type NewPayeeOnboardingIntent = Omit<PayeeOnboardingIntent, 'resolution' | 'resolvedAt'>;

export interface PayeeOnboardingIntentRepository {
  /** A second open ask of the same payee and provider is `COMMERCE_WRITE_CONFLICT`. */
  recordOnboardingIntent(
    tx: Transaction,
    input: NewPayeeOnboardingIntent,
  ): Promise<PayeeOnboardingIntent>;
  /** The open ask of a payee and provider, if any. */
  loadOpenOnboardingIntent(
    tx: Transaction,
    payeeOrganizationId: string,
    provider: string,
  ): Promise<PayeeOnboardingIntent | undefined>;
  /** The newest ask of a payee and provider, open or resolved, if any. */
  loadLastOnboardingIntent(
    tx: Transaction,
    payeeOrganizationId: string,
    provider: string,
  ): Promise<PayeeOnboardingIntent | undefined>;
  /** One ask by its operation id, locked for the caller's transaction. */
  lockOnboardingIntent(
    tx: Transaction,
    operationId: string,
  ): Promise<PayeeOnboardingIntent | undefined>;
  /** Writes the resolution once; a resolved ask is refused by the schema. */
  resolveOnboardingIntent(
    tx: Transaction,
    operationId: string,
    resolution: PayeeOnboardingResolution,
    resolvedAt: Date,
  ): Promise<PayeeOnboardingIntent>;
}

// idempotency key -------------------------------------------------------------------------------

export interface OperationRepository {
  /** Records an operation id against an aggregate; `recorded` is false when it already existed. */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  /** The command an earlier operation with this id ran, if any. */
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
  /**
   * FIX-COM-004 Part 4 (owner decision 2026-12-24): deletes, within one batch of at most `limit`, the keys
   * recorded at or before `cutoff`; returns how many went. Only the retention operation calls it.
   */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** The oldest stored key recorded at or before `cutoff` that is still held, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

// provider-call intent (FIX-COM-002 plan D-3) ---------------------------------------------------

/** The commands of Part 1 that ask the provider to move money, and the port operation each calls. */
export type IntentCommand =
  | 'AuthorizePayment'
  | 'AdjustAuthorization'
  | 'CapturePayment'
  | 'RefundPayment'
  | 'ReleaseAuthorization'
  /** Frees a hold that a new one took the place of (ADR-0023 RH-12). The payment does not move. */
  | 'ReleaseReplacedHold';
export type IntentProviderOperation =
  | 'authorize'
  | 'adjustAuthorization'
  | 'replaceAuthorization'
  | 'capture'
  | 'refund'
  | 'releaseAuthorization';
export type IntentResolution = 'APPLIED' | 'RECONCILIATION';

/**
 * FIX-COM-004 Part 3 (P3-D6; migration 0113): what one examination of an unknown call found.
 * `UNRESOLVED` and `READ_FAILED` count toward the attempt limit; the others conclude it.
 */
export const READ_ATTEMPT_OUTCOMES = Object.freeze([
  'RESOLVED',
  'UNRESOLVED',
  'READ_FAILED',
  'NOT_OPEN',
  'NOT_RECORDED',
  'NOT_RESOLVABLE',
] as const);
export type ReadAttemptOutcome = (typeof READ_ATTEMPT_OUTCOMES)[number];

/** The fee policy version a capture took (Commerce section 14; OD-W6-05: no rate in code). */
export interface IntentFeePolicy {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly rate: Rate;
}

/**
 * What a command asked the provider for, recorded in its own transaction BEFORE the call under the
 * operation id the provider receives (ADR-0019 PC-1, PC-4). Not a child of the payment: it is written
 * in the transaction that saved the payment's change (so under its version) and resolved once later.
 */
export interface ProviderCallIntent {
  readonly operationId: string;
  readonly paymentId: string;
  readonly command: IntentCommand;
  readonly providerOperation: IntentProviderOperation;
  readonly amount: Money;
  readonly scopeVersionId: string | null;
  readonly paymentAuthorizationId: string | null;
  readonly refundId: string | null;
  readonly feePolicy: IntentFeePolicy | null;
  /** Null only for a release that Fixora asks for by itself (G-COM-004-1 step 3; ADR-0023 RH-12). */
  readonly askedByUserId: string | null;
  /** A new hold on another card. Its reference is not kept, so the request can never be built again. */
  readonly enteredAnew: boolean;
  /** The staff decision about a kept hold that this release or charge carries out; else null. */
  readonly keptHoldDecisionId: string | null;
  /** When it was taken back: the provider never did it, so it stands in nothing's way any more. */
  readonly withdrawnAt: Date | null;
  /**
   * When a second person confirmed that it took nothing: it never arrived at the provider (G-COM-002-16), or
   * the refund was recorded as paid and failed afterwards, and that record was taken back (G-COM-005-37). Such
   * a request reads as closed with a person (`RECONCILIATION`), also when an answer had been applied, until its
   * refund is recorded as paid again.
   */
  readonly notTakenAt: Date | null;
  /** The order of that confirmation (G-COM-005-39). */
  readonly notTakenOrder: EventOrder | null;
  /** Who confirmed that. */
  readonly notTakenByUserId: string | null;
  readonly askedAt: Date;
  readonly resolution: IntentResolution | null;
  readonly resolvedAt: Date | null;
  readonly reconciliationItemId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** The order in which it was asked for (G-COM-005-39). */
  readonly askedOrder: EventOrder;
  /** The order of `updatedAt`. */
  readonly changedOrder: EventOrder;
}

export interface NewProviderCallIntent {
  readonly operationId: string;
  readonly paymentId: string;
  readonly command: IntentCommand;
  readonly amount: Money;
  readonly scopeVersionId?: string | null;
  readonly paymentAuthorizationId?: string | null;
  readonly refundId?: string | null;
  readonly feePolicy?: IntentFeePolicy | null;
  /** Null only for a release that Fixora asks for by itself. */
  readonly askedByUserId: string | null;
  /** `AdjustAuthorization`: a new hold instead of a raise. */
  readonly replacesHold?: { readonly otherCard: boolean };
  readonly keptHoldDecisionId?: string | null;
  readonly askedAt: Date;
}

export interface IntentRepository {
  /** The same operation id twice is `COMMERCE_WRITE_CONFLICT`. */
  recordIntent(tx: Transaction, input: NewProviderCallIntent): Promise<ProviderCallIntent>;
  loadIntent(tx: Transaction, operationId: string): Promise<ProviderCallIntent | undefined>;
  /**
   * FIX-COM-002 review M2: the intent read `FOR UPDATE`, so two advances, or an advance and a
   * person's READ or CONFIRM, decide its item and its resolution one after the other.
   */
  lockIntent(tx: Transaction, operationId: string): Promise<ProviderCallIntent | undefined>;
  listIntentsForPayment(tx: Transaction, paymentId: string): Promise<readonly ProviderCallIntent[]>;
  /**
   * FIX-COM-004 D-7: the intents the sweep looks at, oldest first: unresolved, with no
   * reconciliation item, asked before `askedBefore`; at most `limit` (1 to 1000).
   */
  listSweepCandidates(
    tx: Transaction,
    input: { readonly askedBefore: Date; readonly limit: number },
  ): Promise<readonly ProviderCallIntent[]>;
  /**
   * G-COM-002-14: holds, raises and refunds resolved within these bounds that may still hold back the
   * next one: a decline was reported about them, or they had an item, and no item is open. Oldest
   * first, at most `limit` (1 to 1000), after the request `after` of an earlier page.
   */
  listDoubtfulRequests(
    tx: Transaction,
    input: {
      readonly from: Date;
      readonly before: Date;
      readonly limit: number;
      readonly after?: Pick<ProviderCallIntent, 'operationId' | 'resolvedAt'>;
    },
  ): Promise<readonly ProviderCallIntent[]>;
  /**
   * G-COM-004-1 step 3: the operation ids of the open requests to free a hold at `provider`, with or without an item,
   * oldest first, at most `limit` (1 to 1000), after `afterOperationId`.
   */
  listOpenReleases(
    tx: Transaction,
    input: {
      readonly provider: string;
      readonly limit: number;
      readonly afterOperationId?: string;
    },
  ): Promise<readonly string[]>;
  /**
   * FIX-COM-004 Part 3 (P3-D6): unresolved intents that already hold an item, asked before
   * `askedBefore`, whose call the provider sweep has neither concluded (a terminal examination)
   * nor read `maxAttempts` times, the last examination before `lastBefore`; oldest first.
   */
  listReadCandidates(
    tx: Transaction,
    input: {
      readonly askedBefore: Date;
      readonly lastBefore: Date;
      readonly maxAttempts: number;
      readonly limit: number;
    },
  ): Promise<readonly ProviderCallIntent[]>;
  /**
   * Claims the next examination of the intent's call before it is read (review M-1): appended as
   * `STARTED` only while the call has no concluding examination, fewer than `maxAttempts` claims and
   * none at or after `lastBefore`; `undefined` otherwise. The caller holds the intent's lock and
   * commits the claim before any read, so a claim counts whatever follows.
   */
  claimReadAttempt(
    tx: Transaction,
    input: {
      readonly operationId: string;
      readonly maxAttempts: number;
      readonly lastBefore: Date;
      readonly attemptedAt: Date;
    },
  ): Promise<{ readonly attempt: number } | undefined>;
  /** Appends what a claimed examination found (`FINISHED`), once per claim. */
  recordReadOutcome(
    tx: Transaction,
    input: {
      readonly operationId: string;
      readonly attempt: number;
      readonly outcome: ReadAttemptOutcome;
      readonly recordedAt: Date;
    },
  ): Promise<void>;
  /** Links the open item once; `linked` is false when one was linked already (it is kept). */
  linkReconciliationItem(
    tx: Transaction,
    operationId: string,
    reconciliationItemId: string,
  ): Promise<{ readonly linked: boolean; readonly intent: ProviderCallIntent }>;
  /** Resolves an open intent once; `resolved` is false when it was resolved already (kept as it is). */
  resolveIntent(
    tx: Transaction,
    operationId: string,
    input: { readonly resolution: IntentResolution; readonly resolvedAt: Date },
  ): Promise<{ readonly resolved: boolean; readonly intent: ProviderCallIntent }>;
  /**
   * Closes a release, or a decided charge, as taken back, also one that was closed with a person already.
   * The caller proved under its lock that the provider never did it. False when it cannot be: applied, or
   * taken back before.
   */
  withdrawIntent(tx: Transaction, operationId: string, withdrawnAt: Date): Promise<boolean>;
  /** Keeps what the provider showed about a request that may never have arrived (append only). */
  recordNotTakenCheck(tx: Transaction, input: NewNotTakenCheck): Promise<void>;
  /** The newest of them; an older one is never confirmed. */
  latestNotTakenCheck(tx: Transaction, operationId: string): Promise<NotTakenCheck | undefined>;
  /** Every hold that any of them showed for this request: only such a list may ever have named it. */
  listShownHolds(tx: Transaction, operationId: string): Promise<readonly string[]>;
  /**
   * The second person's confirmation, once for each request. The database refuses the person who read, and a
   * read that did not show that nothing was taken.
   */
  confirmNotTaken(
    tx: Transaction,
    input: {
      readonly operationId: string;
      readonly check: NotTakenCheck;
      readonly confirmedByUserId: string;
    },
  ): Promise<void>;
}

// FIX-COM-005 box 4: the decision about a kept hold -----------------------------------------------

export const KEPT_HOLD_OUTCOMES = Object.freeze(['RELEASE', 'CHARGE'] as const);
export type KeptHoldOutcome = (typeof KEPT_HOLD_OUTCOMES)[number];

/**
 * `PROPOSED`: a charge that waits for the second person. `DECIDED`: carried out, or about to be. The others
 * are ends: a person took the proposal back, something else came first (the work was completed), or the
 * provider took nothing.
 */
export type KeptHoldStatus = 'PROPOSED' | 'DECIDED' | 'WITHDRAWN' | 'OVERTAKEN' | 'NOT_CHARGED';

/** The records of a job that a charge can rest on: a photo, a part that was used, a visit. */
export const WORK_RECORD_KINDS = Object.freeze(['PHOTO', 'MATERIAL', 'VISIT'] as const);
export type WorkRecordKind = (typeof WORK_RECORD_KINDS)[number];

/** What the homeowner is told the charge is for. */
export const CHARGED_FOR = Object.freeze(['WORK', 'MATERIALS', 'WORK_AND_MATERIALS'] as const);
export type ChargedFor = (typeof CHARGED_FOR)[number];

/** The charge of a kept hold as it was proposed: fixed from then on. */
export interface KeptHoldCharge {
  readonly paymentAuthorizationId: string;
  readonly scopeVersionId: string;
  /** What is held on the card. */
  readonly held: Money;
  /** The most that may be charged: the hold, or the price the homeowner approved when that is lower. */
  readonly limit: Money;
  readonly amount: Money;
  readonly evidence: { readonly kind: WorkRecordKind; readonly id: string };
  readonly chargedFor: ChargedFor;
  /** The audit record with the first person's own words: Commerce keeps no free text (FIX-COM-001 D-17). */
  readonly proposedAuditId: string;
}

export interface KeptHoldDecision {
  readonly id: string;
  readonly paymentId: string;
  readonly outcome: KeptHoldOutcome;
  readonly status: KeptHoldStatus;
  /** Null for a release. */
  readonly charge: KeptHoldCharge | null;
  readonly proposedByUserId: string;
  readonly proposedAt: Date;
  readonly decidedByUserId: string | null;
  readonly decidedAt: Date | null;
  readonly endedAt: Date | null;
}

export interface NewKeptHoldDecision {
  readonly id: string;
  readonly paymentId: string;
  readonly currency: CurrencyCode;
  readonly charge: KeptHoldCharge | null;
  readonly proposedByUserId: string;
  readonly proposedAt: Date;
  /** A release needs one person, so it is decided as it is written. A charge waits. */
  readonly decided: boolean;
}

/** A read of one hold that two people confirmed: it was not charged (FIX-COM-005 box 4). */
export interface FalseChargeFinding {
  readonly providerReadId: string;
  readonly operationId: string;
  readonly readAt: Date;
  readonly readOrder: EventOrder;
}

/** What a read showed of a hold that was reported as charged: `FALSE`, it was not; `CHARGED`, it was. */
export interface FalseChargeRead {
  readonly providerReadId: string;
  readonly paymentId: string;
  readonly readAt: Date;
  readonly readByUserId: string;
  readonly result: 'FALSE' | 'CHARGED';
  readonly confirmed: boolean;
}

/**
 * What a charge is for that two people took into the record (G-COM-005-16): a job that ended; the approved
 * price of a job that goes on or was completed; or nothing, because another payment of the job stands.
 */
export type RecordedChargeJob = 'ENDED' | 'APPROVED_PRICE' | 'OTHER_PAYMENT';

/** A job of the company whose pay waits, and since when. Never why in detail, and no amount. */
export interface PayeeWaitingPay {
  readonly paymentId: string;
  /** The charge stands beside another payment of the job, which waits until it was given back. */
  readonly besideLive: boolean;
  /** It reads as refunded in whole. Its last refund may have failed since. */
  readonly readsGivenBack: boolean;
  readonly workOrderId: string;
  readonly since: Date;
}

/** A charge that only the provider reported and two people took into the record, as the company sees it. */
export interface PayeeReportedCharge {
  readonly workOrderId: string;
  readonly capturedAt: Date;
}

/** One decision with the job it is about, as the company sees it. */
export interface PayeeKeptHoldDecision {
  readonly decision: KeptHoldDecision;
  readonly workOrderId: string;
  readonly paymentState: PaymentState;
  /** Whether a charge is recorded. How much is the homeowner's matter: the company never reads it (OD-W6-20). */
  readonly charged: boolean;
  /** The request of the decision ended without an outcome, so a person looks at it. */
  readonly withPerson: boolean;
}

export interface KeptHoldRepository {
  /** A second open one for the payment is `COMMERCE_WRITE_CONFLICT`, also with two staff at once. */
  recordDecision(tx: Transaction, input: NewKeptHoldDecision): Promise<KeptHoldDecision>;
  loadDecision(tx: Transaction, id: string): Promise<KeptHoldDecision | undefined>;
  /** Every decision about the payment, oldest first. */
  listDecisions(tx: Transaction, paymentId: string): Promise<readonly KeptHoldDecision[]>;
  /** The second person confirms a proposal. False when it is not one any more. */
  confirmDecision(
    tx: Transaction,
    id: string,
    input: { readonly userId: string; readonly at: Date; readonly onePersonAllowed: boolean },
  ): Promise<boolean>;
  /** Ends an open decision. False when it ended already, or `status` does not follow from it. */
  endDecision(
    tx: Transaction,
    id: string,
    status: Extract<KeptHoldStatus, 'WITHDRAWN' | 'OVERTAKEN' | 'NOT_CHARGED'>,
    at: Date,
  ): Promise<boolean>;
  /**
   * The confirmed decisions on payments to this company, newest first, at most `limit`. Not one of a job
   * that was charged on another payment: its work was completed after all.
   */
  listDecisionsOfPayee(
    tx: Transaction,
    payeeOrganizationId: string,
    limit: number,
  ): Promise<readonly PayeeKeptHoldDecision[]>;
  recordFalseChargeRead(
    tx: Transaction,
    input: {
      readonly providerReadId: string;
      readonly paymentId: string;
      readonly operationId: string;
      readonly readAt: Date;
      readonly readOrder: EventOrder;
      readonly readByUserId: string;
      readonly result: FalseChargeRead['result'];
    },
  ): Promise<void>;
  loadFalseChargeRead(
    tx: Transaction,
    providerReadId: string,
  ): Promise<FalseChargeRead | undefined>;
  /** The second person's confirmation. False when it was confirmed already. */
  confirmFalseChargeRead(
    tx: Transaction,
    providerReadId: string,
    input: { readonly userId: string; readonly at: Date; readonly job?: RecordedChargeJob },
  ): Promise<boolean>;
  /**
   * The confirmed reads that showed no charge of a hold of the payment, each with the request it was made for:
   * that says which hold it was about.
   */
  listFalseChargeReads(tx: Transaction, paymentId: string): Promise<readonly FalseChargeFinding[]>;
  /** What the payment's charge is for, when two people took it into the record without a fee; else `null`. */
  recordedChargeJob(tx: Transaction, paymentId: string): Promise<RecordedChargeJob | null>;
  /** The request whose read two people confirmed when they took the payment's charge into the record; else `null`. */
  recordedChargeRequest(tx: Transaction, paymentId: string): Promise<string | null>;
  /** The decision that the payment's charge was recorded for, by the fee of that charge; else `null`. */
  chargedDecision(tx: Transaction, paymentId: string): Promise<string | null>;
  /** The payments with such a charge that is for the job itself, by id, for the regular check. */
  listRecordedCharges(
    tx: Transaction,
    input: { readonly provider: string; readonly limit: number; readonly afterPaymentId?: string },
  ): Promise<readonly { readonly paymentId: string; readonly workOrderId: string }[]>;
  /** The job turned out otherwise after the charge was recorded. False when that is what the record says. */
  correctChargeJob(
    tx: Transaction,
    paymentId: string,
    job: Exclude<RecordedChargeJob, 'OTHER_PAYMENT'>,
  ): Promise<boolean>;
  /** Such charges on payments to this company, newest first, at most `limit`. */
  listReportedChargesOfPayee(
    tx: Transaction,
    payeeOrganizationId: string,
    limit: number,
  ): Promise<readonly PayeeReportedCharge[]>;
  /**
   * Jobs of this company whose pay waits because two people recorded a charge that is not the ordinary one, for a
   * job that goes on or was completed (G-COM-005-16), newest first, at most `limit`. A charge beside another
   * payment is there also when it was given back, after all the others: the reader asks whether the money is
   * really back (`isGivenBack`), because a refund can fail after it was recorded as paid (G-COM-005-37). The next
   * page starts after the last row of the one before.
   */
  listWaitingPayOfPayee(
    tx: Transaction,
    payeeOrganizationId: string,
    limit: number,
    after?: PayeeWaitingPay,
  ): Promise<readonly PayeeWaitingPay[]>;
}

/** What a staff member read about one request of a payout, for another one to confirm (G-COM-005-19). */
export interface PayoutOutcomeReview {
  /** The kept read at the provider. */
  readonly providerReadId: string;
  readonly payoutId: string;
  readonly operationId: string;
  readonly finding: 'PAID' | 'FAILED' | 'NOTHING';
  readonly readAt: Date;
  /** The order of `readAt` (G-COM-005-39): it says which read is the newest. */
  readonly readOrder: EventOrder;
  readonly readByUserId: string;
  readonly confirmed: boolean;
}

export interface PayoutOutcomeReviewRepository {
  recordRead(
    tx: Transaction,
    input: Omit<PayoutOutcomeReview, 'confirmed'> & {
      /** The provider payout found paid; `null` for every other finding. The payout may take only this one. */
      readonly paidReference: string | null;
    },
  ): Promise<void>;
  /** Every such read about the payout, newest first. */
  listReads(tx: Transaction, payoutId: string): Promise<readonly PayoutOutcomeReview[]>;
  /** The second person's confirmation. False when it was confirmed already. */
  confirmRead(
    tx: Transaction,
    providerReadId: string,
    input: { readonly userId: string; readonly at: Date },
  ): Promise<boolean>;
}

// FIX-COM-004 Part 1 (plan D-9, D-10): Commerce's records of consumed facts ---------------------

/** The payout hold an open claim places on its work order (OD-W6-16 placeholder; invariant 5). */
export interface ClaimHold {
  readonly claimId: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly placedEventId: string | null;
  readonly placedAt: Date | null;
  readonly releasedEventId: string | null;
  readonly releasedAt: Date | null;
}

export interface ClaimHoldInput {
  readonly claimId: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  /** The delivery's `event_id` and its `occurred_at`. */
  readonly eventId: string;
  readonly at: Date;
}

/**
 * What a delivery did: `PLACED` or `RELEASED` (the change), `ALREADY` (the same fact recorded
 * before: nothing written), `RELEASED_UNSEEN` (a close of a claim never seen placed: a released row,
 * so a later open holds nothing), `PLACED_AFTER_RELEASE` (an open that arrived after its close: the
 * placement recorded, nothing held).
 */
export type ClaimHoldChange =
  'PLACED' | 'PLACED_AFTER_RELEASE' | 'RELEASED' | 'RELEASED_UNSEEN' | 'ALREADY';

export const SERVICE_FACT_KINDS = Object.freeze(['WORK_COMPLETED', 'CUSTOMER_SIGNED_OFF'] as const);
export type ServiceFactKind = (typeof SERVICE_FACT_KINDS)[number];

/** A completion or sign-off fact of Service Execution (FIX-COM-003 D-11's eligibility inputs). */
export interface ServiceFact {
  readonly kind: ServiceFactKind;
  /** The technician completion or the customer sign-off the event names. */
  readonly subjectId: string;
  readonly workOrderId: string;
  readonly eventId: string;
  readonly occurredAt: Date;
}

/**
 * Commerce's records of consumed facts. A conflicting copy (the same claim or subject with another
 * work order, request or instant) is a `TypeError` naming the record kind, never a value, so the
 * consumer runner retries and then records the delivery for an operator (FIX-HOME-008 D-5).
 */
export interface ConsumedFactRepository {
  placeClaimHold(tx: Transaction, input: ClaimHoldInput): Promise<ClaimHoldChange>;
  /** Releases exactly the named claim's hold, never another. */
  releaseClaimHold(tx: Transaction, input: ClaimHoldInput): Promise<ClaimHoldChange>;
  /** The holds of a work order still in force (placed, not released), oldest first. */
  openClaimHoldsOf(tx: Transaction, workOrderId: string): Promise<readonly ClaimHold[]>;
  loadClaimHold(tx: Transaction, claimId: string): Promise<ClaimHold | undefined>;
  recordServiceFact(tx: Transaction, input: ServiceFact): Promise<'RECORDED' | 'ALREADY'>;
  serviceFactsOf(tx: Transaction, workOrderId: string): Promise<readonly ServiceFact[]>;
}

// FIX-COM-002 Part 3 (plan P3-D4, P3-D7): the payee's provider reference and the release intent ---

/**
 * The provider's identifier of a payee contractor company (FD-11), recorded once the person who ran
 * the provider's hosted onboarding saw the account active (OD-W6-21 option A). The payee is active
 * for payout eligibility exactly when its row exists (P3-D4); no command writes it yet (G-COM-002-7).
 */
export interface PayeeProviderReference {
  readonly id: string;
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly providerPayeeReference: string;
  readonly recordedAt: Date;
  readonly createdAt: Date;
}

export interface NewPayeeProviderReference {
  readonly id?: string;
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly providerPayeeReference: string;
  readonly recordedAt: Date;
}

export interface PayeeReferenceRepository {
  /** A second reference of the payee at the provider is `COMMERCE_WRITE_CONFLICT`. */
  recordPayeeReference(
    tx: Transaction,
    input: NewPayeeProviderReference,
  ): Promise<PayeeProviderReference>;
  loadPayeeReference(
    tx: Transaction,
    payeeOrganizationId: string,
    provider: string,
  ): Promise<PayeeProviderReference | undefined>;
  loadPayeeReferenceById(tx: Transaction, id: string): Promise<PayeeProviderReference | undefined>;
  /** Whichever company the provider's account is stored for (G-COM-002-11). */
  loadPayeeByReference(
    tx: Transaction,
    provider: string,
    providerPayeeReference: string,
  ): Promise<PayeeProviderReference | undefined>;
  /** OD-COM-002-06: this person has a hand in setting up the company's account; once is enough. */
  recordPayeeSetupPerson(tx: Transaction, input: PayeeSetupPerson): Promise<void>;
  /** Their user ids, the first one first. */
  listPayeeSetupPeople(
    tx: Transaction,
    input: Pick<PayeeSetupPerson, 'payeeOrganizationId' | 'provider'>,
  ): Promise<readonly string[]>;
  /** Such a person never releases a payout of that company (the schema refuses it too). */
  isPayeeSetupPerson(tx: Transaction, input: Omit<PayeeSetupPerson, 'at'>): Promise<boolean>;
  /** Whether this person released or repeated a payout of that company: they never set it up (the schema too). */
  hasSentPayoutTo(tx: Transaction, input: Omit<PayeeSetupPerson, 'at'>): Promise<boolean>;
  /**
   * Taken before either question is asked and held until the transaction ends, so that a release and a setup by
   * the same person cannot pass each other.
   */
  lockPayeePeople(
    tx: Transaction,
    input: Pick<PayeeSetupPerson, 'payeeOrganizationId' | 'provider'>,
  ): Promise<void>;
  /**
   * G-COM-002-20 part 3: held until the transaction ends by whoever saves an unjoined payout report of
   * this company and by whoever claims a payout to it. Taken after the locks of the requests.
   */
  lockPayoutReports(tx: Transaction, id: string): Promise<void>;
}

export interface PayeeSetupPerson {
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly userId: string;
  readonly at: Date;
}

/** The provider's words about a company's account (the payments port's `PAYEE_STATUSES`). */
export type PayeeStatusWord = 'PENDING' | 'ACTIVE' | 'RESTRICTED' | 'AUTOMATIC_PAYOUTS';

/**
 * G-COM-002-7: what the provider answered about a company's account. The reading asked for last counts,
 * and only while it is recent; every instant is the database's.
 */
export interface PayeeStatusRepository {
  /** The database's clock, to be read before the provider is asked. */
  startReading(tx: Transaction): Promise<Date>;
  recordReading(
    tx: Transaction,
    input: {
      readonly payeeProviderReferenceId: string;
      readonly status: PayeeStatusWord;
      readonly askedAt: Date;
    },
  ): Promise<void>;
  /** The last reading's status, or `undefined` when there is none or it is older than `maxAgeMs`. */
  latestStatus(
    tx: Transaction,
    payeeProviderReferenceId: string,
    maxAgeMs: number,
  ): Promise<PayeeStatusWord | undefined>;
  /** The last reading however old, with when it was asked for. To show only: it decides no hold and no payout. */
  newestReading(
    tx: Transaction,
    payeeProviderReferenceId: string,
  ): Promise<{ readonly status: PayeeStatusWord; readonly askedAt: Date } | undefined>;
  /** Orders whoever tells a person about one company; released when the transaction ends. */
  lockPayeeItems(tx: Transaction, payeeOrganizationId: string, provider: string): Promise<void>;
  /** The open item about the company's account status, if a person has one. */
  findOpenPayeeItem(
    tx: Transaction,
    payeeOrganizationId: string,
    provider: string,
  ): Promise<string | undefined>;
  linkPayeeItem(
    tx: Transaction,
    input: {
      readonly reconciliationItemId: string;
      readonly payeeOrganizationId: string;
      readonly provider: string;
    },
  ): Promise<void>;
  /** The company an item is about, when it is one about an account status. */
  payeeOfItem(tx: Transaction, reconciliationItemId: string): Promise<string | undefined>;
}

/** An authentic provider event Fixora could not read, by its labels only (G-COM-006-3). */
export interface UnreadableEvent {
  readonly provider: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly accountReference: string;
}

/** Such an event as staff see it. */
export interface ItemUnreadableEvent extends Omit<UnreadableEvent, 'provider'> {
  readonly reconciliationItemId: string;
  /** The company Fixora holds that account for; null when it holds none. */
  readonly payeeOrganizationId: string | null;
  /** How many events the item holds. */
  readonly total: number;
}

/** G-COM-006-3: the unreadable events a person was told of, and the one open item that lists them. */
export interface UnreadableEventRepository {
  /** Orders whoever tells a person about a provider's unreadable events, until the transaction ends. */
  lockUnreadableEvents(tx: Transaction, provider: string): Promise<void>;
  /** Whether the event is with an item already, and the open item if there is one. */
  placeOfUnreadableEvent(
    tx: Transaction,
    event: Pick<UnreadableEvent, 'provider' | 'eventId'>,
  ): Promise<{ readonly known: boolean; readonly openItemId: string | undefined }>;
  /** Moves the version of an item that is still open; `false` when it is not. */
  touchOpenItem(tx: Transaction, reconciliationItemId: string): Promise<boolean>;
  recordUnreadableEvent(
    tx: Transaction,
    event: UnreadableEvent & { readonly reconciliationItemId: string },
  ): Promise<void>;
  /**
   * What is shown at once of these items' events: at most `perType` of one type and `perItem` in all, one
   * of each type before a second of any, so that many of one type hide no other. Oldest first.
   */
  listUnreadableEvents(
    tx: Transaction,
    reconciliationItemIds: readonly string[],
    shown: { readonly perType: number; readonly perItem: number },
  ): Promise<readonly ItemUnreadableEvent[]>;
  /** One page of ALL events of one item, oldest first, after the event `after` of that item. */
  pageUnreadableEvents(
    tx: Transaction,
    input: {
      readonly reconciliationItemId: string;
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<readonly ItemUnreadableEvent[]>;
}

/**
 * What a person's `ReleasePayout` asked the payout provider for (P3-D7; ADR-0019 PC-1, PC-4),
 * recorded before the call under the operation id the provider receives. What was asked is fixed;
 * the resolution and the reconciliation item are each written once.
 */
export interface PayoutReleaseIntent {
  readonly operationId: string;
  readonly payoutId: string;
  readonly amount: Money;
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly payeeProviderReferenceId: string;
  readonly rule: { readonly policyName: string; readonly policyVersion: number };
  readonly askedByUserId: string;
  readonly askedAt: Date;
  readonly resolution: IntentResolution | null;
  readonly resolvedAt: Date | null;
  readonly reconciliationItemId: string | null;
  /**
   * G-COM-005-9: the last time a second person asked for this request to be sent again. When there is
   * one, `resolution`, `resolvedAt` and `reconciliationItemId` are the repeat's: an open repeat makes
   * the request open again for everything that applies an answer. The request's own row never changes.
   */
  readonly repeat: PayoutReleaseRepeat | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Who asked for a release request to be sent again, and when. */
export interface PayoutReleaseRepeat {
  readonly id: string;
  readonly askedByUserId: string;
  readonly askedAt: Date;
  /** The call's attempts when it was asked; once the call has more, this repeat was sent. */
  readonly afterAttempt: number;
}

export interface NewPayoutReleaseIntent {
  readonly operationId: string;
  readonly payoutId: string;
  readonly amount: Money;
  readonly payeeOrganizationId: string;
  readonly provider: string;
  readonly payeeProviderReferenceId: string;
  readonly rule: { readonly policyName: string; readonly policyVersion: number };
  readonly askedByUserId: string;
  readonly askedAt: Date;
}

export interface PayoutReleaseIntentRepository {
  recordReleaseIntent(tx: Transaction, input: NewPayoutReleaseIntent): Promise<PayoutReleaseIntent>;
  loadReleaseIntent(tx: Transaction, operationId: string): Promise<PayoutReleaseIntent | undefined>;
  /** `SELECT ... FOR UPDATE`: every apply runs under the intent's lock. */
  lockReleaseIntent(tx: Transaction, operationId: string): Promise<PayoutReleaseIntent | undefined>;
  listReleaseIntents(tx: Transaction, payoutId: string): Promise<readonly PayoutReleaseIntent[]>;
  /**
   * G-COM-005-9: records that a person asked for an ended request to be sent again. The caller holds
   * the request's lock. The schema refuses the person who released, a second open repeat and a request
   * that did not end with a person.
   */
  recordReleaseRepeat(
    tx: Transaction,
    operationId: string,
    input: {
      readonly askedByUserId: string;
      readonly askedAt: Date;
      readonly afterAttempt: number;
    },
  ): Promise<PayoutReleaseIntent>;
  /**
   * FIX-COM-002 Part 6 (G-COM-002-8): the unresolved release intents with no reconciliation item
   * asked before the margin, oldest first.
   */
  listReleaseSweepCandidates(
    tx: Transaction,
    input: { readonly askedBefore: Date; readonly limit: number },
  ): Promise<readonly PayoutReleaseIntent[]>;
  /**
   * G-COM-002-10: the applied release of each payout still `RELEASED`, resolved before the margin,
   * that no person holds: no open item names it and none was opened for its silence since. Oldest
   * first; a payout's latest attempt only.
   */
  listSilentReleases(
    tx: Transaction,
    input: { readonly releasedBefore: Date; readonly limit: number },
  ): Promise<readonly PayoutReleaseIntent[]>;
  /**
   * G-COM-005-9: the last release of each payout still `RELEASE_PENDING` that was handed to a person
   * (`RECONCILIATION`) and that no open item shows any more. Oldest first.
   */
  listUnshownStuckReleases(
    tx: Transaction,
    input: { readonly limit: number },
  ): Promise<readonly PayoutReleaseIntent[]>;
  /**
   * G-COM-005-56: the closed requests of failed, released and paid payouts that no open item shows and that a
   * report not applied, received before `reportedBefore`, may be about: it names the request or one of its
   * payouts, or an alert about the request was closed by one person. And those among `alsoOperationIds`, of which
   * no report has to tell. By operation id, after `after`.
   */
  listReleasesOfUnappliedReports(
    tx: Transaction,
    input: {
      readonly reportedBefore: Date;
      readonly after: string | null;
      readonly limit: number;
      readonly alsoOperationIds: readonly string[];
    },
  ): Promise<readonly PayoutReleaseIntent[]>;
  /**
   * G-COM-005-19: the requests that were sent again, of payouts that are `FAILED`, with no open item and no
   * read that two people confirmed. A repeat closes the item it was asked from, so such a request can be
   * undecided with nothing that shows it. The payouts that failed last first.
   */
  listUnshownRepeats(
    tx: Transaction,
    input: { readonly limit: number },
  ): Promise<readonly PayoutReleaseIntent[]>;
  /** Links the open item once; `linked` is false when one was linked already (it is kept). */
  linkReleaseItem(
    tx: Transaction,
    operationId: string,
    reconciliationItemId: string,
  ): Promise<{ readonly linked: boolean; readonly intent: PayoutReleaseIntent }>;
  /** Resolves an open intent once; `resolved` is false when it was resolved already. */
  resolveReleaseIntent(
    tx: Transaction,
    operationId: string,
    input: { readonly resolution: IntentResolution; readonly resolvedAt: Date },
  ): Promise<{ readonly resolved: boolean; readonly intent: PayoutReleaseIntent }>;
}
