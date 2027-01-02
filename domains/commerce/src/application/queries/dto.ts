import {
  type Money,
  type MoneyWire,
  add,
  compare,
  equals,
  isZero,
  subtract,
  sum,
  toWire,
  zero,
} from '@fixora/money';
import type { ClosedCallFinding, ClosedCallRead, HoldShown } from '@fixora/platform-payments';

import type {
  ChargedFor,
  Dispute,
  DisputeCheck,
  FeeSplitRecord,
  KeptHoldDecision,
  Payment,
  PaymentAuthorization,
  PaymentCapture,
  Payout,
  PlatformFeeReading,
  ProviderCallIntent,
  ReconciliationItem,
  ReconciliationItemAbout,
  ReconciliationItemSubject,
  RecordedChargeJob,
  FailedFoundLook,
  FoundRefund,
  Refund,
} from '../../domain/aggregates/model.js';
import {
  latestHold,
  outsideTotal,
  outsideWaiting,
  refundedAmount,
} from '../../domain/state-machines/payment-operations.js';
import type { PaymentState } from '../../domain/value-objects/vocabulary.js';
import { isReplacedHoldRelease } from '../commands/capture-attempts.js';
import type { HoldRaise, HoldReplacement } from '../commands/hold-raise.js';
import type { OutsideRoom } from '../commands/refund-cover.js';
import type { OutsideSettlementDto } from './alert-view.js';
import { type KeptHoldDecisionDto, toKeptHoldDecisionDto } from './kept-hold-dto.js';
import type { ProviderAnswerDto } from './provider-answer.js';

/**
 * The response DTOs of Part 1 (FIX-COM-002 plan D-20; Commerce section 8: purpose-built DTOs, never
 * persistence entities). Amounts are the ADR-0018 wire object; times are Fixora's. **No provider
 * reference, token, address, card field or payment-method reference is ever returned** (Commerce
 * section 18): those stay in the database as CONFIDENTIAL integration metadata. The fee split, the
 * intents and the reconciliation items are the staff view only.
 */

export interface AuthorizationDto {
  readonly id: string;
  readonly sequence_number: number;
  readonly scope_version_id: string;
  readonly amount: MoneyWire;
  readonly authorized_at: string;
  /** A new hold in place of the one before it (ADR-0023 RH-11); never present on a raise. */
  readonly replaces_hold?: true;
}

export interface CaptureDto {
  readonly id: string;
  readonly amount: MoneyWire;
  readonly captured_at: string;
}

/**
 * `OWED`: an item still asks staff for it. `CLOSED`: it is not promised, because a staff member closed it or, for the
 * payer, while the bank decides a dispute.
 */
export type NotPaid = 'OWED' | 'CLOSED';

export interface RefundDto {
  readonly id: string;
  readonly payment_id: string;
  readonly amount: MoneyWire;
  readonly status: string;
  readonly requested_at: string;
  readonly completed_at: string | null;
  /** FIX-COM-005: only a refund that failed and was replaced carries it. */
  readonly failed_at?: string;
  /** Only when the provider gave back another amount than Fixora had asked for (G-COM-005-17). */
  readonly asked_amount?: MoneyWire;
  /** G-COM-002-16: only a refund whose request ended while the provider paid nothing carries it. */
  readonly not_paid?: NotPaid;
  /**
   * G-COM-005-37: it is recorded as paid, and the provider said since that it failed. Nobody settled that yet, so
   * a page says that the refund is being checked, never that the money went back. The payer also reads it while a
   * refund whose record was taken back is said to be paid after all.
   */
  readonly in_question?: true;
  /**
   * Another refund gives this money back, or what is left of it, so nothing is owed for this one any more. The payer
   * reads it only beside `given_back_outside`, and never where a dispute keeps back what is promised.
   */
  readonly covered?: true;
  /** Staff only, beside `covered` or `failed_at` (sent again): what gives it back was paid, not only asked for. */
  readonly given_back?: true;
  /**
   * Staff only, beside `failed_at`: Fixora never asked for it, and its record was taken back (G-COM-005-42). It is
   * never sent again.
   */
  readonly taken_back?: true;
  /** Only beside `not_paid`, when others gave back a part of it since: what is left. */
  readonly still_owed_amount?: MoneyWire;
  /** G-COM-005-40: what two staff members recorded as given back for it another way than to the card. */
  readonly given_back_outside?: readonly GivenBackOutsideDto[];
  /** Staff only: every such record, oldest first, also the one that waits for a second person. */
  readonly outside_records?: readonly OutsideRecordDto[];
  /**
   * Staff only: how much can still be written down as given back another way, when a refund made by hand covers
   * something of this one (G-COM-005-47).
   */
  readonly outside_limit_amount?: MoneyWire;
  /** Staff only, beside `outside_limit_amount`: how much of it refunds made by hand cover. */
  readonly covered_by_hand_amount?: MoneyWire;
}

export interface GivenBackOutsideDto {
  readonly amount: MoneyWire;
  /** `YYYY-MM-DD`. */
  readonly given_back_on: string;
}

export interface OutsideRecordDto extends GivenBackOutsideDto {
  readonly id: string;
  /** `WAITING` for another staff member; `REPLACED` when a newer record took its place before anybody decided it. */
  readonly standing: 'WAITING' | 'CONFIRMED' | 'WITHDRAWN' | 'REPLACED';
  readonly reference: string;
  readonly proposed_by_user_id: string;
  readonly proposed_at: string;
  readonly confirmed_by_user_id: string | null;
  readonly confirmed_at: string | null;
  readonly withdrawn_by_user_id: string | null;
  readonly withdrawn_at: string | null;
}

/** A provider call as the requester sees it: what was asked and whether it is still waiting. */
export interface PendingRequestDto {
  readonly operation_id: string;
  readonly command: string;
  readonly asked_at: string;
  /** `WAITING` while no outcome is applied; `RESOLVED` once applied or handed to a person. */
  readonly status: 'WAITING' | 'RESOLVED';
}

