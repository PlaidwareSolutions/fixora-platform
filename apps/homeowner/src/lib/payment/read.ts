import type { Money } from '@fixora/money';

import { serverHeldText } from '../text-bound';
import { type PriceView, readAmount, readOwedBack, readPrice } from './money';

/**
 * What the payment page reads (FIX-HO-013 D-3): allowlists over `PaymentStatusResponse`,
 * `PaymentResponse` and `CurrentScopeResponse`. Only ids, the state word, versions, the currency,
 * amounts (through `@fixora/money`), instants, the provider requests' WAITING or RESOLVED and the
 * scope words with its price leave this module. A body naming another work order or payment, an
 * unknown state, an amount in another currency, or any part this app cannot read whole makes the
 * whole read unreadable; nothing is dropped silently. The payment read carries no provider
 * reference, token or card field (its contract), and none would be copied if it did.
 */

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

/** The payment states of the contract (`PaymentResponse.state`), each with its own words. */
export const PAYMENT_STATES = Object.freeze([
  'CREATED',
  'AUTHORIZATION_PENDING',
  'AUTHORIZED',
  'AUTH_FAILED',
  'CAPTURE_PENDING',
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
] as const);
export type PaymentState = (typeof PAYMENT_STATES)[number];
const isState = (value: unknown): value is PaymentState =>
  typeof value === 'string' && (PAYMENT_STATES as readonly string[]).includes(value);

/** The hold of an ended job is being freed, or was freed (`hold_release`; G-COM-004-1 step 3). */
export type HoldRelease = 'PENDING' | 'RELEASED';
const isHoldRelease = (value: unknown): value is HoldRelease =>
  value === 'PENDING' || value === 'RELEASED';

/** What was charged of the hold of a job that ended unfinished (`unfinished_work_charge`; FIX-COM-005 box 4). */
export const CHARGED_FOR = Object.freeze(['WORK', 'MATERIALS', 'WORK_AND_MATERIALS'] as const);
export type ChargedFor = (typeof CHARGED_FOR)[number];
const isChargedFor = (value: unknown): value is ChargedFor =>
  typeof value === 'string' && (CHARGED_FOR as readonly string[]).includes(value);

export interface UnfinishedChargeView {
  readonly amount: Money;
  /** `null`: nobody at Fixora decided it: the card provider charged the hold. */
  readonly chargedFor: ChargedFor | null;
  readonly decidedAt: string;
}

/** What the person's bank gave back of a recorded charge that was disputed (`dispute_return`; G-COM-005-16). */
export interface BankReturnView {
  /** Nobody can tell yet what the dispute gave back. Until then nothing leaves. */
  readonly undecided: boolean;
  /** `null` when nothing, and while it is not known. */
  readonly amount: Money | null;
}

/** Why a recorded charge is not the ordinary one (`charge_difference.reason`; G-COM-005-16). */
export const DIFFERENCE_REASONS = Object.freeze(['APPROVED_PRICE', 'OTHER_PAYMENT'] as const);
export type DifferenceReason = (typeof DIFFERENCE_REASONS)[number];
const isDifferenceReason = (value: unknown): value is DifferenceReason =>
  typeof value === 'string' && (DIFFERENCE_REASONS as readonly string[]).includes(value);

export interface ChargeDifferenceView {
  readonly reason: DifferenceReason;
  readonly authorized: Money;
  /** What is still owed back, as the server states it; `null` when nothing is. */
  readonly owedBack: Money | null;
  /** The charge was disputed, and it is not known yet what that gave back. Until then nothing leaves. */
  readonly undecided: boolean;
  /** Another payment for the same work was charged already, so nothing about that one waits. */
  readonly otherCharged: boolean;
}

/** The contract's bound of the scope words (`work_description`, as FIX-HO-011's `read.ts`). */
const MAX_WORK_DESCRIPTION = 4000;

/** Where raising the hold to a newly approved price stands (`hold_raise` of the contract; H-5). */
export const HOLD_RAISES = Object.freeze(['NEEDED', 'WAITING', 'NOT_RAISED', 'CHECKING'] as const);
export type HoldRaise = (typeof HOLD_RAISES)[number];
const isHoldRaise = (value: unknown): value is HoldRaise =>
  typeof value === 'string' && (HOLD_RAISES as readonly string[]).includes(value);

