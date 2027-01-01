'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';

import { type AllowedWindow, type BookingOffer, windowId } from '../../lib/booking/offer';
import type { OpenRequest } from '../../lib/booking/load';
import { type ClosedByFixora, type Outcome, outcomeOf } from '../../lib/booking/request-view';
import type { Refusal } from '../../lib/booking/refusal';
import { formatInstant } from '../../lib/property-dashboard/time';
import { ROUTES } from '../../lib/routes';
import { tradeName } from '../../lib/services/words';
import { CANCEL_FREE } from '../../lib/tracking/cancel-words';
import type { VisitStage } from '../../lib/tracking/visit-stage';
import { TryAgain } from '../try-again';
import { STATE_WORDS } from './booking-entry';

/**
 * The views of the request flow (FIX-HO-008 D4 to D7). The words written here are plain chrome:
 * headings, labels, and what is and is not yet true. Nothing here states a price, an amount, a
 * time a technician will come or the name of one. The server's own commitment wording (OD-W4-08)
 * is shown as it arrived and only when the server sent it. There is no cancel control here: `CancelRequest` of the tracking flow is it (G-FUL-002-1).
 */
const day = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const clock = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/**
 * A window with its zone named. With `zone` (the server's zone of the request's region, FIX-FUL-006
 * review m7) the times are in that zone; without it, in the device's zone, still named, so a time is
 * never shown without its zone.
 */
export function windowLabel(w: AllowedWindow, zone?: string): string {
  if (zone === undefined) {
    return `${day.format(new Date(w.startsAt))} to ${clock.format(new Date(w.endsAt))}`;
  }
  const inZone = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone });
  return `${inZone({ weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(w.startsAt))} to ${inZone({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(w.endsAt))}`;
}

/**
 * FIX-FUL-006 D-9: a block in the region's local time with the zone named, for example "Thursday,
 * November 26, morning, 8 AM to 12 PM, Central Time". Every part comes from the server's offer (the
 * instants, the zone, the part of the day); nothing is computed here but the formatting.
 */
export function blockLabel(w: AllowedWindow, zone: string): string {
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date(w.startsAt));
  const time = (iso: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' })
      .format(new Date(iso))
      .replace(':00', '');
  const named = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' })
    .formatToParts(new Date(w.startsAt))
    .find((part) => part.type === 'timeZoneName')?.value;
  const part = w.part === undefined ? '' : `${w.part === 'MORNING' ? 'morning' : 'afternoon'}, `;
  return `${date}, ${part}${time(w.startsAt)} to ${time(w.endsAt)}, ${named ?? zone}`;
}

/** The first run takes focus only when asked to (`onMount`); every later run (a step change) always does. */
export const takesFocus = (firstRun: boolean, onMount: boolean): boolean => !firstRun || onMount;

/**
 * Moves focus to the step heading when `step` changes, so keyboard and screen-reader users land on the new step.
 * `quiet` is for a step that ends because the person opened something else: the focus belongs there.
 */
export function useStepFocus(step: string, onMount = false, quiet = false) {
  const ref = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const firstRun = first.current;
    const focus = takesFocus(firstRun, onMount);
    first.current = false;
    // a mount that asks for the focus comes from what the person just did here: it is never quiet
    if (focus && (firstRun || !quiet)) ref.current?.focus();
    // the step decides: `onMount` is of the mount alone, and the other thing closing again changes nothing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  return ref;
}

