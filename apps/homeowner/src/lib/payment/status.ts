import type { ClientSettings } from '../settings';
import type { PaymentAsk, ServicePayment } from './load';
import { howMuchBack, orderOf } from './money';
import type { ChargedFor, HoldRaise, PaymentState, PaymentView, RaiseView } from './read';

/**
 * The plain-words payment status (FIX-HO-013 D-4, D-5, D-10, D-11; OD-W6-19 option A): a total copy
 * table from the server's payment state, what the page offers, and when it asks again. Every word
 * comes from the server's state or its amounts: nothing here infers a payment from the browser, and
 * no time or outcome is promised. Every sentence is a draft (OD-W6-12).
 */

/** OD-W6-12: counsel has not answered; the payment page ends with this and "(Placeholder)". */
export const BEING_PREPARED = 'The final wording of this page is being prepared.';

/**
 * OD-W6-12 placeholder (fails closed): the payment wording is shown in Development and Staging only;
 * a production build shows none of it and offers nothing. Counsel's wording lifts this gate.
 */
export function paymentWordingShown(appEnv: ClientSettings['appEnv']): boolean {
  return appEnv === 'development' || appEnv === 'staging';
}

export interface StatusCopy {
  readonly title: string;
  readonly text: string;
  /** The page names the support contact beside this state (a person is the backstop, OD-W6-19 A). */
  readonly support: boolean;
}

/**
 * `checking`: an unclear authorization. `chargeChecking`: a charge that a person at Fixora has. `refundChecking`: a
 * refund that Fixora recorded as paid and that the card provider said since had failed.
 */
export type PaymentCopyKey = PaymentState | 'checking' | 'chargeChecking' | 'refundChecking';

/** Each server state's words. A state the contract adds fails `status.test.ts` until placed. */
export const STATUS_COPY: Readonly<Record<PaymentCopyKey, StatusCopy>> = Object.freeze({
  CREATED: {
    title: 'Not authorized yet',
    text: 'Fixora holds no authorization from your card for this work.',
    support: false,
  },
  AUTHORIZATION_PENDING: {
    title: 'Waiting for the card provider',
    text: 'Fixora asked the card provider to authorize your card and is waiting for its answer. Nothing is confirmed yet.',
    // the wait can last until a person looks at it, so somebody to ask is always named
    support: true,
  },
  // AUTHORIZATION_PENDING with no request waiting: the answer was unclear and went to a person (F6)
  checking: {
    title: 'A person at Fixora is checking this payment',
    text: 'Fixora did not get a clear answer from the card provider. Nothing is confirmed. Do not enter your card again; a person at Fixora checks it and the page shows what Fixora then records.',
    support: true,
  },
  AUTHORIZED: {
    title: 'Your card is authorized',
    text: 'The card provider holds the amount below on your card. Nothing has been charged.',
    support: false,
  },
  AUTH_FAILED: {
    // also a payment that was held and then ended (G-COM-005-14)
    title: 'No card is authorized',
    text: 'Fixora holds no amount on your card for this payment. Fixora has recorded no charge.',
    support: true,
  },
  CAPTURE_PENDING: {
    title: 'Fixora asked to charge your card',
    // the held amount, or less of it for work that was not completed
    text: 'Fixora asked the card provider to charge your card and is waiting for its answer.',
    support: false,
  },
  // CAPTURE_PENDING with no request waiting: it was declined or never sent, or something else came in, and
  // a person has it. Nobody knows more than that no charge is recorded
  chargeChecking: {
    title: 'A person at Fixora is checking this payment',
    text: 'Fixora has recorded no charge of your card. A person at Fixora checks this payment, and the page shows what Fixora then records.',
    support: true,
  },
  CAPTURED: {
    title: 'Your card was charged',
    text: 'The card provider charged the amount below.',
    support: false,
  },
  PARTIALLY_REFUNDED: {
    title: 'Part of the charge was refunded',
    text: 'Fixora refunded part of the charge. Each refund is listed below.',
    support: false,
  },
  REFUNDED: {
    title: 'The charge was refunded',
    text: 'Fixora refunded the charge. Each refund is listed below.',
    support: false,
  },
  // it may have failed after it was recorded, so nothing here says that the money went back (G-COM-005-37)
  refundChecking: {
    title: 'A person at Fixora is checking a refund',
    text: 'The card provider told Fixora that a refund of this charge may not have gone through. A person at Fixora is checking it, and this page shows the result. You do not need to do anything. Each refund is listed below.',
    support: true,
  },
  DISPUTED: {
    title: 'This payment is disputed',
    text: 'A dispute was opened on this payment. A person at Fixora handles it.',
    support: true,
  },
});