/** Why a new hold takes the place of the one on the card (`hold_replacement`; G-HO-013-H5-1). */
export const NEW_HOLD_REASONS = Object.freeze(['NEW_TOTAL', 'HOLD_RAN_OUT'] as const);
export const REFUSED_CARDS = Object.freeze(['EARLIER_CARD', 'ENTERED_CARD', 'BOTH_CARDS'] as const);
export interface NewHoldView {
  readonly reason: (typeof NEW_HOLD_REASONS)[number];
  /** The earlier hold still stands, so the bank may show two for a short time: said before the person asks. */
  readonly bothMayShow: boolean;
  /** Which cards were declined for this total; absent when the last request was not declined. */
  readonly cardNotAccepted?: (typeof REFUSED_CARDS)[number];
}
const isNewHoldReason = (value: unknown): value is NewHoldView['reason'] =>
  typeof value === 'string' && (NEW_HOLD_REASONS as readonly string[]).includes(value);

/** The server's word about the raise with the payment version it was read at: they go together. */
export interface RaiseView {
  readonly standing: HoldRaise;
  readonly paymentId: string;
  readonly version: number;
  /** Set when the card provider makes a new hold; absent: the hold on the card is raised. */
  readonly newHold?: NewHoldView;
}

export type StatusAnswer =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'payment';
      readonly id: string;
      readonly state: PaymentState;
      /** Another version of the payment itself: it moved between the two reads. */
      readonly version: number;
      readonly raise: RaiseView | null;
      /** Earlier payments of the same work that had ended and were found charged, oldest first. */
      readonly chargedBeside: readonly string[];
      /** The job ended: its hold is being freed or was freed. */
      readonly ended?: true;
    }
  | { readonly kind: 'unreadable' };

/** Whether the server says that it takes no payment at all. Absent: an API older than this page, as before. */
export const saysPaymentOff = (raw: unknown): boolean =>
  isRecord(raw) && own(raw, 'payment_available') === false;

/** `PaymentStatusResponse`: the newest payment of the work order, or none. */
export function parsePaymentStatus(raw: unknown, workOrderId: string): StatusAnswer {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) {
    return { kind: 'unreadable' };
  }
  const payment = own(raw, 'payment');
  if (payment === null) return { kind: 'none' };
  if (!isRecord(payment)) return { kind: 'unreadable' };
  const id = own(payment, 'id');
  const state = own(payment, 'state');
  const version = own(payment, 'version');
  // absent: an API older than this page, which offers nothing then (H-5)
  const raise = own(payment, 'hold_raise') ?? null;
  if (!isId(id) || !isState(state) || !isVersion(version)) return { kind: 'unreadable' };
  if (raise !== null && !isHoldRaise(raise)) return { kind: 'unreadable' };
  // absent: an API older than this page, which records no such charge
  const beside = own(raw, 'charged_beside') ?? [];
  if (!Array.isArray(beside) || !(beside as unknown[]).every(isId)) return { kind: 'unreadable' };
  const chargedBeside = Object.freeze([...(beside as string[])]);
  // the job ended and its hold is being freed or was freed: no card is taken for it any more
  const ended = (own(payment, 'hold_release') ?? null) === null ? {} : { ended: true as const };
  // absent: an API older than this page, which only raises a hold
  const rawNew = own(payment, 'hold_replacement') ?? null;
  if (rawNew === null) {
    return Object.freeze({
      kind: 'payment',
      id,
      state,
      version,
      raise: raise === null ? null : Object.freeze({ standing: raise, paymentId: id, version }),
      chargedBeside,
      ...ended,
    });
  }
  if (!isRecord(rawNew)) return { kind: 'unreadable' };
  const reason = own(rawNew, 'reason');
  const standing = own(rawNew, 'standing');
  const bothMayShow = own(rawNew, 'both_holds_may_show');
  if (!isNewHoldReason(reason) || !isHoldRaise(standing) || typeof bothMayShow !== 'boolean') {
    return { kind: 'unreadable' };
  }
  // absent: the last request was not declined, or an API older than this page
  const notAccepted = REFUSED_CARDS.find((card) => card === own(rawNew, 'method_not_accepted'));
  const newHold = Object.freeze({
    reason,
    bothMayShow,
    ...(notAccepted === undefined ? {} : { cardNotAccepted: notAccepted }),
  });
  return Object.freeze({
    kind: 'payment',
    id,
    state,
    version,
    raise: Object.freeze({ standing, paymentId: id, version, newHold }),
    chargedBeside,
    ...ended,
  });
}