export function BookingForm({
  offer,
  chosen,
  step,
  sending,
  onToggle,
  onReview,
  onBack,
  returned = false,
  onSend,
  caseId,
}: {
  readonly offer: BookingOffer;
  readonly chosen: ReadonlySet<string>;
  readonly step: 'choose' | 'review';
  readonly sending: boolean;
  readonly onToggle: (id: string) => void;
  readonly onReview: () => void;
  readonly onBack: () => void;
  /** The person came back to the form from an answer, so the focus goes to its heading. */
  readonly returned?: boolean;
  readonly onSend: () => void;
  readonly caseId: string;
}) {
  const picked = offer.windows.filter((w) => chosen.has(windowId(w)));
  const atLimit = picked.length >= offer.maxWindows;
  const heading = useStepFocus(step, returned);
  if (step === 'review') {
    return (
      <section
        data-testid="booking-review"
        aria-labelledby="booking-heading"
        className="card form-page"
      >
        <h1 id="booking-heading" ref={heading} tabIndex={-1}>
          Check your request
        </h1>
        <h2>Times you are available</h2>
        <ul data-testid="booking-review-windows" className="plain-rows">
          {picked.map((w) => (
            <li key={windowId(w)}>{blockLabel(w, offer.timeZone)}</li>
          ))}
        </ul>
        <p data-testid="booking-honest">
          Sending this asks Fixora to look for a technician. No technician is booked yet and no
          appointment time is confirmed.
        </p>
        {offer.notice === null ? null : <p data-testid="booking-notice">{offer.notice}</p>}
        <p role="status" aria-live="polite" data-testid="booking-sending">
          {sending ? 'Sending your request. Please wait.' : ''}
        </p>
        <p className="actions">
          <button
            type="button"
            onClick={() => {
              if (!sending) onSend();
            }}
            aria-disabled={sending}
            data-testid="booking-send"
          >
            {sending ? 'Sending' : 'Send request'}
          </button>{' '}
          <button
            className="secondary"
            type="button"
            onClick={onBack}
            disabled={sending}
            data-testid="booking-back"
          >
            Change times
          </button>
        </p>
      </section>
    );
  }
  return (
    <section
      data-testid="booking-choose"
      aria-labelledby="booking-heading"
      className="card form-page"
    >
      <h1 id="booking-heading" ref={heading} tabIndex={-1}>
        Request a technician
      </h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (picked.length > 0) onReview();
        }}
      >
        <fieldset className="windows">
          <legend>When are you available?</legend>
          <p id="booking-help" className="help">
            Choose up to {offer.maxWindows}. These are the times Fixora can take.
          </p>
          {offer.windows.map((w) => {
            const id = windowId(w);
            const on = chosen.has(id);
            return (
              <p key={id}>
                <label>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && atLimit}
                    aria-describedby="booking-help"
                    onChange={() => {
                      onToggle(id);
                    }}
                    data-testid="booking-window"
                  />{' '}
                  {blockLabel(w, offer.timeZone)}
                </label>
              </p>
            );
          })}
        </fieldset>
        <p className="actions">
          <button type="submit" disabled={picked.length === 0} data-testid="booking-review-button">
            Review request
          </button>{' '}
          <Link href={ROUTES.diagnoseResult(caseId)}>Back to your result</Link>
        </p>
      </form>
    </section>
  );
}

/**
 * The neutral sentence for each refusal. Each says only what its code means and asserts no
 * geographic or capability reason (fix round M1, m1).
 */
const REFUSAL_TEXT: Readonly<Record<Refusal['kind'], string>> = {
  windows: 'One or more of the times you chose can no longer be used.',
  trade: "This job can't be booked right now.",
  urgency: "This request's urgency can't be booked online right now.",
  unavailable: 'Requests are not available right now.',
  precondition: "This request can't be created right now.",
  other: "This request can't be created right now.",
};

/** Nothing was created. The alternative is the one the server's refusal calls for. */
export function RefusalView({
  refusal,
  onChooseAgain,
  onRetry,
}: {
  readonly refusal: Refusal;
  readonly onChooseAgain: () => void;
  readonly onRetry: () => void;
}) {
  const heading = useStepFocus('refused', true);
  return (
    <section
      role="alert"
      data-testid="booking-refused"
      data-kind={refusal.kind}
      aria-labelledby="refusal-heading"
      className="card form-page stop"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="alert" />
      <h1 id="refusal-heading" ref={heading} tabIndex={-1}>
        We could not send this request
      </h1>
      <p data-testid="booking-refused-text">{REFUSAL_TEXT[refusal.kind]} Nothing was sent.</p>
      {refusal.alternative === 'waitlist' ? (
        <p data-testid="booking-waitlist-option">
          If Fixora doesn&apos;t serve your area yet, you can{' '}
          <Link className="in-text" href={ROUTES.waitlist} data-testid="booking-waitlist">
            join the waitlist
          </Link>
          .
        </p>
      ) : null}
      <p className="actions">
        {refusal.alternative === 'choose_again' ? (
          <button type="button" onClick={onChooseAgain} data-testid="booking-choose-again">
            Choose other times
          </button>
        ) : null}
        {refusal.alternative === 'retry' ? (
          <button className="secondary" type="button" onClick={onRetry} data-testid="booking-retry">
            Try again
          </button>
        ) : null}{' '}
        <span className="foot-links">
          <Link href={ROUTES.support}>Contact support</Link> ·{' '}
          <Link href={ROUTES.home}>Back to home</Link>
        </span>
      </p>
    </section>
  );
}

