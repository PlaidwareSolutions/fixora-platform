import Link from 'next/link';
import type { Ref } from 'react';

import { type Pressed, COMMAND_WORDS, type Target } from '../../lib/payment/commands';
import { dayText } from '../../lib/calendar/days';
import { formatAmount, howMuchBack } from '../../lib/payment/money';
import type {
  AuthorizedScopeView,
  PaymentView,
  RaiseView,
  RefundView,
} from '../../lib/payment/read';
import {
  BEING_PREPARED,
  CHECKING_ALONE_TEXT,
  DIFFERENCE_COPY,
  NO_CARD_COPY,
  type NoCardWhy,
  type Offer,
  PAST_COPY,
  OTHER_HOLD_AFTER_CHARGE,
  RAN_OUT_BESIDE_COPY,
  RAN_OUT_COPY,
  MAY_HAVE_RUN_OUT_COPY,
  RECORDED_HOLD,
  STATUS_COPY,
  UNFINISHED_COPY,
  copyKey,
  differenceWords,
  pastStanding,
  raiseCopyOf,
  statusCopy,
  undecidedObject,
} from '../../lib/payment/status';
import { ROUTES } from '../../lib/routes';
import { Placeholder } from '../placeholder';
import { TryAgain } from '../try-again';

/**
 * The payment page's presentation (FIX-HO-013 D-4, D-5, D-10, D-15). Everything shown comes from
 * the server's reads through `lib/payment/read.ts`; amounts are formatted by `money.ts` and never
 * computed. No control is offered that the server's state does not allow (`offerOf`). Every
 * payment sentence carries the not-for-release mark (OD-W6-12).
 */

const LINE_WORDS = Object.freeze({ LABOR: 'Labor', MATERIALS: 'Materials' });

/** In the reader's own time zone, with its name, as the page of the work names its times. */
const TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});
const when = (instant: string): string => TIME.format(new Date(instant));

const DAY: Intl.DateTimeFormatOptions = { dateStyle: 'medium' };

export function DraftWording() {
  return (
    <p className="help">
      {BEING_PREPARED} <Placeholder status="not-for-release" testId="payment-not-for-release" />
    </p>
  );
}

/** `inText`: it stands beside words, so it flows with them (FIX-HO-020). */
function Support({ inText = false }: { readonly inText?: boolean }) {
  return (
    <Link
      {...(inText ? { className: 'in-text' } : {})}
      href={ROUTES.support}
      data-testid="payment-support"
    >
      Fixora support can help
    </Link>
  );
}

/** The current scope words and, when the server holds one, its price. */
export function ScopeSection({
  scope,
  toAuthorize = true,
}: {
  readonly scope: AuthorizedScopeView | null;
  /** False once nothing of it is left to authorize. */
  readonly toAuthorize?: boolean;
}) {
  return (
    <section data-testid="payment-scope" aria-labelledby="payment-scope-heading">
      <h2 id="payment-scope-heading">
        {toAuthorize ? 'What you are authorizing' : 'The work and its price'}
      </h2>
      {scope === null ? (
        <p data-testid="payment-no-scope">
          Your technician has not confirmed the scope of work, so there is nothing to authorize yet.
        </p>
      ) : (
        <>
          <p className="scope-words" data-testid="payment-scope-text">
            {scope.text}
          </p>
          {scope.price === null ? (
            <p data-testid="payment-no-price">
              Fixora holds no confirmed price for this work, so there is nothing to authorize yet.
            </p>
          ) : (
            <dl className="amounts" data-testid="payment-price">
              {scope.price.lines.map((line) => (
                <div key={line.kind}>
                  <dt>{LINE_WORDS[line.kind]}</dt>
                  <dd data-testid={`payment-price-${line.kind.toLowerCase()}`}>
                    {formatAmount(line.amount)}
                  </dd>
                </div>
              ))}
              <div>
                <dt>Total confirmed by your technician</dt>
                <dd data-testid="payment-price-total">{formatAmount(scope.price.total)}</dd>
              </div>
            </dl>
          )}
        </>
      )}
    </section>
  );
}

export function StaleNote({ onRetry }: { readonly onRetry: () => unknown }) {
  return (
    <p data-testid="payment-stale">
      This may be out of date. <TryAgain onRetry={onRetry} />
    </p>
  );
}