const hasRefundInQuestion = ({ refunds }: PaymentView): boolean =>
  refunds.some((refund) => refund.inQuestion);
/**
 * G-COM-005-16: the words that say "nothing was charged" or offer a new card, while an earlier payment of the
 * same work was charged and not yet given back: they speak of this payment only.
 */
export const BESIDE_TEXT: Readonly<Partial<Record<PaymentCopyKey, string>>> = Object.freeze({
  AUTHORIZED:
    'The card provider holds the amount below on your card. This payment has not been charged. An earlier payment for this work was charged; see below.',
  AUTH_FAILED:
    'Fixora holds no amount on your card for this payment. An earlier payment for this work was charged; see below. You can authorize a card again once all of it was given back.',
  chargeChecking:
    'Fixora has recorded no charge of this payment. An earlier payment for this work was charged; see below. A person at Fixora checks both.',
});

/** All of an earlier payment's charge was given back: refunded, or by the bank after a dispute. */
const isGivenBack = (payment: PaymentView): boolean => {
  const { state, difference } = payment;
  // one that a person checks may not have arrived (G-COM-005-37)
  if (hasRefundInQuestion(payment)) return false;
  return (
    state === 'REFUNDED' ||
    (difference !== null && difference.owedBack === null && !difference.undecided)
  );
};

/** An earlier payment of the same work was charged, and not all of it was given back. */
export function besideOwed(data: ServicePayment): boolean {
  return data.kind === 'payment' && !data.beside.every(isGivenBack);
}

/** The status words of the page's own payment, honest beside such a charge. */
export function statusCopy(payment: PaymentView, owedBeside: boolean): StatusCopy {
  const key = copyKey(payment);
  const text = owedBeside ? BESIDE_TEXT[key] : undefined;
  return text === undefined ? STATUS_COPY[key] : { ...STATUS_COPY[key], text };
}

/**
 * G-COM-005-16: a charge that is not the ordinary one. What the person authorized is the measure, so what was
 * charged above it is owed back. Draft words, test money only; no date is promised.
 */
export const DIFFERENCE_COPY = Object.freeze({
  authorized: 'You authorized',
  charged: 'The card provider charged',
  owedBack: 'Still owed back to you',
  above: {
    title: 'You were charged more than you authorized',
    owed: 'The amount above what you authorized is owed back to you. Fixora gives it back as a refund to your card, and the refund is listed on this page.',
    undecided:
      'The amount above what you authorized is owed back to you. This charge was also disputed with your bank. Until it is clear what your bank decided, Fixora sends no refund, so that nothing is given back twice.',
    settled: 'The amount above what you authorized was given back to you.',
  },
  below: {
    title: 'You were charged less than you authorized',
    text: 'Fixora does not charge the rest by itself.',
  },
  other: {
    title: 'An earlier payment for this work was charged',
    found: 'This payment had ended, and then the card provider was found to have charged it.',
    owed: 'All of it is owed back to you. Fixora gives it back as a refund to your card, and the refund is listed on this page.',
    undecided:
      'All of it is owed back to you. This charge was also disputed with your bank. Until it is clear what your bank decided, Fixora sends no refund, so that nothing is given back twice.',
    // only while the other payment was not charged: it is untrue of one that was
    otherWaits:
      'Until all of it was given back, Fixora does not charge your other payment for this work.',
    settled: 'All of it was given back to you.',
  },
  ask: 'If you have a question about this charge, tell Fixora support.',
});