export interface PaymentDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly state: string;
  readonly version: number;
  readonly currency: string;
  readonly state_changed_at: string;
  readonly created_at: string;
  readonly authorizations: readonly AuthorizationDto[];
  readonly capture: CaptureDto | null;
  readonly refunds: readonly RefundDto[];
  readonly requests: readonly PendingRequestDto[];
  readonly hold_release: HoldReleaseDto | null;
  readonly unfinished_work_charge: UnfinishedWorkChargeDto | null;
  readonly charge_difference: ChargeDifferenceDto | null;
  /**
   * The card is held, and something said that this hold was charged (G-COM-005-24): Fixora has recorded no charge,
   * asks for none, and two people check it. Only for a hold that stands; every other state says so already.
   */
  readonly charge_in_doubt: boolean;
  /**
   * G-COM-006-1: the card provider keeps this hold no longer, and nothing was charged. Present only then, and only
   * while the state still says that the card is authorized; never beside `charge_in_doubt`.
   */
  readonly hold_ended?: true;
  readonly dispute_return: DisputeReturnDto | null;
}

/**
 * G-COM-005-16: what the homeowner's bank gave back of a charge that two people recorded, when it was disputed.
 * `null` for every other payment: nothing is said about its disputes here.
 */
export interface DisputeReturnDto {
  /** A dispute was reported, and nobody can tell yet what it gave back. Until then nothing leaves. */
  readonly undecided: boolean;
  /** What the bank gave back; zero when nothing, and while it is not known. */
  readonly amount: MoneyWire;
}

/**
 * G-COM-005-16: two people recorded a charge that is not the ordinary one, for a job that goes on or was
 * completed. What the homeowner authorized is the measure; what was charged above it is owed back and leaves by a
 * refund. Nothing is charged again, and the company's pay for the job waits for a decision.
 */
export interface ChargeDifferenceDto {
  /** `OTHER_PAYMENT`: another payment of the job stands, so all of this charge is owed back. */
  readonly reason: 'APPROVED_PRICE' | 'OTHER_PAYMENT';
  /** What the homeowner authorized on this card. */
  readonly authorized: MoneyWire;
  /**
   * What is still owed back once every confirmed refund is counted, and what the bank gave back when the
   * homeowner disputed the charge; zero when nothing is.
   */
  readonly owed_back: MoneyWire;
  /** The homeowner disputed this charge, and it is not known yet what that gave back. Until then nothing leaves. */
  readonly dispute_undecided: boolean;
  /** Another payment of the job was charged already, so nothing about that one waits for this charge. */
  readonly other_payment_charged: boolean;
}

/**
 * FIX-COM-005 box 4: staff decided to charge a part or all of the hold for work that was started and not
 * completed. The charge itself is `capture`, once the provider made it. Never who decided it or why in words.
 * It also tells of a charge nobody decided: the hold was to be freed, and the provider had charged it.
 */
export interface UnfinishedWorkChargeDto {
  readonly amount: MoneyWire;
  /** `null` when nobody decided the charge. */
  readonly charged_for: ChargedFor | null;
  /** When it was decided; for a charge nobody decided, when the provider made it. */
  readonly decided_at: string;
}

/** G-COM-004-1 step 3: the hold of an ended job is being freed, or was freed. */
export type HoldReleaseDto = 'PENDING' | 'RELEASED';

/** The request to free the hold that stands, as staff see it: Fixora's own, or a staff decision's. */
export interface HoldReleaseRequestDto {
  readonly operation_id: string;
  readonly amount: MoneyWire;
  readonly asked_at: string;
  readonly resolution: string | null;
  readonly resolved_at: string | null;
  readonly reconciliation_item_id: string | null;
  /** What a staff-asked read showed once the provider had refused the request; `DECLINED`: it is gone. */
  readonly provider_read: IntentDto['provider_read'];
  readonly provider_answer: ProviderAnswerDto;
}

export interface FeeSplitDto {
  readonly payment_capture_id: string;
  readonly scope_version_id: string;
  readonly basis: MoneyWire;
  readonly rate_bps: number;
  readonly platform_fee: MoneyWire;
  readonly payee_amount: MoneyWire;
  readonly policy_name: string;
  readonly policy_version: number;
}

export interface RefundShownDto {
  readonly amount: MoneyWire;
  readonly needs_second_person: boolean;
  readonly read_by_user_id: string | null;
}

export interface IntentDto {
  readonly operation_id: string;
  readonly command: string;
  /** `AdjustAuthorization` asked for a new hold in place of the earlier one, not for a raise. */
  readonly replaces_hold?: true;
  readonly amount: MoneyWire;
  readonly asked_by_user_id: string;
  readonly asked_at: string;
  readonly resolution: string | null;
  readonly resolved_at: string | null;
  readonly reconciliation_item_id: string | null;
  /** The refund this request is for; `null` for every other request. */
  readonly refund_id: string | null;
  /**
   * G-COM-005-12, G-COM-005-13: what the provider's own record showed when a person last asked about
   * this charge or refund, whose request ended without a result, for a person to confirm; `null` when
   * nobody asked. For a hold of another amount than asked (G-COM-005-15) `DECLINED` says that it is gone.
   */
  readonly provider_read: {
    readonly id: string;
    readonly found: ClosedCallFinding;
    readonly read_at: string;
    /**
     * G-COM-005-44: only of a hold that was answered with "pending", and only when the read says what became of it:
     * made as asked, cancelled, or never completed. `found` is `NOTHING` for a hold that was made.
     */
    readonly hold_shown?: HoldShown;
  } | null;
  /**
   * G-COM-002-16: a request whose outcome nobody knows; `null` for every other one. From `possible_from` it
   * cannot arrive any more, and a read by one person that shows that nothing was taken can be confirmed by another.
   * `every_hold` (G-COM-005-15): a hold was told of and no single one can be asked about, so the read looks at
   * every hold of the payer since the request, and proves only that all of them are gone.
   */
  readonly not_taken: {
    readonly possible_from: string;
    readonly every_hold: boolean;
    readonly read: {
      readonly id: string;
      readonly nothing_taken: boolean;
      /**
       * The hold of a raise, the one that a request for a hold made itself, or every hold of `every_hold`, is gone
       * and was never charged. Confirming it also ends the payment, but not for a new hold: the earlier one stays.
       */
      readonly hold_gone: boolean;
      readonly read_at: string;
      readonly read_by_user_id: string;
    } | null;
  } | null;
  /**
   * G-COM-005-17: a refund that the newest read shows as paid and that can be confirmed: with which amount, and
   * whether that takes another person than the one who asked. `null` for every other request.
   */
  readonly refund_shown: RefundShownDto | null;
  /**
   * G-COM-005-37: the newest read shows a refund that is recorded as paid as failed. Another person than the one
   * who asked confirms it (`CONFIRM` of that read), which takes the record back. Left out for every other request.
   */
  readonly refund_failed?: { readonly read_by_user_id: string };
  /** When two people had seen at the provider that it took nothing; else `null`. */
  readonly not_taken_at: string | null;
  /** The second of them, who confirmed it: that person does not ask for a refund again (OD-COM-002-05). */
  readonly not_taken_by_user_id: string | null;
  readonly provider_answer: ProviderAnswerDto;
}