/** Money of a refund that came another way than to the card; empty when none did. No full stop at the end. */
const otherWayWords = ({ otherWay }: RefundView): string =>
  otherWay.length === 0
    ? ''
    : `. Fixora gave you ${otherWay
        .map(
          ({ amount, day }) => `${formatAmount(amount)} back another way on ${dayText(day, DAY)}`,
        )
        .join(' and ')}`;

/** Whether all of it came another way than to the card. */
const isAllBack = ({ amount, otherWay }: RefundView): boolean =>
  howMuchBack(
    amount,
    otherWay.map((one) => one.amount),
  ) === 'all';

/** One refund in the homeowner's words. Nothing is promised once staff closed it, or while the bank decides a dispute. */
function refundWords(refund: RefundView, disputed: boolean): string {
  const otherWay = otherWayWords(refund);
  if (refund.inQuestion) {
    return `refund: a person at Fixora is checking whether it went through${otherWay}`;
  }
  if (refund.completed && refund.completedAt !== null) {
    return `refunded, ${when(refund.completedAt)}${otherWay}`;
  }
  if (refund.notPaid === null) return `refund asked; waiting for the card provider${otherWay}`;
  if (disputed || refund.notPaid === 'CLOSED') {
    const rest = refund.covered && !isAllBack(refund) ? '. Another refund is for the rest' : '';
    return `refund did not go through${otherWay}${rest}`;
  }
  if (refund.stillOwed === null) {
    return `refund did not go through${otherWay}. Fixora still owes you this money.`;
  }
  const part = otherWay === '' ? '. Another refund gave you back a part of it' : otherWay;
  return `refund did not go through${part}. Fixora still owes you ${formatAmount(refund.stillOwed)}.`;
}

/** Nothing on the page says what comes next, so the way to ask stands beside it. */
const isLeftOpen = (refund: RefundView): boolean =>
  !refund.completed && refund.notPaid === 'CLOSED' && !refund.covered && !isAllBack(refund);