export interface DifferenceWords {
  readonly title: string;
  readonly text: string;
}

/** The words of such a charge; `null` when the recorded charge is just what was authorized. */
export function differenceWords(payment: PaymentView): DifferenceWords | null {
  const { difference, capture } = payment;
  if (difference === null || capture === null) return null;
  const { above, below, other } = DIFFERENCE_COPY;
  // an open dispute may still give back more, so a charge is settled only once its outcome is clear
  const settled = difference.owedBack === null && !difference.undecided;
  if (difference.reason === 'OTHER_PAYMENT') {
    if (settled) return { title: other.title, text: `${other.found} ${other.settled}` };
    const owed = difference.undecided ? other.undecided : other.owed;
    const waits = difference.otherCharged ? '' : ` ${other.otherWaits}`;
    return { title: other.title, text: `${other.found} ${owed}${waits}` };
  }
  const order = orderOf(capture.amount, difference.authorized);
  if (order === 0) return null;
  if (order < 0) return below;
  if (difference.owedBack === null) return { title: above.title, text: above.settled };
  return { title: above.title, text: difference.undecided ? above.undecided : above.owed };
}

/** The copy of a payment: one that a person has reads as "a person is checking it", never as waiting. */
export function copyKey(payment: PaymentView): PaymentCopyKey {
  if (payment.state === 'AUTHORIZATION_PENDING' && !payment.waiting) return 'checking';
  if (payment.state === 'CAPTURE_PENDING' && !payment.waiting) return 'chargeChecking';
  if (
    (payment.state === 'REFUNDED' || payment.state === 'PARTIALLY_REFUNDED') &&
    hasRefundInQuestion(payment)
  ) {
    return 'refundChecking';
  }
  // G-COM-005-24: held, and something said that it was charged: "Nothing has been charged" may be untrue
  if (payment.state === 'AUTHORIZED' && payment.chargeInDoubt) return 'chargeChecking';
  return payment.state;
}

/**
 * `chargeChecking` for the payment of an ended or earlier job: the page may not show what becomes of it, so it
 * promises nothing and names who can say. The same draft (OD-W6-12).
 */
export const CHECKING_ALONE_TEXT =
  'Fixora has recorded no charge of your card so far. A person at Fixora is checking this payment. Fixora support can tell you the outcome.';

/**
 * What the page says about the payment of an ended or earlier work order (FIX-COM-005 box 4). Once a card was
 * used it is always said what became of it, in every outcome that Fixora can record: a person who is charged can
 * always see that charge. `null`: no card was held or charged, so there is nothing to say.
 */
export type PastStanding = 'charge' | 'checking' | 'asked' | 'held' | 'ended';
export function pastStanding(payment: PaymentView): PastStanding | null {
  if (payment.unfinishedCharge !== null || payment.capture !== null) return 'charge';
  const key = copyKey(payment);
  if (key === 'chargeChecking' || key === 'checking') return 'checking';
  if (key === 'CAPTURE_PENDING') return 'asked';
  if (key === 'AUTHORIZED' && !payment.holdEnded) return 'held';
  const held = payment.release === 'RELEASED' || payment.holds.length > 0;
  return held ? 'ended' : null;
}

/** The words for an outcome without a charge. They say what Fixora recorded, never what the card shows. */
export const PAST_COPY: Readonly<Record<'held' | 'ended', StatusCopy>> = Object.freeze({
  held: {
    title: 'Amount held for work that ended',
    text: 'Fixora has recorded no charge of your card for this work.',
    support: true,
  },
  ended: {
    title: 'Your card is no longer held for this work',
    text: 'Fixora has recorded that the hold on your card ended, and no charge of your card for this work.',
    support: true,
  },
});