export interface ReconciliationItemDto {
  /** What the item is about, so that a page need not guess; no identifier and no person. */
  readonly about: ReconciliationItemSubject;
  /** The refund whose request the item is about; `null` for any other item. */
  readonly refund_id: string | null;
  /** Whether it tells of a dispute that the provider reported, also when the rules refused that report. */
  readonly about_dispute: boolean;
  /** About a request for a customer record, and the payer has one already: nothing waits for the request. */
  readonly record_held: boolean;
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly difference: MoneyWire;
  readonly detected_at: string;
  readonly resolved_by_user_id: string | null;
  readonly resolved_at: string | null;
  readonly version: number;
  /** Present while the item is open and one person cannot close it: two people end it (FIX-COM-005 box 4). */
  readonly outside?: OutsideSettlementDto;
}

/** FIX-COM-002 Part 12: a dispute as staff see it; never the provider's reference. */
export interface DisputeDto {
  readonly id: string;
  readonly amount: MoneyWire;
  readonly status: string;
  /** The provider's outcome (WON, LOST, OTHER), once it closed the dispute. */
  readonly outcome: string | null;
  readonly opened_at: string;
  readonly resolved_at: string | null;
}

/**
 * G-COM-005-5: what the provider showed when staff last asked for every dispute of the payment. Only
 * `ALL_WON` lets its payout go; any other finding says why not. Never a provider reference.
 */
export interface DisputeCheckDto {
  readonly finding: string;
  /** False once a later report took an `ALL_WON` away, and for every other finding. */
  readonly allows_payout: boolean;
  readonly checked_at: string;
}

/** FIX-OPSW-008: a payout of the payment, enough to find it; `getPayoutAsStaff` has the rest. */
export interface PaymentPayoutDto {
  readonly id: string;
  readonly state: string;
  readonly version: number;
  readonly amount: MoneyWire;
  readonly state_changed_at: string;
}

/**
 * FIX-COM-005 box 4: the payment ended without a charge, or its hold was kept because the job ended, and
 * something said that this hold was charged. No card can be entered for the job, or nothing decided about it.
 * The same for a payment that waits, once a read showed something that needs a second person.
 * `operation_id` is the request to ask the provider about; `null` when nobody can ask, because no single hold can
 * be named or its answer is still expected.
 */
export interface ReportedChargeDto {
  readonly operation_id: string | null;
  /** Who asked for the latest read: another person must confirm it. */
  readonly read_by_user_id: string | null;
  /** What that read showed of the hold; `HELD` only for a kept hold. */
  readonly shown: 'GONE' | 'HELD' | 'CHARGED' | null;
  /** What the provider charged, when it showed a charge: the confirmation records exactly this. */
  readonly charged_amount: MoneyWire | null;
  /**
   * How many of the holds that one request made are not settled yet: each is asked about by itself (ADR-0023 RH-16).
   * Left out when the request made one hold.
   */
  readonly holds_to_settle?: number;
}

export interface StaffPaymentDto extends PaymentDto {
  /**
   * An open item that names no payment tells of a provider report that Fixora could not match by itself, and the
   * report names a recorded hold of this payment, or disputes its charge. Present only then. It says where to look, and no command goes by it.
   */
  readonly unmatched_report_open?: true;
  /** Those items, oldest first, at most 50: `GetReconciliationStatus` lists them under the same ids. Present with the field above. */
  readonly unmatched_report_item_ids?: readonly string[];
  readonly reported_charge: ReportedChargeDto | null;
  /** Whether two staff members took the charge into the record from the provider's: no payout follows from it. */
  readonly recorded_charge: boolean;
  readonly hold_release_request: HoldReleaseRequestDto | null;
  /** Each hold that a new one took the place of, and what became of freeing it (ADR-0023 RH-12). */
  readonly replaced_hold_releases: readonly (HoldReleaseRequestDto & {
    /** The provider confirmed that the hold is gone, also when it had refused the request before. */
    readonly freed: boolean;
  })[];
  /** What staff decided about a kept hold, oldest first (FIX-COM-005 box 4). */
  readonly kept_hold_decisions: readonly KeptHoldDecisionDto[];
  readonly payer_user_id: string;
  readonly payee_organization_id: string;
  readonly fee_splits: readonly FeeSplitDto[];
  readonly intents: readonly IntentDto[];
  readonly reconciliation_items: readonly ReconciliationItemDto[];
  readonly disputes: readonly DisputeDto[];
  /** Null when nobody asked. */
  readonly dispute_check: DisputeCheckDto | null;
  /**
   * What a refund leaves aside while the provider's list lacks a dispute that Fixora knows: the most it can have
   * given back (G-COM-005-34 (b)). The rest of the charge can be refunded. Null for every other payment.
   */
  readonly dispute_left_aside: MoneyWire | null;
  /**
   * The request to ask about (`READ`) to have the provider's list of refunds read again: it did not agree with
   * Fixora's records, and nobody saw it agree since. Left out when there is none.
   */
  readonly refund_list_operation_id?: string;
  /**
   * FIX-COM-005 box 4: paid refunds in the provider's list that Fixora never asked for and nobody recorded, by the
   * newest look at it. Another person than the one who looked records one (`RECORD_FOUND_REFUND`, with its `id` as
   * the read and this request). Left out when there is none.
   */
  readonly found_refunds?: readonly {
    readonly id: string;
    readonly operation_id: string;
    readonly amount: MoneyWire;
    readonly read_at: string;
    readonly read_by_user_id: string;
  }[];
  /**
   * G-COM-005-42: refunds recorded that way that the newest look at the list shows as failed. Another person than
   * whoever looked and whoever recorded one takes it back (`TAKE_BACK_FOUND_REFUND`, with its `id` as the read and
   * this request). Left out when there is none.
   */
  readonly failed_found_refunds?: readonly {
    readonly id: string;
    readonly operation_id: string;
    readonly refund_id: string;
    readonly read_at: string;
    readonly read_by_user_id: string;
    readonly recorded_by_user_id: string;
  }[];
  /** Fixora's fee as the provider last showed it to staff (G-COM-005-41); left out while it never did. */
  readonly provider_platform_fee?: {
    readonly taken_amount: MoneyWire;
    readonly returned_amount: MoneyWire;
    readonly kept_amount: MoneyWire;
    readonly read_at: string;
  };
  readonly payouts: readonly PaymentPayoutDto[];
  /** True when the payment has more payouts than the answer lists. */
  readonly payouts_truncated: boolean;
}