function Refunds({
  payment: { refunds, state, bankReturn },
}: {
  readonly payment: Pick<PaymentView, 'refunds' | 'state' | 'bankReturn'>;
}) {
  if (refunds.length === 0) return null;
  // the bank gave money back, or may have: what is still owed is said beside the charge
  const byBank = bankReturn !== null && (bankReturn.undecided || bankReturn.amount !== null);
  return (
    <ul className="entries" data-testid="payment-refunds" aria-label="Refunds">
      {refunds.map((refund, index) => (
        <li key={index} data-testid="payment-refund">
          {formatAmount(refund.amount)} {refundWords(refund, byBank || state === 'DISPUTED')}
          {isLeftOpen(refund) ? (
            <>
              . <Support inText />
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * FIX-COM-005 box 4: what was decided about an unfinished job, why, and how to object, or that the card was
 * charged although nobody decided it. `standalone`: the page shows no status of this payment beside it, so the
 * state and the refunds are said here.
 */
export function UnfinishedChargeSection({
  payment,
  standalone = false,
}: {
  readonly payment: PaymentView;
  readonly standalone?: boolean;
}) {
  const charge = payment.unfinishedCharge;
  const heading = `payment-unfinished-${payment.id}`;
  const key = copyKey(payment);
  if (charge === null) return null;
  const { chargedFor } = charge;
  const decided = chargedFor !== null;
  return (
    <section data-testid="payment-unfinished" aria-labelledby={heading}>
      <h2 id={heading}>{decided ? UNFINISHED_COPY.title : UNFINISHED_COPY.undecidedTitle}</h2>
      <p>{decided ? UNFINISHED_COPY.text : UNFINISHED_COPY.undecidedText}</p>
      <dl className="amounts">
        <div>
          <dt>{decided ? UNFINISHED_COPY.amount : UNFINISHED_COPY.undecidedAmount}</dt>
          <dd data-testid="payment-unfinished-amount">{formatAmount(charge.amount)}</dd>
        </div>
        {chargedFor === null ? null : (
          <div>
            <dt>{UNFINISHED_COPY.chargedForLabel}</dt>
            <dd data-testid="payment-unfinished-for">{UNFINISHED_COPY.chargedFor[chargedFor]}</dd>
          </div>
        )}
        <div>
          <dt>{decided ? UNFINISHED_COPY.decided : UNFINISHED_COPY.undecidedAt}</dt>
          <dd>{when(charge.decidedAt)}</dd>
        </div>
        {payment.bankReturn?.amount ? (
          <div>
            <dt>{UNFINISHED_COPY.byBank}</dt>
            <dd data-testid="payment-bank-return">{formatAmount(payment.bankReturn.amount)}</dd>
          </div>
        ) : null}
      </dl>
      {standalone ? (
        <>
          <p aria-live="polite" data-testid="payment-unfinished-state">
            {STATUS_COPY[key].title}.
          </p>
          <Refunds payment={payment} />
        </>
      ) : null}
      <p data-testid="payment-unfinished-object">
        {decided ? UNFINISHED_COPY.object : undecidedObject(payment)} <Support inText />
      </p>
    </section>
  );
}

/**
 * G-COM-005-16: what was authorized, what was charged and what is owed back, when the two are not the same or an
 * ended payment was charged. `standalone`: no status of this payment stands beside it, so its state and its
 * refunds are said here.
 */
export function ChargeDifferenceSection({
  payment,
  standalone = false,
}: {
  readonly payment: PaymentView;
  readonly standalone?: boolean;
}) {
  const words = differenceWords(payment);
  const { difference, capture } = payment;
  if (words === null || difference === null || capture === null) return null;
  const heading = `payment-difference-${payment.id}`;
  return (
    <section
      data-testid="payment-difference"
      data-reason={difference.reason}
      aria-labelledby={heading}
    >
      <div aria-live="polite">
        <h2 id={heading}>{words.title}</h2>
        <p data-testid="payment-difference-text">{words.text}</p>
      </div>
      <dl className="amounts">
        <div>
          <dt>{DIFFERENCE_COPY.authorized}</dt>
          <dd data-testid="payment-difference-authorized">{formatAmount(difference.authorized)}</dd>
        </div>
        <div>
          <dt>
            {DIFFERENCE_COPY.charged}, {when(capture.at)}
          </dt>
          <dd data-testid="payment-difference-charged">{formatAmount(capture.amount)}</dd>
        </div>
        {difference.owedBack === null ? null : (
          <div>
            <dt>{DIFFERENCE_COPY.owedBack}</dt>
            <dd data-testid="payment-difference-owed">{formatAmount(difference.owedBack)}</dd>
          </div>
        )}
      </dl>
      {standalone ? (
        <>
          <p data-testid="payment-difference-state">{STATUS_COPY[copyKey(payment)].title}.</p>
          <Refunds payment={payment} />
        </>
      ) : null}
      <p>
        {DIFFERENCE_COPY.ask} <Support inText />
      </p>
    </section>
  );
}

/**
 * The payment of an ended or earlier work order, which has no other place on the page (FIX-COM-005 box 4): what
 * became of its hold or its charge, in every outcome. When staff record one, this section changes and never goes.
 */
export function PastPaymentSection({ payment }: { readonly payment: PaymentView }) {
  const standing = pastStanding(payment);
  if (standing === null) return null;
  if (payment.unfinishedCharge !== null)
    return <UnfinishedChargeSection payment={payment} standalone />;
  if (differenceWords(payment) !== null)
    return <ChargeDifferenceSection payment={payment} standalone />;
  const heading = `payment-past-${payment.id}`;
  const status = STATUS_COPY[copyKey(payment)];
  const { title, text } =
    standing === 'checking'
      ? { title: status.title, text: CHECKING_ALONE_TEXT }
      : standing === 'held' || standing === 'ended'
        ? PAST_COPY[standing]
        : status;
  const hold = standing === 'held' || standing === 'asked' ? payment.holds.at(-1) : undefined;
  return (
    <section data-testid="payment-past" data-standing={standing} aria-labelledby={heading}>
      <div aria-live="polite">
        <h2 id={heading}>{title}</h2>
        <p data-testid="payment-past-text">{text}</p>
      </div>
      {hold === undefined ? null : (
        <dl className="amounts">
          <div>
            <dt>{RECORDED_HOLD}</dt>
            <dd data-testid="payment-past-hold">{formatAmount(hold.amount)}</dd>
          </div>
        </dl>
      )}
      <Charged payment={payment} />
      <Refunds payment={payment} />
      <p>
        <Support />
      </p>
    </section>
  );
}

function Charged({ payment }: { readonly payment: PaymentView }) {
  if (payment.capture === null) return null;
  return (
    <dl className="amounts" data-testid="payment-capture">
      <div>
        <dt>Charged, {when(payment.capture.at)}</dt>
        <dd data-testid="payment-capture-amount">{formatAmount(payment.capture.amount)}</dd>
      </div>
    </dl>
  );
}

/** The server-confirmed status, in its own polite region (a polled change is announced). */
export function StatusSection({
  payment,
  ranOut = false,
  mayHaveRunOut = false,
  owedBeside = false,
  next = null,
  stale,
  onRetry,
}: {
  readonly payment: PaymentView | null;
  /** The card provider keeps the hold no longer (G-HO-013-H5-1). */
  readonly ranOut?: boolean;
  /** It is older than the card provider usually keeps one, and nobody said whether it still stands. */
  readonly mayHaveRunOut?: boolean;
  /** An earlier payment of the same work was charged and is still owed back (G-COM-005-16). */
  readonly owedBeside?: boolean;
  /** What the person can do now, or that there is nothing to do (`nextStep`). */
  readonly next?: string | null;
  readonly stale: boolean;
  readonly onRetry: () => unknown;
}) {
  const key = payment === null ? 'none' : copyKey(payment);
  const copy =
    payment === null
      ? {
          title: 'Not authorized yet',
          text: 'Fixora holds no payment for this work.',
          support: false,
        }
      : ranOut
        ? owedBeside
          ? RAN_OUT_BESIDE_COPY
          : RAN_OUT_COPY
        : mayHaveRunOut && !owedBeside
          ? MAY_HAVE_RUN_OUT_COPY
          : statusCopy(payment, owedBeside);
  const several = payment !== null && payment.holds.length > 1;
  // a raise is the same hold: the bank shows no earlier one then
  const isNewHold = payment?.holds.some((one) => one.isNewHold) === true;
  // MINOR-7: a hold is shown only while it is a hold; once the card was charged, the charge is shown
  const hold = payment !== null && payment.capture === null ? payment.holds.at(-1) : undefined;
  return (
    <section data-testid="payment-status" data-key={key} aria-labelledby="payment-status-heading">
      <div aria-live="polite">
        <h2 id="payment-status-heading" data-testid="payment-status-title">
          {copy.title}
        </h2>
        <p data-testid="payment-status-text">{copy.text}</p>
        {next === null ? null : <p data-testid="payment-next">{next}</p>}
      </div>
      {payment !== null && hold !== undefined ? (
        <dl className="amounts" data-testid="payment-holds">
          <div>
            <dt>
              {ranOut
                ? 'Held until it ran out'
                : key === 'chargeChecking' || mayHaveRunOut
                  ? RECORDED_HOLD
                  : isNewHold
                    ? 'Held now (the newest hold)'
                    : several
                      ? 'Held now (the hold was raised)'
                      : 'Held on your card'}
            </dt>
            <dd data-testid="payment-hold-amount">{formatAmount(hold.amount)}</dd>
          </div>
          {several
            ? payment.holds.slice(0, -1).map((earlier) => (
                <div key={earlier.sequence}>
                  <dt>Earlier hold, {when(earlier.at)}</dt>
                  <dd data-testid="payment-earlier-hold">{formatAmount(earlier.amount)}</dd>
                </div>
              ))
            : null}
        </dl>
      ) : null}
      {isNewHold && hold !== undefined ? (
        <p>
          Only the newest hold counts. Your bank may still show an earlier one for a short time;
          Fixora never charges both.
        </p>
      ) : null}
      {payment === null ? null : <Charged payment={payment} />}
      {isNewHold && payment.capture !== null ? (
        <p data-testid="payment-other-hold">{OTHER_HOLD_AFTER_CHARGE}</p>
      ) : null}
      {payment === null ? null : <Refunds payment={payment} />}
      {stale ? <StaleNote onRetry={onRetry} /> : null}
      {copy.support ? (
        <p>
          <Support />
        </p>
      ) : null}
    </section>
  );
}

const OFFER_WORDS: Readonly<Record<Exclude<Offer, 'none'>, string>> = Object.freeze({
  start: 'Enter your card',
  authorize: 'Enter your card',
  retry: 'Try again with a card',
});

/** In place of the offer: why no card is asked for now, with the way to what comes first. */
export function NoCardSection({
  why,
  requestId,
  text,
}: {
  readonly why: NoCardWhy;
  readonly requestId: string;
  /** Takes the focus when a card form closed because of this. */
  readonly text?: Ref<HTMLParagraphElement>;
}) {
  return (
    <section data-testid="payment-not-now" data-why={why}>
      <p ref={text} tabIndex={-1}>
        {NO_CARD_COPY[why]}
      </p>
      {why === 'change_waits' ? (
        <p>
          <Link href={ROUTES.serviceScopeChange(requestId)} className="button">
            See the change
          </Link>
        </p>
      ) : null}
    </section>
  );
}

/** The one offer the server's state allows, with what it does. */
export function OfferSection({
  offer,
  resend = false,
  priceChanged = false,
  busy,
  onStart,
  startButton,
}: {
  readonly offer: Offer;
  /** After an unsettled authorization: the same entered reference is sent again, no card entry. */
  readonly resend?: boolean;
  /** Another price was approved since that card was entered: it is the one agreed to now. */
  readonly priceChanged?: boolean;
  readonly busy: boolean;
  readonly onStart: () => void;
  readonly startButton?: Ref<HTMLButtonElement>;
}) {
  if (offer === 'none') return null;
  return (
    <section data-testid="payment-offer" aria-labelledby="payment-offer-heading">
      <h2 id="payment-offer-heading">Authorize your card</h2>
      {resend ? (
        <p>
          {priceChanged
            ? 'Fixora sends the card you already entered once more. Do not enter your card again.'
            : 'Fixora sends the authorization you already made once more. Do not enter your card again.'}
        </p>
      ) : (
        <p>
          Your card is entered on the card provider&apos;s own page, never in this app. The card
          provider then holds the total above on your card. A hold is not a charge.
        </p>
      )}
      {resend && priceChanged ? (
        <p data-testid="payment-price-changed">{COMMAND_WORDS.keptPriceChanged}</p>
      ) : null}
      <button
        type="button"
        data-testid="payment-start"
        data-offer={offer}
        disabled={busy}
        onClick={onStart}
        ref={startButton}
      >
        {!resend
          ? OFFER_WORDS[offer]
          : priceChanged
            ? COMMAND_WORDS.resend
            : COMMAND_WORDS.resendKept}
      </button>
    </section>
  );
}

/**
 * H-5, G-HO-013-H5-1: a hold of the approved total: the hold on the card is raised, or a new one takes its
 * place. The buttons only where the server allows it, and what they do is said above them.
 */
export function HoldRaiseSection({
  raise,
  offered,
  otherCardOffered = true,
  busy,
  onAsk,
  onOtherCard,
  otherCardButton,
}: {
  readonly raise: RaiseView;
  /** False while the request waits for a sign-in, or where this deployment has no card entry. */
  readonly offered: boolean;
  /** False while an earlier request without an answer may still be recorded. */
  readonly otherCardOffered?: boolean;
  readonly busy: boolean;
  readonly onAsk: () => void;
  readonly onOtherCard: () => void;
  readonly otherCardButton?: Ref<HTMLButtonElement>;
}) {
  const copy = raiseCopyOf(raise);
  return (
    <section
      data-testid="payment-raise"
      data-standing={raise.standing}
      data-new-hold={raise.newHold?.reason}
      aria-labelledby="payment-raise-heading"
    >
      <h2 id="payment-raise-heading">
        {raise.newHold?.reason === 'HOLD_RAN_OUT' ? 'A new hold on your card' : 'The new total'}
      </h2>
      <p aria-live="polite" data-testid="payment-raise-text">
        {offered && copy.askText !== undefined ? `${copy.text} ${copy.askText}` : copy.text}
      </p>
      {copy.ask !== undefined && offered ? (
        <button type="button" data-testid="payment-raise-ask" disabled={busy} onClick={onAsk}>
          {copy.ask}
        </button>
      ) : null}
      {copy.otherCard !== undefined && offered && otherCardOffered ? (
        <button
          className="secondary"
          type="button"
          data-testid="payment-raise-other-card"
          disabled={busy}
          onClick={onOtherCard}
          ref={otherCardButton}
        >
          {copy.otherCard}
        </button>
      ) : null}
      {copy.support ? (
        <p>
          <Support />
        </p>
      ) : null}
    </section>
  );
}

export type Notice =
  /** `target`: the payment and the version it was sent for. */
  | { readonly kind: 'sent'; readonly target: Target }
  /** H-5: the raise was recorded and asked; never shown as raised. */
  | { readonly kind: 'raise_sent'; readonly target: Target }
  | { readonly kind: 'raise_offline' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'refused' }
  /** `pressed`: what it was said of; a later read that shows more takes it down. */
  | {
      readonly kind: 'not_available';
      readonly about?: 'company';
      /** A raise of the hold was refused. */
      readonly raise?: boolean;
      readonly pressed: Pressed;
    }
  | { readonly kind: 'offline' }
  | {
      readonly kind: 'unsettled';
      readonly step: 'create' | 'authorize' | 'raise';
      readonly reference?: string;
    }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'returned' }
  /** Part 2 (P2-2): the server has no card entry to open here (no provider, or one this app cannot open). */
  | {
      readonly kind: 'entry_unavailable';
      /** The card was to be entered for a raise of the hold. */
      readonly raise?: boolean;
      readonly pressed: Pressed;
    }
  /** Part 2 (P2-2): card entry could not be opened just now; nothing was authorized. */
  | { readonly kind: 'entry_try_again'; readonly reference?: string }
  | undefined;

/** Why the buttons wait after a refusal as out of date; announced, and gone with the new read. */
export function RereadingNote({ on }: { readonly on: boolean }) {
  return (
    <div role="status" data-testid="payment-rereading">
      {on ? <p className="notice">{COMMAND_WORDS.rereading}</p> : null}
    </div>
  );
}

const notAvailableWords = ({
  about,
  raise = false,
}: Extract<Notice, { readonly kind: 'not_available' }>): string =>
  about === 'company'
    ? raise
      ? COMMAND_WORDS.raiseCompanyNotReady
      : COMMAND_WORDS.companyNotReady
    : raise
      ? COMMAND_WORDS.raiseNotAvailable
      : COMMAND_WORDS.notAvailable;

/** What the page says after an action, in its own polite region (never a payment result). */
export function NoticeView({ notice }: { readonly notice: Notice }) {
  const words =
    notice === undefined
      ? undefined
      : notice.kind === 'sent'
        ? COMMAND_WORDS.sent
        : notice.kind === 'conflict'
          ? COMMAND_WORDS.conflict
          : notice.kind === 'refused'
            ? COMMAND_WORDS.refused
            : notice.kind === 'not_available'
              ? notAvailableWords(notice)
              : notice.kind === 'offline'
                ? COMMAND_WORDS.offline
                : notice.kind === 'unsettled'
                  ? notice.step === 'authorize'
                    ? COMMAND_WORDS.unsettledAuthorize
                    : notice.step === 'raise'
                      ? COMMAND_WORDS.raiseUnsettled
                      : COMMAND_WORDS.unsettledCreate
                  : notice.kind === 'cancelled'
                    ? COMMAND_WORDS.cancelled
                    : notice.kind === 'entry_unavailable'
                      ? notice.raise === true
                        ? COMMAND_WORDS.raiseEntryUnavailable
                        : COMMAND_WORDS.entryUnavailable
                      : notice.kind === 'entry_try_again'
                        ? COMMAND_WORDS.entryTryAgain
                        : notice.kind === 'raise_sent'
                          ? COMMAND_WORDS.raiseSent
                          : notice.kind === 'raise_offline'
                            ? COMMAND_WORDS.raiseOffline
                            : RETURN_WORDS;
  return (
    <div aria-live="polite" data-testid="payment-notice-region">
      {words === undefined || notice === undefined ? null : (
        <p data-testid="payment-notice" data-notice={notice.kind}>
          {words}{' '}
          {(notice.kind === 'unsettled' || notice.kind === 'entry_try_again') &&
          notice.reference !== undefined ? (
            <>Reference: {notice.reference}. </>
          ) : null}
          {notice.kind === 'not_available' ||
          notice.kind === 'refused' ||
          notice.kind === 'entry_unavailable' ||
          notice.kind === 'unsettled' ? (
            <Support inText />
          ) : null}
        </p>
      )}
    </div>
  );
}

/** D-7: after a return from the card provider, only Fixora's read decides what the page shows. */
export const RETURN_WORDS =
  'You came back from the card provider. This page shows only what Fixora confirms.';

/**
 * ADR-0014: the step-up. For the authorization, the entered reference is kept in memory to send
 * again; for card entry (Part 2, P2-6) nothing was entered yet, and the person opens it again.
 */
export function StepUp({
  onResend,
  busy,
  step = 'authorize',
  priceChanged = false,
}: {
  readonly onResend: () => void;
  readonly busy: boolean;
  /** `offline`: the card was taken but the device was offline before the send (review MINOR-5). */
  readonly step?: 'authorize' | 'entry' | 'offline' | 'raise';
  /** Another price was approved since the kept card was entered (G-COM-005-33). */
  readonly priceChanged?: boolean;
}) {
  return (
    <section
      data-testid="payment-step-up"
      data-step={step}
      role="alert"
      aria-labelledby="payment-step-up-heading"
    >
      <h2 id="payment-step-up-heading">
        {step === 'offline' ? COMMAND_WORDS.keptOfflineHeading : COMMAND_WORDS.stepUpHeading}
      </h2>
      <p>
        {step === 'entry'
          ? COMMAND_WORDS.entryStepUp
          : step === 'offline'
            ? COMMAND_WORDS.keptOffline
            : step === 'raise'
              ? COMMAND_WORDS.raiseStepUp
              : COMMAND_WORDS.stepUp}
      </p>
      {priceChanged ? (
        <p data-testid="payment-price-changed">{COMMAND_WORDS.keptPriceChanged}</p>
      ) : null}
      <button
        className="secondary"
        type="button"
        data-testid="payment-resend"
        disabled={busy}
        onClick={onResend}
      >
        {step === 'entry'
          ? COMMAND_WORDS.entryReopen
          : step === 'raise'
            ? COMMAND_WORDS.raiseResend
            : COMMAND_WORDS.resend}
      </button>
    </section>
  );
}

export function PaymentInactive({ requestId }: { readonly requestId: string }) {
  return (
    <section
      data-testid="payment-inactive"
      aria-labelledby="payment-inactive-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="wallet" />
      <h2 id="payment-inactive-heading">No payment to show</h2>
      <p>
        Fixora shows the payment for the work here while a technician is assigned to this request.
        The request page shows where it stands.
      </p>
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)} className="button">
          Go to your request
        </Link>
      </p>
    </section>
  );
}

export function PaymentNoWorkOrder() {
  return (
    <section data-testid="payment-none" aria-labelledby="payment-none-heading" className="empty">
      <span aria-hidden="true" className="icon-chip" data-icon="wallet" />
      <h2 id="payment-none-heading">No work to pay for yet</h2>
      <p>Your technician has not started the work order for this visit.</p>
    </section>
  );
}

export function PaymentUnreadable({ onRetry }: { readonly onRetry: () => unknown }) {
  return (
    <section data-testid="payment-unreadable" aria-labelledby="payment-unreadable-heading">
      <h2 id="payment-unreadable-heading">The payment could not be shown</h2>
      <p>This app could not read what Fixora holds for this payment, so it shows nothing.</p>
      <p className="actions">
        <TryAgain onRetry={onRetry} /> <Support />
      </p>
    </section>
  );
}

/** OD-W6-12 placeholder: a production build shows no payment wording and offers nothing. */
export function PaymentNotOffered() {
  return (
    <section
      data-testid="payment-not-offered"
      aria-labelledby="payment-not-offered-heading"
      className="empty"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="wallet" />
      <h2 id="payment-not-offered-heading">Payment is not available in this app yet</h2>
      <p>
        <Support />
      </p>
    </section>
  );
}