export interface HoldView {
  readonly sequence: number;
  readonly amount: Money;
  readonly at: string;
  /** A new hold in place of the one before it, not a raise of it: the bank may show both for a short time. */
  readonly isNewHold: boolean;
}

export interface RefundView {
  readonly amount: Money;
  readonly completed: boolean;
  readonly requestedAt: string;
  readonly completedAt: string | null;
  /** It did not go through, and no later refund covers it. `OWED`: Fixora still has to give it back. */
  readonly notPaid: 'OWED' | 'CLOSED' | null;
  /** Another refund gives this money back, or what is left of it. */
  readonly covered: boolean;
  /** What the card provider said about it disagrees with Fixora's record: a person checks it (G-COM-005-37). */
  readonly inQuestion: boolean;
  /** Only while it is owed, once another refund gave back a part of it: what is left. */
  readonly stillOwed: Money | null;
  /** What Fixora gave back for it another way than to the card, which two people recorded (G-COM-005-40). */
  readonly otherWay: readonly { readonly amount: Money; readonly day: string }[];
}

export interface PaymentView {
  readonly id: string;
  readonly state: PaymentState;
  /** Not null: the job ended, `state` says only what is held, and nothing can be done here. */
  readonly release: HoldRelease | null;
  /** Sent back as `expected_version` by the authorization. */
  readonly version: number;
  /** The holds the provider confirmed, oldest first (more than one: the hold was raised, or a new one took its place). */
  readonly holds: readonly HoldView[];
  readonly capture: { readonly amount: Money; readonly at: string } | null;
  readonly refunds: readonly RefundView[];
  /** Fixora decided to charge this for work that was begun and not completed; null otherwise. */
  readonly unfinishedCharge: UnfinishedChargeView | null;
  /** The recorded charge is not the ordinary one: what was authorized, and what is owed back; null otherwise. */
  readonly difference: ChargeDifferenceView | null;
  /** The card is held, and something said that this hold was charged: two people at Fixora check it. */
  readonly chargeInDoubt: boolean;
  /** The card provider keeps the hold no longer, and nothing was charged (`hold_ended`; G-COM-006-1). */
  readonly holdEnded: boolean;
  /** What the person's bank gave back of a recorded charge; `null` for every other payment. */
  readonly bankReturn: BankReturnView | null;
  /** Whether any provider request of the payment still waits for its answer (WAITING). */
  readonly waiting: boolean;
}

export type PaymentAnswer =
  { readonly kind: 'payment'; readonly view: PaymentView } | { readonly kind: 'unreadable' };