export interface PaymentStatusDto {
  readonly work_order_id: string;
  readonly payment: {
    readonly id: string;
    readonly state: string;
    readonly version: number;
    readonly state_changed_at: string;
    /** Whether the hold can be raised to the newly approved price, or null: nothing to offer. */
    readonly hold_raise: HoldRaise | null;
    /**
     * G-HO-013-H5-1: set when that needs a new hold in place of the earlier one, also when the earlier one ran
     * out at the same price (`hold_raise` is null then). The page says that both may show before it asks.
     */
    readonly hold_replacement: {
      readonly reason: HoldReplacement['reason'];
      readonly standing: HoldRaise;
      readonly both_holds_may_show: boolean;
      /** Which cards the bank declined for this total; left out when the last request was not declined. */
      readonly method_not_accepted?: 'EARLIER_CARD' | 'ENTERED_CARD' | 'BOTH_CARDS';
    } | null;
    readonly hold_release: HoldReleaseDto | null;
  } | null;
  /**
   * Payments of the job that had ended and were found charged beside that one (G-COM-005-16): each is owed back
   * whole, and until then the job's own payment is not charged. Oldest first.
   */
  readonly charged_beside: readonly string[];
  /**
   * False where this deployment composes no payment provider: every command that needs one is refused
   * (`COMMERCE_PROVIDER_NOT_CONFIGURED`), so a page asks for no card. It says nothing about this payment.
   */
  readonly payment_available: boolean;
}

/** The facts a payment view is built from, read in one transaction. */
export interface PaymentFacts {
  readonly payment: Payment;
  readonly authorizations: readonly PaymentAuthorization[];
  readonly captures: readonly PaymentCapture[];
  readonly refunds: readonly Refund[];
  readonly intents: readonly ProviderCallIntent[];
  readonly keptHoldDecisions: readonly KeptHoldDecision[];
  /** What the charge is for, when two people took it into the record from the provider's (FIX-COM-005 box 4). */
  readonly recordedChargeJob: RecordedChargeJob | null;
  /**
   * The decision whose charge was made: with its fee, or recorded by two people exactly as staff decided it, only
   * its fee is not known (G-COM-005-21). It may have ended as one that took nothing, before a newer proposal was
   * written.
   */
  readonly decisionCarriedOut: string | null;
  readonly chargeInDoubt: boolean;
  /** The hold of a payment that is `AUTHORIZED` ended without a charge. */
  readonly holdEnded: boolean;
  /** Whether what the disputes gave back counts for a refund (G-COM-005-16, G-COM-005-34). */
  readonly disputesCounted: boolean;
  /** What those disputes gave back; `null` while nobody can tell. Zero when they are not counted. */
  readonly disputeReturn: Money | null;
  /** Whether another payment of the job was charged. */
  readonly otherPaymentCharged: boolean;
  /** The refunds whose requests ended while the provider paid nothing (`refundsNotPaidOf`). */
  readonly refundsNotPaid: ReadonlyMap<string, NotPaid>;
  /** Those of them for which nothing is owed any more, because of other refunds (`isRefundCovered`). */
  readonly refundsCovered: ReadonlySet<string>;
  /** Refunds recorded as paid that the provider said since to have failed (`isRefundInQuestion`). */
  readonly refundsInQuestion: ReadonlySet<string>;
  /** What is still owed for each of them, once others gave back a part (`amountsStillOwed`). */
  readonly refundsStillOwed: ReadonlyMap<string, Money>;
  /**
   * What two people can still write down as given back another way (`outsideRoom`), only for those of them of which a
   * refund made by hand covers something (G-COM-005-47).
   */
  readonly refundsRoomByHand: ReadonlyMap<string, OutsideRoom>;
  /** Those of them that refunds gave back that were paid, so that nothing can change it any more by itself. */
  readonly refundsGivenBack: ReadonlySet<string>;
}