/**
 * The person has an open request for this problem already, for example one whose answer was lost.
 * Nothing new was made. To open it comes first; another one is only made when it is asked for.
 */
export function OpenRequestView({
  requests,
  windows,
  zone,
  onAnother,
  onChooseAgain,
}: {
  readonly requests: readonly OpenRequest[];
  /** The times of the request that was not made. */
  readonly windows: readonly AllowedWindow[];
  readonly zone: string;
  readonly onAnother: () => void;
  readonly onChooseAgain: () => void;
}) {
  const heading = useStepFocus('open', true);
  const many = requests.length > 1;
  return (
    <section
      role="alert"
      data-testid="booking-open-request"
      aria-labelledby="open-request-heading"
      className="card form-page"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="inbox" />
      <h1 id="open-request-heading" ref={heading} tabIndex={-1}>
        {many
          ? 'You already have requests for this problem'
          : 'You already have a request for this problem'}
      </h1>
      <p>We did not make a new one.</p>
      <ul className="entries">
        {requests.map((request, index) => (
          <li key={request.id}>
            <p>
              {many ? `Request ${String(requests.length - index)}: ` : 'Your request: '}
              {STATE_WORDS[outcomeOf(request.state)]}
              {request.since === undefined ? '' : `, since ${formatInstant(request.since, zone)}`}
            </p>
            <p>
              <Link
                href={ROUTES.diagnoseRequest(request.id)}
                className="button"
                data-testid="booking-open-it"
                {...(many
                  ? { 'aria-label': `Open it: request ${String(requests.length - index)}` }
                  : {})}
              >
                Open it
              </Link>
            </p>
          </li>
        ))}
      </ul>
      <h2>Do you need a second one?</h2>
      <p>It would be a separate request, with the times you just chose:</p>
      <ul className="plain-rows">
        {windows.map((w) => (
          <li key={windowId(w)}>{blockLabel(w, zone)}</li>
        ))}
      </ul>
      <p className="actions">
        <button
          type="button"
          className="secondary"
          onClick={onAnother}
          data-testid="booking-another"
        >
          Ask for another one as well
        </button>
        <button
          type="button"
          className="secondary"
          onClick={onChooseAgain}
          data-testid="booking-open-choose-again"
        >
          Choose other times
        </button>
      </p>
    </section>
  );
}

/**
 * The server answered with an id: shown at once, before the move to the request page, and kept if
 * that move does not happen, with the link as the way on (fix round m7).
 */
export function SentView({ requestId }: { readonly requestId: string }) {
  const heading = useStepFocus('sent', true);
  return (
    <section data-testid="booking-sent" aria-labelledby="sent-heading" className="card narrow">
      <span aria-hidden="true" className="icon-chip" data-icon="check" />
      <h1 id="sent-heading" ref={heading} tabIndex={-1}>
        Your request was received
      </h1>
      <p role="status" aria-live="polite">
        No technician is booked yet and no appointment time is confirmed.
      </p>
      <p>
        <Link
          href={ROUTES.diagnoseRequest(requestId)}
          className="button"
          data-testid="booking-sent-link"
        >
          See your request
        </Link>
      </p>
    </section>
  );
}