/** While a person checks, nobody knows whether the card still holds it: only what Fixora recorded is said. */
export const RECORDED_HOLD = 'Amount held, as Fixora recorded it';

/** FIX-COM-005 box 4: a charge for work that was begun and not completed. Test money only, draft words. */
export const UNFINISHED_COPY = Object.freeze({
  title: 'Charge for work that was not completed',
  text: 'The work ended after it was started and before it was completed. Fixora decided to charge only the amount below. The rest of the amount held on your card is not charged.',
  /** Nobody decided it: the card provider had charged the hold, while it was to be freed or before anybody decided. */
  undecidedTitle: 'Your card was charged for a job that ended',
  undecidedText:
    'Nobody at Fixora decided this charge. The card provider charged the amount below.',
  undecidedAmount: 'Charged',
  undecidedAt: 'Charged on',
  undecidedObject:
    'Tell Fixora support about this charge. A person at Fixora looks at it and can refund a part of the charge or all of it.',
  /** Once the person's bank gave something back, or while nobody can tell (G-COM-005-16). */
  byBank: 'Given back by your bank',
  bankUndecided:
    'You disputed this charge with your bank, and the outcome is not clear yet. Until it is, no refund can be sent. Fixora support can tell you more.',
  partBack:
    'You have a part of this charge back. Tell Fixora support about this charge. A person at Fixora looks at it and can refund the rest or a part of it.',
  allBack: 'You have all of this charge back. If something is not right, tell Fixora support.',
  amount: 'Decided charge',
  chargedForLabel: 'What it is for',
  chargedFor: {
    WORK: 'Work that was done',
    MATERIALS: 'Materials that were used',
    WORK_AND_MATERIALS: 'Work that was done and materials that were used',
  } satisfies Readonly<Record<ChargedFor, string>>,
  decided: 'Decided',
  object:
    'If you do not agree with this charge, tell Fixora support. A person at Fixora looks at the job again and can refund a part of the charge or all of it.',
});

/** What a person can still expect of a charge that nobody decided: never a refund of what is back already. */
export function undecidedObject(payment: PaymentView): string {
  const { bankReturn, capture, refunds } = payment;
  if (bankReturn?.undecided === true) return UNFINISHED_COPY.bankUndecided;
  if (capture === null) return UNFINISHED_COPY.undecidedObject;
  const back = howMuchBack(capture.amount, [
    ...(bankReturn?.amount ? [bankReturn.amount] : []),
    ...refunds.filter((refund) => refund.completed).map((refund) => refund.amount),
    ...refunds.flatMap((refund) => refund.otherWay.map(({ amount }) => amount)),
  ]);
  return {
    nothing: UNFINISHED_COPY.undecidedObject,
    part: UNFINISHED_COPY.partBack,
    all: UNFINISHED_COPY.allBack,
  }[back];
}

/**
 * What the pages of the work say while the payment page waits for the person, with the way there. Drafts like every
 * sentence of the payment page (OD-W6-12). The work does not wait for a card, so nothing here says so.
 */
export const ASK_COPY: Readonly<
  Record<PaymentAsk, { readonly title: string; readonly text: string; readonly link: string }>
> = Object.freeze({
  card: {
    title: 'Authorize your card for this work',
    text: 'Your technician confirmed the work and its price. Once you authorize it, the card provider holds that amount on your card. A hold is not a charge.',
    link: 'See the price and authorize',
  },
  another_card: {
    title: 'No card is authorized for this work',
    text: 'You can try again with the same card or with another one.',
    link: 'Go to the payment',
  },
  new_total: {
    title: 'The new total is not held on your card yet',
    text: 'You approved a new total for this work. You can ask the card provider to hold it. A hold is not a charge.',
    link: 'See the new total',
  },
  hold_again: {
    title: 'The hold on your card has run out',
    text: 'You can ask the card provider to hold the total again. A hold is not a charge.',
    link: 'Go to the payment',
  },
});