export interface StaffPaymentFacts extends PaymentFacts {
  readonly reportedCharge: ReportedChargeDto | null;
  readonly unmatchedReportItems: readonly string[];
  /** The requests to free a replaced hold (ADR-0023 RH-12) whose hold is confirmed gone. */
  readonly freedReplacedHolds: ReadonlySet<string>;
  readonly splits: readonly FeeSplitRecord[];
  readonly items: readonly ReconciliationItem[];
  /** The open items that two people end, by the item's id. */
  readonly itemsOutside: ReadonlyMap<string, OutsideSettlementDto>;
  /** By the item's id. */
  readonly itemSubjects: ReadonlyMap<string, ReconciliationItemAbout>;
  readonly disputes: readonly Dispute[];
  /** The provider events that reported a dispute of this payment, by id. */
  readonly disputeEvents: ReadonlySet<string>;
  readonly disputeCheck: (DisputeCheck & { readonly stands: boolean }) | null;
  readonly platformFeeReading: PlatformFeeReading | null;
  /** `dispute_left_aside`. */
  readonly disputeLeftAside: Money | null;
  /** `found_refunds`. */
  readonly foundRefunds: readonly FoundRefund[];
  readonly failedFoundRefunds: readonly FailedFoundLook[];
  /** `refund_list_operation_id`. */
  readonly refundListToAsk: string | null;
  readonly paymentPayouts: readonly Payout[];
  readonly payoutsTruncated: boolean;
  /** What the provider answered to each intent, by its operation id. */
  readonly answers: ReadonlyMap<string, ProviderAnswerDto>;
  /** The latest read a person asked for, by operation id. */
  readonly reads: ReadonlyMap<string, ClosedCallRead>;
  /** The requests that may never have arrived, by operation id. */
  readonly notTaken: ReadonlyMap<string, NonNullable<IntentDto['not_taken']>>;
  /** The refunds that a read shows as paid and that nobody recorded yet, by operation id. */
  readonly refundsShown: ReadonlyMap<string, RefundShownDto>;
  /** The recorded refunds that their newest read shows as failed, by operation id (G-COM-005-37). */
  readonly refundsFailed: ReadonlyMap<string, NonNullable<IntentDto['refund_failed']>>;
}

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value === null ? null : iso(value));

interface RefundWords {
  readonly notPaid?: NotPaid | undefined;
  readonly stillOwed?: Money | undefined;
  readonly inQuestion?: boolean;
}

/**
 * A failed refund (FIX-COM-005) keeps the published status `REQUESTED` and says `failed_at`: a client
 * built before it reads a third status as a broken answer. `amount` is what was given back, so an older client
 * never shows money that did not move; `asked_amount` is there only when Fixora had asked for another one.
 * One that was not paid says so beside it.
 */
export const toRefundDto = (
  refund: Refund,
  { notPaid, stillOwed, inQuestion = false }: RefundWords,
): RefundDto =>
  Object.freeze({
    id: refund.id,
    payment_id: refund.paymentId,
    amount: toWire(refundedAmount(refund)),
    status: refund.status === 'FAILED' ? 'REQUESTED' : refund.status,
    requested_at: iso(refund.requestedAt),
    completed_at: isoOrNull(refund.completedAt),
    ...(refund.failedAt === null ? {} : { failed_at: iso(refund.failedAt) }),
    ...(equals(refundedAmount(refund), refund.amount)
      ? {}
      : { asked_amount: toWire(refund.amount) }),
    ...(notPaid !== undefined && refund.status === 'REQUESTED'
      ? {
          not_paid: notPaid,
          ...(stillOwed === undefined || isZero(stillOwed) || equals(stillOwed, refund.amount)
            ? {}
            : { still_owed_amount: toWire(stillOwed) }),
        }
      : {}),
    ...(inQuestion ? { in_question: true as const } : {}),
    ...givenBackOutside(refund),
  });

/** A record that nobody confirmed yet is for staff only. */
function givenBackOutside({ outside = [] }: Refund): Pick<RefundDto, 'given_back_outside'> {
  const confirmed = outside.filter((o) => o.confirmedAt !== null);
  return confirmed.length === 0
    ? {}
    : {
        given_back_outside: Object.freeze(
          confirmed.map((o) =>
            Object.freeze({ amount: toWire(o.amount), given_back_on: o.givenBackOn }),
          ),
        ),
      };
}

function outsideRecords({ outside = [] }: Refund): Pick<RefundDto, 'outside_records'> {
  if (outside.length === 0) return {};
  const waiting = outsideWaiting({ outside });
  return {
    outside_records: Object.freeze(
      outside.map((o) =>
        Object.freeze({
          id: o.id,
          standing:
            o.confirmedAt !== null
              ? ('CONFIRMED' as const)
              : o.withdrawnAt !== null
                ? ('WITHDRAWN' as const)
                : o === waiting
                  ? ('WAITING' as const)
                  : ('REPLACED' as const),
          amount: toWire(o.amount),
          given_back_on: o.givenBackOn,
          reference: o.reference,
          proposed_by_user_id: o.proposedByUserId,
          proposed_at: iso(o.proposedAt),
          confirmed_by_user_id: o.confirmedByUserId,
          confirmed_at: isoOrNull(o.confirmedAt),
          withdrawn_by_user_id: o.withdrawnByUserId,
          withdrawn_at: isoOrNull(o.withdrawnAt),
        }),
      ),
    ),
  };
}

/**
 * One whose record two people took back, and that nobody can call owed now: it was said to be paid after all, or
 * something else about it is open. A person has it; the card provider is not waited for.
 */
const isCheckedAgain = (refund: Refund, { notPaid }: RefundWords): boolean =>
  refund.status === 'REQUESTED' && refund.takenBackAt !== undefined && notPaid === undefined;

/**
 * Whether nothing is promised to the payer about a refund that was not paid: while the bank decides a dispute, and
 * once one of an ordinary charge gave money back, or may have. The payer of such a charge is not told what the bank
 * gave back (G-COM-005-34).
 */
const isNothingPromised = ({ payment, recordedChargeJob, disputeReturn: byBank }: PaymentFacts) =>
  payment.state === 'DISPUTED' ||
  (recordedChargeJob === null && (byBank === null || byBank.amountMinor > 0n));

/**
 * One refund as the payer reads it, in the list and by itself. What is left of it is there only while it is owed:
 * nothing is promised for one that is closed, or that another refund covers.
 */