/** No offer: nothing to request. A normal page with the way back, never a form. */
export function NoOfferView({ caseId }: { readonly caseId: string }) {
  return (
    <section
      data-testid="booking-no-offer"
      aria-labelledby="booking-heading"
      className="card narrow"
    >
      <span aria-hidden="true" className="icon-chip" data-icon="calendar" />
      <h1 id="booking-heading">Requests are not available for this result</h1>
      <p>This result cannot be turned into a request.</p>
      <p className="foot-links">
        <Link href={ROUTES.diagnoseResult(caseId)}>Back to your result</Link> ·{' '}
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

const TITLES: Readonly<Record<Outcome, { title: string; text?: string }>> = {
  matching: {
    title: 'Looking for a technician',
    text: 'Your request was received. No technician is booked yet and no appointment time is confirmed.',
  },
  manual: {
    title: 'A person is looking at your request',
    text: 'It is waiting for a person at Fixora. No technician is booked yet and no appointment time is confirmed.',
  },
  none: {
    title: 'No technician is available',
    text: 'We could not find a technician for this request.',
  },
  cancelled: {
    title: 'This request was cancelled',
    text: 'The request is closed and nothing further will happen on it.',
  },
  assigned: {
    title: 'A technician is assigned',
    text: 'Your request now has a technician.',
  },
  scheduled: {
    // the card of the visit, right below, says when
    title: 'Your appointment is scheduled',
  },
  neutral: {
    title: 'We could not show this request',
    text: 'Try again in a moment.',
  },
};

/**
 * The request itself stays "scheduled" to its end, so what became of the visit gives the heading: its own
 * card, or the card of the work, says how it stands.
 */
const STAGES: Readonly<Record<Exclude<VisitStage, 'planned'>, { title: string; text: string }>> = {
  begun: { title: "Your technician's visit", text: 'How it stands now is shown below.' },
  cancelled: {
    title: 'No visit is planned now',
    text: 'Your appointment was cancelled. Your request is still open. If a new time is set, you will see it here.',
  },
  done: {
    title: "Your technician's visit is over",
    text: "What Fixora's record says about it is shown below.",
  },
};

/** No visit can be set for the request any more, and what this person can do about it. */
export interface TimesPassed {
  /** This person may cancel the request now, as the server says. */
  readonly mayCancel: boolean;
  /** The diagnosis the request was made from: a new one starts there. */
  readonly caseId: string | undefined;
  /**
   * The server says now that no work on the request was ever started. Without it nobody is told to start
   * again or that cancelling is free: what started work costs is not decided.
   */
  readonly notStarted: boolean;
}

function TimesPassedNote({
  mayCancel,
  caseId,
  notStarted,
  technician,
}: TimesPassed & {
  /** A technician has the job: the sentence about cancelling speaks of them. */
  readonly technician: boolean;
}) {
  if (!notStarted)
    return (
      <div data-testid="request-times-passed">
        <p>
          The times given for this request have passed, and no visit is booked. Your request is
          still open.
        </p>
        <p>
          To ask what happens next,{' '}
          <Link className="in-text" href={ROUTES.support}>
            contact support
          </Link>
          .
        </p>
      </div>
    );
  return (
    <div data-testid="request-times-passed">
      {mayCancel ? (
        <>
          <p>
            The times you gave us have passed, and no visit is booked. To give new times, cancel
            this request and send a new one.
          </p>
          {technician ? <p>{CANCEL_FREE}</p> : null}
          {caseId === undefined ? null : (
            <p>
              After you cancel, start the new request from your result.{' '}
              <Link className="in-text" href={ROUTES.diagnoseResult(caseId)}>
                Open your result
              </Link>
              . If that is not possible, start a new diagnosis.
            </p>
          )}
        </>
      ) : (
        <p>
          The times given for this request have passed, and no visit is booked. The person who made
          the request can cancel it and send a new one.
        </p>
      )}
    </div>
  );
}

/** A request a person at Fixora closed: who did it, and why when the server tells the reason. */
const CLOSED_BY_FIXORA = {
  title: 'Fixora closed this request',
  reasons: {
    HOMEOWNER_NOT_REACHED: 'We tried to reach you and could not, so a person at Fixora closed it.',
    HOMEOWNER_ASKED: 'Someone in your household asked us to close it, and a person at Fixora did.',
  },
  other: 'A person at Fixora closed it. Contact support if you want to know more.',
  after: 'Nothing further will happen on it. If you still need help, you can send a new request.',
} as const;

export function RequestOutcomeView({
  outcome,
  closedByFixora,
  tradeCode,
  home,
  noVisit = false,
  timesPassed,
  visitStage = 'planned',
  stale,
  onRetry,
  notice,
  focusStep = 'read',
}: {
  readonly outcome: Outcome;
  /** Set when the server says that Fixora closed a cancelled request. */
  readonly closedByFixora?: ClosedByFixora | undefined;
  /** What the request is about, as the server's code. */
  readonly tradeCode?: string | undefined;
  /** The address of the home it is for, once that was read. */
  readonly home?: string | undefined;
  /** The server says outright that the request has no current visit; a visit it names is shown by the page. */
  readonly noVisit?: boolean;
  /** Set when the server says that the times are over and no visit can be set any more. */
  readonly timesPassed?: TimesPassed | undefined;
  /** What became of the visit, as its own card and the card of the work were last read. */
  readonly visitStage?: VisitStage;
  readonly stale: boolean;
  readonly onRetry: () => void;
  readonly notice?: string | null;
  /** A change of this word gives the heading the focus: the person's own action led here and their button is gone. */
  readonly focusStep?: string;
}) {
  // the server says it only while no visit stands; words about a visit that began or is over stay
  const passed =
    outcome === 'assigned' ||
    outcome === 'manual' ||
    (outcome === 'scheduled' && (visitStage === 'planned' || visitStage === 'cancelled'))
      ? timesPassed
      : undefined;
  const copy =
    outcome === 'cancelled' && closedByFixora !== undefined
      ? {
          title: CLOSED_BY_FIXORA.title,
          text: `${closedByFixora === null ? CLOSED_BY_FIXORA.other : CLOSED_BY_FIXORA.reasons[closedByFixora]} ${CLOSED_BY_FIXORA.after}`,
        }
      : outcome === 'manual' && passed !== undefined
        ? // no word of a technician who is not booked "yet": none can be any more
          { title: TITLES.manual.title, text: 'It is waiting for a person at Fixora.' }
        : outcome === 'scheduled' && passed !== undefined
          ? {
              title: STAGES.cancelled.title,
              // said only once the visit itself was read
              text: visitStage === 'cancelled' ? 'Your appointment was cancelled.' : undefined,
            }
          : outcome === 'scheduled' && visitStage !== 'planned'
            ? STAGES[visitStage]
            : TITLES[outcome];
  const heading = useStepFocus(focusStep);
  return (
    <section data-testid="request-outcome" data-outcome={outcome} aria-labelledby="request-heading">
      <h1 id="request-heading" ref={heading} tabIndex={-1}>
        Your request
      </h1>
      {/* outside the live region: it is read later and must not repeat the state */}
      {home === undefined ? null : <p data-testid="request-home">Home: {home}</p>}
      <div role="status" aria-live="polite" className="card">
        <span aria-hidden="true" className="icon-chip" data-icon="route" />
        {tradeCode === undefined ? null : (
          <p data-testid="request-trade">Service: {tradeName(tradeCode)}</p>
        )}
        <h2 data-testid="request-title">{copy.title}</h2>
        {copy.text === undefined ? null : <p data-testid="request-text">{copy.text}</p>}
        {passed === undefined ? null : (
          <TimesPassedNote {...passed} technician={outcome !== 'manual'} />
        )}
        {outcome === 'assigned' && noVisit && passed === undefined ? (
          <div data-testid="request-no-visit">
            <p>No visit time is set for this request yet. Once it is, you will see it here.</p>
            <p>
              <Link href={ROUTES.calendar}>Open your calendar</Link>
            </p>
          </div>
        ) : null}
        {stale ? (
          <p className="notice stale" data-testid="request-stale">
            This may be out of date. <TryAgain onRetry={onRetry} />
          </p>
        ) : null}
      </div>
      {notice === undefined || notice === null ? null : <p>{notice}</p>}
      {outcome === 'neutral' ? (
        <p>
          <TryAgain onRetry={onRetry} />
        </p>
      ) : null}
    </section>
  );
}

/** The ways on from the request page, after everything the page says about the request. */
export function RequestFootLinks() {
  return (
    <p className="foot-links" data-testid="request-foot">
      <Link href={ROUTES.support}>Contact support</Link> ·{' '}
      <Link href={ROUTES.home}>Back to home</Link>
    </p>
  );
}
