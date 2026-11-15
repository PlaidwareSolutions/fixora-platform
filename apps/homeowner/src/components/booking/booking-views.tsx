import Link from 'next/link';

import { type AllowedWindow, type BookingOffer, windowId } from '../../lib/booking/offer';
import type { Outcome } from '../../lib/booking/request-view';
import type { Refusal } from '../../lib/booking/refusal';
import { ROUTES } from '../../lib/routes';

/**
 * The views of the request flow (FIX-HO-008 D4 to D7). The words written here are plain chrome:
 * headings, labels, and what is and is not yet true. Nothing here states a price, an amount, a
 * time a technician will come or the name of one. The server's own commitment wording (OD-W4-08)
 * is shown as it arrived and only when the server sent it. There is no cancel control (OD-W4-10).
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

export function windowLabel(w: AllowedWindow): string {
  return `${day.format(new Date(w.startsAt))} to ${clock.format(new Date(w.endsAt))}`;
}

export function BookingForm({
  offer,
  chosen,
  step,
  sending,
  onToggle,
  onReview,
  onBack,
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
  readonly onSend: () => void;
  readonly caseId: string;
}) {
  const picked = offer.windows.filter((w) => chosen.has(windowId(w)));
  const atLimit = picked.length >= offer.maxWindows;
  if (step === 'review') {
    return (
      <section data-testid="booking-review" aria-labelledby="booking-heading">
        <h1 id="booking-heading">Check your request</h1>
        <h2>Times you are available</h2>
        <ul data-testid="booking-review-windows">
          {picked.map((w) => (
            <li key={windowId(w)}>{windowLabel(w)}</li>
          ))}
        </ul>
        <p data-testid="booking-honest">
          Sending this asks Fixora to look for a technician. No technician is booked yet and no
          appointment time is confirmed.
        </p>
        {offer.notice === null ? null : <p data-testid="booking-notice">{offer.notice}</p>}
        <p>
          <button type="button" onClick={onSend} disabled={sending} data-testid="booking-send">
            {sending ? 'Sending' : 'Send request'}
          </button>{' '}
          <button type="button" onClick={onBack} disabled={sending} data-testid="booking-back">
            Change times
          </button>
        </p>
      </section>
    );
  }
  return (
    <section data-testid="booking-choose" aria-labelledby="booking-heading">
      <h1 id="booking-heading">Request a technician</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (picked.length > 0) onReview();
        }}
      >
        <fieldset>
          <legend>When are you available?</legend>
          <p id="booking-help">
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
                  {windowLabel(w)}
                </label>
              </p>
            );
          })}
        </fieldset>
        <p>
          <button type="submit" disabled={picked.length === 0} data-testid="booking-review-button">
            Review request
          </button>{' '}
          <Link href={ROUTES.diagnoseResult(caseId)}>Back to your result</Link>
        </p>
      </form>
    </section>
  );
}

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
  return (
    <section
      role="alert"
      data-testid="booking-refused"
      data-kind={refusal.kind}
      aria-labelledby="refusal-heading"
    >
      <h1 id="refusal-heading">We could not send this request</h1>
      <p data-testid="booking-refused-text">
        {refusal.kind === 'windows'
          ? 'One or more of the times you chose can no longer be used.'
          : refusal.kind === 'unavailable'
            ? 'Requests are not available right now.'
            : 'We cannot take a request for this job here.'}{' '}
        Nothing was sent.
      </p>
      <p>
        {refusal.alternative === 'choose_again' ? (
          <button type="button" onClick={onChooseAgain} data-testid="booking-choose-again">
            Choose other times
          </button>
        ) : null}
        {refusal.alternative === 'retry' ? (
          <button type="button" onClick={onRetry} data-testid="booking-retry">
            Try again
          </button>
        ) : null}
        {refusal.alternative === 'waitlist' ? (
          <Link href={ROUTES.waitlist} data-testid="booking-waitlist">
            See the waitlist
          </Link>
        ) : null}{' '}
        <Link href={ROUTES.support}>Contact support</Link> ·{' '}
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

/** No offer: nothing to request. A normal page with the way back, never a form. */
export function NoOfferView({ caseId }: { readonly caseId: string }) {
  return (
    <section data-testid="booking-no-offer" aria-labelledby="booking-heading">
      <h1 id="booking-heading">Requests are not available for this result</h1>
      <p>This result cannot be turned into a request.</p>
      <p>
        <Link href={ROUTES.diagnoseResult(caseId)}>Back to your result</Link> ·{' '}
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

const TITLES: Readonly<Record<Outcome, { title: string; text: string }>> = {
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
  moved_on: {
    title: 'Your request has moved on',
    text: 'This request is past the looking stage. Details are not shown on this screen yet.',
  },
  neutral: {
    title: 'We could not show this request',
    text: 'Try again in a moment.',
  },
};

export function RequestOutcomeView({
  outcome,
  stale,
  onRetry,
  notice,
}: {
  readonly outcome: Outcome;
  readonly stale: boolean;
  readonly onRetry: () => void;
  readonly notice?: string | null;
}) {
  const copy = TITLES[outcome];
  return (
    <section data-testid="request-outcome" data-outcome={outcome} aria-labelledby="request-heading">
      <h1 id="request-heading">Your request</h1>
      <div role="status" aria-live="polite">
        <h2 data-testid="request-title">{copy.title}</h2>
        <p data-testid="request-text">{copy.text}</p>
        {stale ? (
          <p data-testid="request-stale">
            This may be out of date.{' '}
            <button type="button" onClick={onRetry}>
              Try again
            </button>
          </p>
        ) : null}
      </div>
      {notice === undefined || notice === null ? null : <p>{notice}</p>}
      <p>
        {outcome === 'neutral' ? (
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        ) : null}{' '}
        <Link href={ROUTES.support}>Contact support</Link> ·{' '}
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}