export function toPayerRefundDto(refund: Refund, facts: PaymentFacts): RefundDto {
  // asked for by its id: nothing comes of it any more (G-COM-005-42)
  if (refund.isTakenOut)
    return Object.freeze({ ...toRefundDto(refund, {}), not_paid: 'CLOSED' as const });
  const notPaid = facts.refundsNotPaid.get(refund.id);
  const isClosed = facts.refundsCovered.has(refund.id) || isNothingPromised(facts);
  const shown = notPaid !== undefined && isClosed ? 'CLOSED' : notPaid;
  const words: RefundWords = {
    notPaid: shown,
    stillOwed: shown === 'OWED' ? facts.refundsStillOwed.get(refund.id) : undefined,
  };
  const dto = toRefundDto(refund, {
    ...words,
    inQuestion: facts.refundsInQuestion.has(refund.id) || isCheckedAgain(refund, words),
  });
  const covered =
    notPaid !== undefined &&
    dto.given_back_outside !== undefined &&
    facts.refundsCovered.has(refund.id) &&
    !isNothingPromised(facts);
  return covered ? Object.freeze({ ...dto, covered }) : dto;
}

/** For staff also one that another refund gave back since: closed, whether or not its item still is open. */
export function toStaffRefundDto(refund: Refund, facts: PaymentFacts): RefundDto {
  const { refundsNotPaid, refundsCovered, refundsStillOwed, refundsGivenBack } = facts;
  const covered = refund.status === 'REQUESTED' && refundsCovered.has(refund.id);
  const room = facts.refundsRoomByHand.get(refund.id);
  const records = {
    ...outsideRecords(refund),
    ...(room === undefined || refund.status !== 'REQUESTED'
      ? {}
      : {
          outside_limit_amount: toWire(add(room.owed, room.byHand)),
          covered_by_hand_amount: toWire(room.byHand),
        }),
  };
  const givenBack = {
    ...(refundsGivenBack.has(refund.id) ? { given_back: true as const } : {}),
    ...records,
  };
  if (refund.status === 'FAILED')
    return Object.freeze({
      ...toRefundDto(refund, { inQuestion: facts.refundsInQuestion.has(refund.id) }),
      ...givenBack,
      ...(refund.isTakenOut === true ? { taken_back: true as const } : {}),
    });
  return covered
    ? Object.freeze({
        ...toRefundDto(refund, { notPaid: 'CLOSED' }),
        covered: true,
        ...givenBack,
      })
    : Object.freeze({
        ...toRefundDto(refund, {
          notPaid: refundsNotPaid.get(refund.id),
          stillOwed: refundsStillOwed.get(refund.id),
          inQuestion: facts.refundsInQuestion.has(refund.id),
        }),
        ...records,
      });
}

/**
 * The refunds as the payer sees them: the one that replaced a failed one, not both; and one that was not paid
 * only while no later refund covers it, by itself or together with other later ones that are paid or on their way,
 * or when some of it was given back another way: nothing else tells the payer of that money.
 */
function refundsForPayer(facts: PaymentFacts): readonly RefundDto[] {
  const notPaid = (r: Refund) => r.status === 'REQUESTED' && facts.refundsNotPaid.has(r.id);
  const isTold = (r: Refund) => (r.outside ?? []).some((o) => o.confirmedAt !== null);
  return Object.freeze(
    facts.refunds
      .filter(
        (r) =>
          r.status !== 'FAILED' && (!notPaid(r) || !facts.refundsCovered.has(r.id) || isTold(r)),
      )
      .map((r) => toPayerRefundDto(r, facts)),
  );
}

/** A raise keeps the provider's reference of the hold; a new hold has its own. */
const isAnotherHold = (before: PaymentAuthorization | undefined, next: PaymentAuthorization) =>
  typeof before?.providerReference === 'string' &&
  next.providerReference !== null &&
  before.providerReference !== next.providerReference;

const holdsOf = (facts: PaymentFacts): readonly AuthorizationDto[] =>
  Object.freeze(
    [...facts.authorizations]
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
      .map((a, index, holds) =>
        Object.freeze({
          id: a.id,
          sequence_number: a.sequenceNumber,
          scope_version_id: a.scopeVersionId,
          amount: toWire(a.amount),
          authorized_at: iso(a.authorizedAt),
          ...(isAnotherHold(holds[index - 1], a) ? { replaces_hold: true as const } : {}),
        }),
      ),
  );

/**
 * The published state never gains a value: a client built before it reads an unknown state as a broken
 * answer (as `toRefundDto`). A payment whose hold is being freed still holds the card (`AUTHORIZED`); once
 * the hold is gone nothing is held (`CREATED`). `hold_release` says the rest, and the server refuses every
 * command on both.
 */
export function publishedStateOf(state: PaymentState): {
  readonly state: PaymentState;
  readonly hold_release: HoldReleaseDto | null;
} {
  if (state === 'VOID_PENDING') return { state: 'AUTHORIZED', hold_release: 'PENDING' };
  if (state === 'VOIDED') return { state: 'CREATED', hold_release: 'RELEASED' };
  return { state, hold_release: null };
}

const RELEASE = 'ReleaseAuthorization';
/** Every request but the releases of a hold, which have fields of their own. */
type AskedIntent = ProviderCallIntent & { readonly askedByUserId: string };
const askedByPerson = (intent: ProviderCallIntent): intent is AskedIntent =>
  intent.askedByUserId !== null && intent.command !== RELEASE;

/** The request to free the hold that stands: one that was taken back was never done, and never will be. */
const standingRelease = (facts: PaymentFacts): ProviderCallIntent | undefined =>
  facts.intents.find((i) => i.command === RELEASE && i.withdrawnAt === null);