/**
 * To a reader whom the server refuses at the payment: it lets only the person who made the request read a payment and
 * pay (`getPaymentStatus`, OD-W6-18 A). It says the same whether there is a payment or not. A draft (OD-W6-12).
 */
export const NOT_THE_PAYER =
  'Only the person who asked for this visit can see its payment and pay.';

export type Offer =
  /** No payment exists and the server's current scope carries a price: create it, then authorize. */
  | 'start'
  /** The newest payment is CREATED: authorize it. */
  | 'authorize'
  /** The newest payment failed authorization: a new payment may follow (Commerce D-13). */
  | 'retry'
  | 'none';

/** Why the server takes no card for this work now, though its price was confirmed (`approvedPriceFrom`). */
export type NoCardWhy = 'work_ended' | 'change_waits';

/** Drafts (OD-W6-12). */
export const NO_CARD_COPY: Readonly<Record<NoCardWhy, string>> = Object.freeze({
  work_ended: 'This work has ended, so no card can be authorized for it any more.',
  change_waits:
    'A change to this work waits for your answer. You can authorize your card once you have answered it.',
});

/**
 * The request can stay active after its work order was cancelled, and a change can be asked for before a card was
 * given. Said only where the page would otherwise offer a card.
 */
export function noCardWhy(data: ServicePayment): NoCardWhy | null {
  if (data.kind !== 'payment' || !data.scope?.price || besideOwed(data)) return null;
  const { payment, scope } = data;
  const isOpen =
    payment === null ||
    (payment.release === null && ['CREATED', 'AUTH_FAILED'].includes(payment.state));
  if (!isOpen) return null;
  if (!data.workMoves) return 'work_ended';
  return scope.changeWaits === true ? 'change_waits' : null;
}

/**
 * D-5: what the page offers, from the server's state only. The payment reads answer only the
 * request's creator (OD-W6-18 A), so a reader who gets here is the payer; every other precondition
 * is the server's to refuse when the person acts.
 */
export function offerOf(data: ServicePayment): Offer {
  if (data.kind !== 'payment' || noCardWhy(data) !== null) return 'none';
  if (data.payment === null) return data.scope?.price ? 'start' : 'none';
  // the server takes no new card for this work until the earlier charge was given back (G-COM-005-16)
  if (besideOwed(data)) return 'none';
  // G-COM-004-1 step 3: the job ended and its hold is being freed or was freed
  if (data.payment.release !== null) return 'none';
  if (data.payment.state === 'CREATED') return 'authorize';
  if (data.payment.state === 'AUTH_FAILED') return 'retry';
  return 'none';
}

/** What the person can do now, or that there is nothing to do, said below the status. Drafts (OD-W6-12). */
export const NEXT_COPY = Object.freeze({
  retry:
    'You can try again with the same card or with another one. If a card is not accepted, your bank can tell you why.',
  held: 'For the payment, there is nothing more for you to do now. If your card is charged, this page shows it.',
  charged: 'For the payment, there is nothing more for you to do.',
  holdEnded:
    'You do not need to do anything now. If a new hold is needed, this page asks you for it.',
});

/** `null`: another part of the page says what comes next, or nobody can tell yet. */
export function nextStep(data: ServicePayment): string | null {
  if (data.kind !== 'payment' || data.payment === null || besideOwed(data)) return null;
  const { payment, raise } = data;
  if (offerOf(data) === 'retry') return NEXT_COPY.retry;
  if (payment.release !== null) return null;
  const key = copyKey(payment);
  if (key === 'AUTHORIZED') {
    if (raise !== null) return null;
    return payment.holdEnded ? NEXT_COPY.holdEnded : NEXT_COPY.held;
  }
  const isOrdinary = differenceWords(payment) === null && payment.unfinishedCharge === null;
  return key === 'CAPTURED' && isOrdinary ? NEXT_COPY.charged : null;
}