/** `PaymentResponse` through the allowlist. */
export function parsePayment(raw: unknown, paymentId: string, workOrderId: string): PaymentAnswer {
  const bad = { kind: 'unreadable' } as const;
  if (!isRecord(raw)) return bad;
  if (!sameId(own(raw, 'id'), paymentId) || !sameId(own(raw, 'work_order_id'), workOrderId)) {
    return bad;
  }
  const state = own(raw, 'state');
  const version = own(raw, 'version');
  const currency = own(raw, 'currency');
  if (!isState(state) || !isVersion(version) || typeof currency !== 'string') return bad;
  // absent: an API older than this page, which frees no hold
  const release = own(raw, 'hold_release') ?? null;
  if (release !== null && !isHoldRelease(release)) return bad;

  const rawHolds = own(raw, 'authorizations');
  if (!Array.isArray(rawHolds)) return bad;
  const holds: HoldView[] = [];
  for (const item of rawHolds as unknown[]) {
    if (!isRecord(item)) return bad;
    const sequence = own(item, 'sequence_number');
    const amount = readAmount(own(item, 'amount'), currency);
    const at = own(item, 'authorized_at');
    if (!isVersion(sequence) || amount === undefined || !isInstant(at)) return bad;
    const isNewHold = own(item, 'replaces_hold') === true;
    holds.push(Object.freeze({ sequence, amount, at, isNewHold }));
  }
  holds.sort((a, b) => a.sequence - b.sequence);

  const rawCapture = own(raw, 'capture');
  let capture: PaymentView['capture'] = null;
  if (rawCapture !== null) {
    if (!isRecord(rawCapture)) return bad;
    const amount = readAmount(own(rawCapture, 'amount'), currency);
    const at = own(rawCapture, 'captured_at');
    if (amount === undefined || !isInstant(at)) return bad;
    capture = Object.freeze({ amount, at });
  }

  const rawRefunds = own(raw, 'refunds');
  if (!Array.isArray(rawRefunds)) return bad;
  const refunds: RefundView[] = [];
  for (const item of rawRefunds as unknown[]) {
    if (!isRecord(item) || !sameId(own(item, 'payment_id'), paymentId)) return bad;
    const amount = readAmount(own(item, 'amount'), currency);
    const status = own(item, 'status');
    const requestedAt = own(item, 'requested_at');
    const completedAt = own(item, 'completed_at');
    const notPaid = own(item, 'not_paid');
    // absent: nothing gave back a part of it, or an API older than this page
    const rawStillOwed = own(item, 'still_owed_amount') ?? null;
    const stillOwed = rawStillOwed === null ? null : readAmount(rawStillOwed, currency);
    if (amount === undefined || stillOwed === undefined || !isInstant(requestedAt)) return bad;
    if (status !== 'REQUESTED' && status !== 'COMPLETED') return bad;
    if (completedAt !== null && !isInstant(completedAt)) return bad;
    // absent: nothing was given back another way, or an API older than this page
    const rawOtherWay = own(item, 'given_back_outside') ?? [];
    if (!Array.isArray(rawOtherWay)) return bad;
    const otherWay: RefundView['otherWay'][number][] = [];
    for (const one of rawOtherWay as unknown[]) {
      if (!isRecord(one)) return bad;
      const given = readAmount(own(one, 'amount'), currency);
      const day = own(one, 'given_back_on');
      if (given === undefined || typeof day !== 'string' || !isInstant(`${day}T00:00:00.000Z`)) {
        return bad;
      }
      otherWay.push(Object.freeze({ amount: given, day }));
    }
    refunds.push(
      Object.freeze({
        amount,
        completed: status === 'COMPLETED',
        requestedAt,
        completedAt: completedAt,
        // absent: paid, on its way, or an API older than this page
        notPaid: notPaid === 'OWED' || notPaid === 'CLOSED' ? notPaid : null,
        covered: own(item, 'covered') === true,
        inQuestion: own(item, 'in_question') === true,
        stillOwed,
        otherWay: Object.freeze(otherWay),
      }),
    );
  }

  // absent: an API older than this page, which charges nothing for an unfinished job
  const rawUnfinished = own(raw, 'unfinished_work_charge') ?? null;
  let unfinishedCharge: UnfinishedChargeView | null = null;
  if (rawUnfinished !== null) {
    if (!isRecord(rawUnfinished)) return bad;
    const amount = readAmount(own(rawUnfinished, 'amount'), currency);
    const chargedFor = own(rawUnfinished, 'charged_for');
    const decidedAt = own(rawUnfinished, 'decided_at');
    if (chargedFor !== null && !isChargedFor(chargedFor)) return bad;
    if (amount === undefined || !isInstant(decidedAt)) return bad;
    unfinishedCharge = Object.freeze({ amount, chargedFor, decidedAt });
  }

  // absent: an API older than this page, which records no such charge
  const rawDifference = own(raw, 'charge_difference') ?? null;
  let difference: ChargeDifferenceView | null = null;
  if (rawDifference !== null) {
    if (!isRecord(rawDifference) || capture === null) return bad;
    const reason = own(rawDifference, 'reason');
    const authorized = readAmount(own(rawDifference, 'authorized'), currency);
    const owedBack = readOwedBack(own(rawDifference, 'owed_back'), currency);
    const undecided = own(rawDifference, 'dispute_undecided');
    const otherCharged = own(rawDifference, 'other_payment_charged');
    if (!isDifferenceReason(reason) || authorized === undefined || owedBack === undefined)
      return bad;
    if (typeof undecided !== 'boolean' || typeof otherCharged !== 'boolean') return bad;
    difference = Object.freeze({ reason, authorized, owedBack, undecided, otherCharged });
  }

  // absent: an API older than this page, which says nothing about it
  const chargeInDoubt = own(raw, 'charge_in_doubt') ?? false;
  if (typeof chargeInDoubt !== 'boolean') return bad;
  // sent only when the hold ended
  const holdEnded = own(raw, 'hold_ended') ?? false;
  if (typeof holdEnded !== 'boolean') return bad;
  // absent: an API older than this page, which says nothing of it
  const rawReturn = own(raw, 'dispute_return') ?? null;
  let bankReturn: BankReturnView | null = null;
  if (rawReturn !== null) {
    if (!isRecord(rawReturn)) return bad;
    const undecided = own(rawReturn, 'undecided');
    const amount = readOwedBack(own(rawReturn, 'amount'), currency);
    if (typeof undecided !== 'boolean' || amount === undefined) return bad;
    bankReturn = Object.freeze({ undecided, amount });
  }

  const rawRequests = own(raw, 'requests');
  if (!Array.isArray(rawRequests)) return bad;
  let waiting = false;
  for (const item of rawRequests as unknown[]) {
    if (!isRecord(item)) return bad;
    const status = own(item, 'status');
    if (status !== 'WAITING' && status !== 'RESOLVED') return bad;
    if (status === 'WAITING') waiting = true;
  }

  return {
    kind: 'payment',
    view: Object.freeze({
      id: paymentId,
      state,
      release,
      version,
      holds: Object.freeze(holds),
      capture,
      refunds: Object.freeze(refunds),
      unfinishedCharge,
      difference,
      chargeInDoubt,
      holdEnded,
      bankReturn,
      waiting,
    }),
  };
}