function unfinishedWorkCharge(facts: PaymentFacts): UnfinishedWorkChargeDto | null {
  const capture = facts.captures[0];
  // the job goes on, was completed or is paid otherwise: `charge_difference` tells of the charge
  if (facts.recordedChargeJob !== null && facts.recordedChargeJob !== 'ENDED') return null;
  // the charge that staff decided was made as decided, also when it was first said to have taken nothing
  const asDecided =
    standingRelease(facts) !== undefined
      ? undefined
      : facts.keptHoldDecisions.find(({ id }) => id === facts.decisionCarriedOut);
  // the provider had charged the hold, while it was to be freed or nobody had decided: no one here did
  if (
    capture !== undefined &&
    asDecided === undefined &&
    (facts.recordedChargeJob === 'ENDED' || standingRelease(facts) !== undefined)
  ) {
    return Object.freeze({
      amount: toWire(capture.amount),
      charged_for: null,
      decided_at: iso(capture.capturedAt),
    });
  }
  const decided = asDecided ?? facts.keptHoldDecisions.find((d) => d.status === 'DECIDED');
  const charge = decided?.charge ?? null;
  if (charge === null || decided?.decidedAt === undefined || decided.decidedAt === null)
    return null;
  // the hold ended before it was charged: nothing is taken
  if (facts.payment.state === 'AUTH_FAILED') return null;
  // the request ended with a person: nobody knows what is charged, so no amount is given (as the company is
  // told, `outcomeOf` in contractor-payouts.ts)
  const withPerson = facts.intents.some(
    (i) => i.keptHoldDecisionId === decided.id && i.resolution === 'RECONCILIATION',
  );
  if (capture === undefined && withPerson) return null;
  return Object.freeze({
    amount: toWire(capture?.amount ?? charge.amount),
    charged_for: charge.chargedFor,
    decided_at: iso(decided.decidedAt),
  });
}

function chargeDifference(facts: PaymentFacts): ChargeDifferenceDto | null {
  const capture = facts.captures[0];
  const reason = facts.recordedChargeJob;
  if (capture === undefined || reason === null || reason === 'ENDED') return null;
  // a hold that Fixora never recorded: what it asked the provider to hold
  const authorized =
    latestHold(facts.authorizations)?.amount ??
    facts.intents.find((i) => i.providerOperation === 'authorize')?.amount;
  if (authorized === undefined) throw new Error('toPaymentDto: a charge without its request');
  // one that a person checks may not have arrived (G-COM-005-37)
  const given = facts.refunds
    .filter((r) => r.status === 'COMPLETED' && !facts.refundsInQuestion.has(r.id))
    .map(refundedAmount);
  given.push(outsideTotal(capture.amount.currency, facts.refunds));
  if (facts.disputeReturn !== null) given.push(facts.disputeReturn);
  const kept = sum(
    capture.amount.currency,
    reason === 'OTHER_PAYMENT' ? given : [...given, authorized],
  );
  const owed = compare(capture.amount, kept) > 0 ? subtract(capture.amount, kept) : null;
  return Object.freeze({
    reason,
    authorized: toWire(authorized),
    owed_back: toWire(owed ?? zero(capture.amount.currency)),
    dispute_undecided: facts.disputeReturn === null,
    other_payment_charged: facts.otherPaymentCharged,
  });
}

const disputeReturn = (facts: PaymentFacts): PaymentDto['dispute_return'] =>
  Object.freeze({
    undecided: facts.disputeReturn === null,
    amount: toWire(facts.disputeReturn ?? zero(facts.payment.currency)),
  });

export function toPaymentDto(facts: PaymentFacts): PaymentDto {
  const { payment } = facts;
  const capture = facts.captures[0];
  return Object.freeze({
    id: payment.id,
    work_order_id: payment.workOrderId,
    ...publishedStateOf(payment.state),
    version: payment.version,
    currency: payment.currency,
    state_changed_at: iso(payment.stateChangedAt),
    created_at: iso(payment.createdAt),
    // the payer sees what is held: nothing once the hold is gone
    authorizations: payment.state === 'VOIDED' ? Object.freeze([]) : holdsOf(facts),
    capture:
      capture === undefined
        ? null
        : Object.freeze({
            id: capture.id,
            amount: toWire(capture.amount),
            captured_at: iso(capture.capturedAt),
          }),
    unfinished_work_charge: unfinishedWorkCharge(facts),
    charge_difference: chargeDifference(facts),
    charge_in_doubt: facts.chargeInDoubt,
    ...(facts.holdEnded ? { hold_ended: true as const } : {}),
    dispute_return: facts.recordedChargeJob === null ? null : disputeReturn(facts),
    refunds: refundsForPayer(facts),
    requests: Object.freeze(
      facts.intents.filter(askedByPerson).map((intent) =>
        Object.freeze({
          operation_id: intent.operationId,
          command: intent.command,
          asked_at: iso(intent.askedAt),
          status: intent.resolution === null ? ('WAITING' as const) : ('RESOLVED' as const),
        }),
      ),
    ),
  });
}

function answerTo(facts: StaffPaymentFacts, operationId: string): ProviderAnswerDto {
  const found = facts.answers.get(operationId);
  if (found === undefined) throw new Error('toStaffPaymentDto: an intent has no provider answer');
  return found;
}

function subjectOf(facts: StaffPaymentFacts, itemId: string): ReconciliationItemAbout {
  const found = facts.itemSubjects.get(itemId);
  if (found === undefined) throw new Error('toStaffPaymentDto: an item without its subject');
  return found;
}

const outsideOf = (facts: StaffPaymentFacts, itemId: string) => {
  const outside = facts.itemsOutside.get(itemId);
  return outside === undefined ? {} : { outside };
};

const toProviderRead = (read: ClosedCallRead | undefined): IntentDto['provider_read'] =>
  read === undefined
    ? null
    : Object.freeze({
        id: read.id,
        found: read.finding,
        read_at: iso(read.readAt),
        ...(read.holdShown === null ? {} : { hold_shown: read.holdShown }),
      });

const toReleaseRequest = (
  facts: StaffPaymentFacts,
  release: ProviderCallIntent,
): HoldReleaseRequestDto =>
  Object.freeze({
    operation_id: release.operationId,
    amount: toWire(release.amount),
    asked_at: iso(release.askedAt),
    resolution: release.resolution,
    resolved_at: isoOrNull(release.resolvedAt),
    reconciliation_item_id: release.reconciliationItemId,
    provider_read: toProviderRead(facts.reads.get(release.operationId)),
    provider_answer: answerTo(facts, release.operationId),
  });

const toPlatformFeeReading = ({ taken, returned, readAt }: PlatformFeeReading) =>
  Object.freeze({
    taken_amount: toWire(taken),
    returned_amount: toWire(returned),
    kept_amount: toWire(subtract(taken, returned)),
    read_at: iso(readAt),
  });