/** Whether something is still to be authorized. After that the page shows the work and its price. */
export function isToAuthorize(
  data: Extract<ServicePayment, { readonly kind: 'payment' }>,
): boolean {
  const { payment, raise } = data;
  if (noCardWhy(data) === 'work_ended') return false;
  if (payment === null || raise !== null) return true;
  return payment.release === null && ['CREATED', 'AUTH_FAILED'].includes(payment.state);
}

/**
 * Whether the page shows what became of a request that was sent at `sent`: then "asked, nothing is confirmed
 * yet" is no longer true, and the status alone speaks.
 */
export function isAnswered(
  data: ServicePayment,
  sent: { readonly paymentId: string; readonly version: number },
): boolean {
  if (data.kind !== 'payment' || data.payment?.id !== sent.paymentId) return false;
  if (data.payment.version <= sent.version || data.moving === true) return false;
  return !data.payment.waiting && data.raise?.standing !== 'WAITING';
}

export interface RaiseCopy {
  readonly text: string;
  /** The button that asks for the raise; absent where the server allows no request. */
  readonly ask?: string;
  /** What the buttons do; shown only together with one. */
  readonly askText?: string;
  /** The same with a card that is entered now; only for a new hold. */
  readonly otherCard?: string;
  readonly support: boolean;
}

/**
 * H-5: raising the hold to a newly approved price, one entry per word of the server's `hold_raise`.
 * A raise only changes what is held (the provider's request can never charge), so that is said.
 */
export const RAISE_COPY: Readonly<Record<HoldRaise, RaiseCopy>> = Object.freeze({
  NEEDED: {
    text: 'You approved a new total. Your card still holds the earlier amount.',
    ask: 'Hold the new total',
    askText: 'You can ask the card provider to hold the new total. A hold is not a charge.',
    support: false,
  },
  WAITING: {
    text: 'Fixora asked the card provider to hold the new total and has no final answer yet. This request never charges your card.',
    support: false,
  },
  NOT_RAISED: {
    text: 'Fixora has no confirmation that the new total is held. This request did not charge your card.',
    ask: 'Try again',
    support: true,
  },
  CHECKING: {
    text: 'Fixora did not get a clear answer about holding the new total. A person at Fixora is checking it. This request never charges your card.',
    support: true,
  },
});

/**
 * G-HO-013-H5-1: a new hold instead of a raise. That the bank may show two holds is said in every state, so
 * always before the person presses. `checking` is also said while something reports a charge of the earlier hold,
 * so it promises nothing about that. Drafts like every other sentence here (OD-W6-12).
 */
export const NEW_HOLD_WORDS = Object.freeze({
  /** Unless the card provider itself said that the earlier hold ended. */
  twoHolds:
    'Your bank may show both holds for a short time. Once the new one is confirmed, Fixora asks the card provider to end the earlier one. Fixora never charges both.',
  what: 'You can ask the card provider for a new hold of the total above, on the card of your earlier hold or on another one. A hold is not a charge.',
  otherCard: 'Use another card',
  ask: { NEW_TOTAL: 'Hold the new total', HOLD_RAN_OUT: 'Hold the total again' },
  /** The server takes the card of the hold that stood, never the last one that was tried. */
  again: 'Use the card of your earlier hold',
  needed: {
    held: 'You approved a new total. The hold on your card is for the earlier amount.',
    mayHaveRunOut: 'The hold on your card may have run out. Nothing was charged.',
    ranOutNewTotal: 'You approved a new total, and the earlier hold on your card has run out.',
    ranOut: 'The hold on your card has run out. Nothing was charged.',
  },
  notRaised: {
    held: 'Fixora has no confirmation of a new hold. The earlier hold was not changed, and nothing was charged.',
    ranOut: 'Fixora has no confirmation of a new hold. Nothing was charged.',
    /** The provider's own no. It does not say whether the earlier hold still stands, so neither does this. */
    cardNotAccepted:
      'The card provider did not accept a hold of the new total on the card that was used. This request charged nothing.',
    cardNotAcceptedAgain:
      'The card provider did not accept a new hold on the card that was used. This request charged nothing.',
  },
  /** After a no: the same press would only bring the same answer. */
  otherWay:
    'You can use another card for a new hold of the total above, or contact support. A hold is not a charge.',
  waiting:
    'Fixora asked the card provider for a new hold of the total above and has no final answer yet. This request never charges your card.',
  checking:
    'Something about the holds on your card is not clear yet. A person at Fixora is checking it. Until that is settled, Fixora charges nothing more, and your bank may show more than one hold. You do not need to do anything now.',
});