/** The scope being authorized: the current version's words and, when the server holds one, its price. */
export interface AuthorizedScopeView {
  /** The approved scope version: a hold names it, so that nobody agrees to a price they did not see. */
  readonly id: string;
  readonly text: string;
  readonly price: PriceView | null;
  /** A change waits for the homeowner's answer: until then the server takes no card for this work. */
  readonly changeWaits?: true;
}

export type ScopeAnswer =
  | { readonly kind: 'scope'; readonly view: AuthorizedScopeView | null }
  | { readonly kind: 'unreadable' };

/** `CurrentScopeResponse`: only `current`'s words and `price` (null while no version is current). */
export function parseAuthorizedScope(raw: unknown, workOrderId: string): ScopeAnswer {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) {
    return { kind: 'unreadable' };
  }
  const current = own(raw, 'current');
  if (current === null) return { kind: 'scope', view: null };
  if (!isRecord(current) || !sameId(own(current, 'work_order_id'), workOrderId)) {
    return { kind: 'unreadable' };
  }
  const text = serverHeldText(own(current, 'work_description'), MAX_WORK_DESCRIPTION);
  const id = own(current, 'id');
  if (!isId(id) || text === undefined) return { kind: 'unreadable' };
  const rawPrice = own(current, 'price');
  let price: PriceView | null = null;
  if (rawPrice !== null) {
    const read = readPrice(rawPrice);
    if (read === undefined) return { kind: 'unreadable' };
    price = read;
  }
  const waits = own(raw, 'pending_change');
  const changeWaits = waits !== null && waits !== undefined;
  return {
    kind: 'scope',
    view: Object.freeze({ id, text, price, ...(changeWaits ? { changeWaits } : {}) }),
  };
}