export function toStaffPaymentDto(facts: StaffPaymentFacts): StaffPaymentDto {
  const release = standingRelease(facts);
  return Object.freeze({
    ...toPaymentDto(facts),
    authorizations: holdsOf(facts),
    hold_release_request: release === undefined ? null : toReleaseRequest(facts, release),
    replaced_hold_releases: Object.freeze(
      facts.intents.filter(isReplacedHoldRelease).map((i) =>
        Object.freeze({
          ...toReleaseRequest(facts, i),
          freed: facts.freedReplacedHolds.has(i.operationId),
        }),
      ),
    ),
    refunds: Object.freeze(facts.refunds.map((r) => toStaffRefundDto(r, facts))),
    reported_charge: facts.reportedCharge,
    ...(facts.unmatchedReportItems.length === 0
      ? {}
      : {
          unmatched_report_open: true as const,
          unmatched_report_item_ids: facts.unmatchedReportItems,
        }),
    recorded_charge: facts.recordedChargeJob !== null,
    dispute_return: facts.disputesCounted ? disputeReturn(facts) : null,
    kept_hold_decisions: Object.freeze(
      facts.keptHoldDecisions.map((decision) =>
        toKeptHoldDecisionDto(
          // its request was said to have taken nothing, and it did: staff read what was decided, and no end
          decision.id === facts.decisionCarriedOut && decision.status === 'NOT_CHARGED'
            ? { ...decision, status: 'DECIDED', endedAt: null }
            : decision,
        ),
      ),
    ),
    ...(facts.refundListToAsk === null ? {} : { refund_list_operation_id: facts.refundListToAsk }),
    ...(facts.foundRefunds.length === 0
      ? {}
      : {
          found_refunds: Object.freeze(
            facts.foundRefunds.map((found) =>
              Object.freeze({
                id: found.id,
                operation_id: found.operationId,
                amount: toWire(found.amount),
                read_at: iso(found.startedAt),
                read_by_user_id: found.readByUserId,
              }),
            ),
          ),
        }),
    ...(facts.failedFoundRefunds.length === 0
      ? {}
      : {
          failed_found_refunds: Object.freeze(
            facts.failedFoundRefunds.map((look) =>
              Object.freeze({
                id: look.id,
                operation_id: look.operationId,
                refund_id: look.refundId,
                read_at: iso(look.startedAt),
                read_by_user_id: look.readByUserId,
                recorded_by_user_id: look.recordedByUserId,
              }),
            ),
          ),
        }),
    ...(facts.platformFeeReading === null
      ? {}
      : { provider_platform_fee: toPlatformFeeReading(facts.platformFeeReading) }),
    payer_user_id: facts.payment.payerUserId,
    payee_organization_id: facts.payment.payeeOrganizationId,
    fee_splits: Object.freeze(
      facts.splits.map((s) =>
        Object.freeze({
          payment_capture_id: s.platformFee.paymentCaptureId,
          scope_version_id: s.platformFee.scopeVersionId,
          basis: toWire(s.platformFee.basis),
          rate_bps: Number(s.platformFee.rate.bps),
          platform_fee: toWire(s.platformFee.amount),
          payee_amount: toWire(s.payeeAmount.amount),
          policy_name: s.platformFee.policyName,
          policy_version: s.platformFee.policyVersion,
        }),
      ),
    ),
    intents: Object.freeze(
      facts.intents.filter(askedByPerson).map((i) => {
        const failed = facts.refundsFailed.get(i.operationId);
        return Object.freeze({
          operation_id: i.operationId,
          command: i.command,
          ...(i.providerOperation === 'replaceAuthorization'
            ? { replaces_hold: true as const }
            : {}),
          amount: toWire(i.amount),
          asked_by_user_id: i.askedByUserId,
          asked_at: iso(i.askedAt),
          resolution: i.resolution,
          resolved_at: isoOrNull(i.resolvedAt),
          reconciliation_item_id: i.reconciliationItemId,
          refund_id: i.refundId,
          provider_read: toProviderRead(facts.reads.get(i.operationId)),
          not_taken: facts.notTaken.get(i.operationId) ?? null,
          not_taken_at: isoOrNull(i.notTakenAt),
          not_taken_by_user_id: i.notTakenByUserId,
          refund_shown: facts.refundsShown.get(i.operationId) ?? null,
          ...(failed === undefined ? {} : { refund_failed: failed }),
          provider_answer: answerTo(facts, i.operationId),
        });
      }),
    ),
    reconciliation_items: Object.freeze(
      facts.items.map((item) =>
        Object.freeze({
          about: subjectOf(facts, item.id).about,
          refund_id: subjectOf(facts, item.id).refundId,
          record_held: subjectOf(facts, item.id).recordHeld,
          about_dispute:
            item.providerEventId !== null && facts.disputeEvents.has(item.providerEventId),
          id: item.id,
          kind: item.kind,
          status: item.status,
          difference: toWire(item.difference),
          detected_at: iso(item.detectedAt),
          resolved_by_user_id: item.resolvedByUserId,
          resolved_at: isoOrNull(item.resolvedAt),
          version: item.version,
          ...outsideOf(facts, item.id),
        }),
      ),
    ),
    disputes: Object.freeze(
      facts.disputes.map((d) =>
        Object.freeze({
          id: d.id,
          amount: toWire(d.amount),
          status: d.status,
          outcome: d.outcome,
          opened_at: iso(d.openedAt),
          resolved_at: isoOrNull(d.resolvedAt),
        }),
      ),
    ),
    dispute_left_aside: facts.disputeLeftAside === null ? null : toWire(facts.disputeLeftAside),
    dispute_check:
      facts.disputeCheck === null
        ? null
        : Object.freeze({
            finding: facts.disputeCheck.finding,
            allows_payout: facts.disputeCheck.stands,
            checked_at: iso(facts.disputeCheck.startedAt),
          }),
    payouts: Object.freeze(
      facts.paymentPayouts.map((p) =>
        Object.freeze({
          id: p.id,
          state: p.state,
          version: p.version,
          amount: toWire(p.amount),
          state_changed_at: iso(p.stateChangedAt),
        }),
      ),
    ),
    payouts_truncated: facts.payoutsTruncated,
  });
}