/** After the charge of a payment that had two holds. A draft like the words above (OD-W6-12). */
export const OTHER_HOLD_AFTER_CHARGE =
  'Your bank may still show another hold for this work for a short time. A hold is not a charge, and it ends by itself. If your bank shows a second charge, contact Fixora support.';

/** The words for where a raise, or a new hold in its place, stands. */
export function raiseCopyOf({ standing, newHold }: RaiseView): RaiseCopy {
  if (newHold === undefined) return RAISE_COPY[standing];
  const { bothMayShow, reason } = newHold;
  const words = NEW_HOLD_WORDS;
  const also = (text: string): string => (bothMayShow ? `${text} ${words.twoHolds}` : text);
  const asks = { askText: also(words.what), otherCard: words.otherCard } as const;
  switch (standing) {
    case 'NEEDED':
      return {
        text: bothMayShow
          ? reason === 'NEW_TOTAL'
            ? words.needed.held
            : words.needed.mayHaveRunOut
          : reason === 'NEW_TOTAL'
            ? words.needed.ranOutNewTotal
            : words.needed.ranOut,
        ask: words.ask[reason],
        ...asks,
        support: false,
      };
    case 'NOT_RAISED':
      if (newHold.cardNotAccepted !== undefined) {
        return {
          text:
            reason === 'NEW_TOTAL'
              ? words.notRaised.cardNotAccepted
              : words.notRaised.cardNotAcceptedAgain,
          // the card of the earlier hold was not declined for this total, so it may still work
          ...(newHold.cardNotAccepted === 'ENTERED_CARD' ? { ask: words.again } : {}),
          askText: also(words.otherWay),
          otherCard: words.otherCard,
          support: true,
        };
      }
      return {
        text: bothMayShow ? words.notRaised.held : words.notRaised.ranOut,
        ask: words.again,
        ...asks,
        support: true,
      };
    case 'WAITING':
      return { text: also(words.waiting), support: false };
    case 'CHECKING':
      return { text: words.checking, support: true };
  }
}

/** The status of an authorized payment whose hold the card provider no longer keeps: nothing is held now. */
export const RAN_OUT_COPY: StatusCopy = Object.freeze({
  title: 'The hold on your card has run out',
  text: 'The card provider no longer holds the amount below on your card. Nothing has been charged.',
  support: false,
});
/** The same beside an earlier payment that was charged (G-COM-005-16): the words speak of this payment only. */
export const RAN_OUT_BESIDE_COPY: StatusCopy = Object.freeze({
  ...RAN_OUT_COPY,
  text: 'The card provider no longer holds the amount below on your card. This payment has not been charged. An earlier payment for this work was charged; see below.',
});
/**
 * The hold is older than the card provider usually keeps one, and the provider did not say whether it still does
 * (G-COM-006-1): the page says neither that the amount is held nor that it is not.
 */
export const MAY_HAVE_RUN_OUT_COPY: StatusCopy = Object.freeze({
  title: 'The hold on your card may have run out',
  text: 'Card providers keep a hold only for a limited time, and Fixora does not know whether this one is still on your card. Nothing has been charged.',
  support: false,
});
/** The payment says so itself (G-COM-006-1), or the new hold that it offers in place of the one that ran out. */
export const isHoldRanOut = (raise: RaiseView | null, payment: PaymentView | null): boolean =>
  payment?.holdEnded === true || raise?.newHold?.bothMayShow === false;
/** Only of a payment that reads as held: while a person checks something about it, the page says that. */
export const mayHoldHaveRunOut = (raise: RaiseView | null, payment: PaymentView | null): boolean =>
  payment !== null &&
  copyKey(payment) === 'AUTHORIZED' &&
  !isHoldRanOut(raise, payment) &&
  raise?.newHold?.reason === 'HOLD_RAN_OUT';

/** D-11: the states in which the server may still move the payment without the person. */
const MOVING: ReadonlySet<PaymentState> = new Set<PaymentState>([
  'AUTHORIZATION_PENDING',
  'AUTHORIZED',
  'CAPTURE_PENDING',
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'DISPUTED',
]);

/** Engineering settings, not business values: a waiting provider request, then any other movement. */
export const PAYMENT_POLL = Object.freeze({ waitingMs: 5_000, movingMs: 60_000 });

/**
 * D-11: how long until the page reads again, or undefined for no timer. A waiting provider request
 * is read every 5 s; a payment that can still move (or no payment while the work can move) every
 * 60 s; `CREATED`, `AUTH_FAILED` and `REFUNDED` wait for the person (or nobody). After a send whose
 * answer was lost (`unsettled`, review round 2026-12-01 MAJOR-1) a `CREATED` payment, or no payment
 * yet, is read every 5 s too: the send may have reached Fixora, and the page must update by itself.
 */
export function refreshDelay(data: ServicePayment, unsettled = false): number | undefined {
  if (data.kind === 'none') return PAYMENT_POLL.movingMs;
  if (data.kind === 'ended') return pastDelay(data.past);
  if (data.kind !== 'payment') return undefined;
  // the payment of an earlier work order on the same page is kept as fresh as this one
  const delays = [currentDelay(data, unsettled), pastDelay(data.earlier), pastDelay(data.beside)];
  const known = delays.filter((delay) => delay !== undefined);
  return known.length === 0 ? undefined : Math.min(...known);
}

const isMoving = (payment: PaymentView): boolean =>
  MOVING.has(payment.state) || hasRefundInQuestion(payment);

function pastDelay(past: readonly PaymentView[]): number | undefined {
  if (past.some((payment) => payment.waiting)) return PAYMENT_POLL.waitingMs;
  return past.some(isMoving) ? PAYMENT_POLL.movingMs : undefined;
}

function currentDelay(
  data: Extract<ServicePayment, { readonly kind: 'payment' }>,
  unsettled: boolean,
): number | undefined {
  const payment = data.payment;
  // what is shown is of two moments: never leave it standing for a minute
  if (data.moving === true) return PAYMENT_POLL.waitingMs;
  if (payment?.release === 'RELEASED') return undefined;
  if (unsettled && (payment === null || payment.state === 'CREATED')) return PAYMENT_POLL.waitingMs;
  if (payment === null) return data.workMoves ? PAYMENT_POLL.movingMs : undefined;
  // H-5: the status and the payment are two reads, so the provider may have answered in between. The
  // page shows the status read's word, so while that word is "waiting" it is read again soon
  if (payment.waiting || data.raise?.standing === 'WAITING') return PAYMENT_POLL.waitingMs;
  // the answer to the change may be given on another page or device
  if (noCardWhy(data) === 'change_waits') return PAYMENT_POLL.movingMs;
  return isMoving(payment) ? PAYMENT_POLL.movingMs : undefined;
}
