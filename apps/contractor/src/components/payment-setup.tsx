'use client';

import type { OwnPayeeSetupResponse } from '@fixora/api-client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { isExpiredAnswer } from '../lib/commands';
import {
  PAYMENT_SETUP_LEAVING,
  PAYMENT_SETUP_NOTES,
  PAYMENT_SETUP_SAFETY,
  type PaymentSetup,
  type PaymentSetupNote,
  buttonOf,
  noteOfFailure,
  noteOfReturn,
  noteToSay,
  providerPageOf,
  readPaymentSetup,
  wordsOf,
} from '../lib/payment-setup';
import { ROUTES } from '../lib/routes';
import { useLoad } from '../lib/use-server';

/** What the card shows. `failed`: no answer, or one that cannot be read. */
export type PaymentSetupDisplay =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'known'; readonly setup: PaymentSetup };

interface Press {
  /** A request is out, or this window is on its way to the provider. */
  readonly opening: boolean;
  readonly onPress: (step: 'START' | 'ADDRESS') => void;
}

function Known({ setup, opening, onPress }: Press & { readonly setup: PaymentSetup }) {
  const { title, text, support } = wordsOf(setup);
  const button = buttonOf(setup);
  const { answered } = setup;
  return (
    <>
      <p>
        <strong data-testid="payment-setup-title">{title}.</strong> {text}
      </p>
      {answered !== undefined ? (
        <p data-testid="payment-setup-answered">
          Our payment provider last answered on <time dateTime={answered.at}>{answered.text}</time>.
        </p>
      ) : setup.state === 'DETAILS_NEEDED' ? (
        <p data-testid="payment-setup-answered">We have not heard from our payment provider yet.</p>
      ) : null}
      {button === undefined ? null : (
        <>
          <button
            type="button"
            disabled={opening}
            onClick={() => {
              if (setup.step !== null) onPress(setup.step);
            }}
          >
            {opening ? 'Opening the page' : button}
          </button>
          <p className="help">{PAYMENT_SETUP_LEAVING}</p>
        </>
      )}
      {support === undefined ? null : (
        <p>
          <Link className="in-text" href={ROUTES.support}>
            Contact Fixora support
          </Link>{' '}
          {support}
        </p>
      )}
      <p className="help">
        {PAYMENT_SETUP_SAFETY} <small data-status="not-for-release">(Placeholder)</small>
      </p>
    </>
  );
}

/** The card over the payouts (pure: props in, markup out). */
export function PaymentSetupCard({
  display,
  note,
  opening,
  onPress,
  onRetry,
}: Press & {
  readonly display: PaymentSetupDisplay;
  /** What came of the last press, or of the way back from the provider. */
  readonly note: string | undefined;
  readonly onRetry: () => void;
}) {
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // the button is redrawn by the new read, so the focus goes to what came of the press
    if (note !== undefined) said.current?.focus();
  }, [note]);
  return (
    <section
      className="card"
      aria-labelledby="payment-setup-heading"
      aria-busy={display.kind === 'loading' || opening}
      data-testid="payment-setup"
      data-setup={display.kind === 'known' ? display.setup.state : display.kind}
    >
      <h2 id="payment-setup-heading">Payment setup</h2>
      {note === undefined ? null : (
        <p ref={said} role="status" tabIndex={-1} data-testid="payment-setup-note">
          {note}
          {note === PAYMENT_SETUP_NOTES.notYou ? (
            <>
              {' '}
              <Link className="in-text" href={ROUTES.support}>
                Contact Fixora support
              </Link>{' '}
              if there is nobody else.
            </>
          ) : null}
        </p>
      )}
      {display.kind === 'known' ? (
        <Known setup={display.setup} opening={opening} onPress={onPress} />
      ) : display.kind === 'loading' ? (
        <p role="status">Checking your payment setup.</p>
      ) : (
        <div role="alert">
          <p>We could not check your payment setup just now.</p>
          <button type="button" className="secondary" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </section>
  );
}

const OPERATION = Object.freeze({
  START: 'startOwnPayeeSetup',
  ADDRESS: 'renewOwnPayeeSetupAddress',
} as const);

/**
 * Reads it for the signed-in administrator. A refusal shows nothing: the payouts below say it once.
 *
 * A press sends one request and never repeats it by itself: every address the provider makes is one more that
 * works. The address is used once, to leave this window, and is not kept, shown or reported.
 */
export function PaymentSetupPanel({ contractorId }: { readonly contractorId: string }) {
  const { api, session } = useServices();
  const { result, retry } = useLoad<OwnPayeeSetupResponse>(
    (correlationId) => api.call('getOwnPayeeSetup', { params: { contractorId }, correlationId }),
    `payment-setup:${contractorId}`,
  );
  // the person this screen was mounted for: an address never opens for someone who signed in later
  const [owner] = useState(() => session.bind());
  const [note, setNote] = useState<PaymentSetupNote | undefined>(() =>
    typeof window === 'undefined' ? undefined : noteOfReturn(window.location.search),
  );
  const [opening, setOpening] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    // said once: a reload or a bookmark of the page is no second way back
    if (noteOfReturn(window.location.search) !== undefined) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    // the browser's Back shows this page as it was left, with the button still off
    const shownAgain = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      busy.current = false;
      setOpening(false);
      setNote(undefined);
      retry();
    };
    window.addEventListener('pageshow', shownAgain);
    return () => {
      mounted.current = false;
      window.removeEventListener('pageshow', shownAgain);
    };
  }, [retry]);

  const press = async (step: 'START' | 'ADDRESS'): Promise<void> => {
    if (busy.current || !owner.current()) return;
    busy.current = true;
    setOpening(true);
    setNote(undefined);
    let came: PaymentSetupNote = 'noAnswer';
    try {
      const answer = await owner.withRenewal(
        () => api.call(OPERATION[step], { params: { contractorId }, body: {} }),
        isExpiredAnswer,
      );
      // somebody who left the page, or signed out, is not taken to the provider
      if (!mounted.current || !owner.current()) return;
      if (answer.ok) {
        const page = providerPageOf(answer.data, contractorId);
        if (typeof page === 'string') {
          window.location.assign(page);
          return; // the button stays off until this window is gone
        }
        if (page === null) came = 'goOn';
      } else {
        came = noteOfFailure(answer.failure);
      }
    } catch {
      if (!mounted.current || !owner.current()) return;
    }
    busy.current = false;
    setOpening(false);
    setNote(came);
    // nothing was carried out for an old sign-in, and a new read would be refused as well
    if (came !== 'signIn') retry();
  };

  if (result.phase === 'error' && result.state === 'forbidden') return null;
  const setup =
    result.phase === 'success' ? readPaymentSetup(result.data, contractorId) : undefined;
  return (
    <PaymentSetupCard
      display={
        result.phase === 'loading'
          ? { kind: 'loading' }
          : setup === undefined
            ? { kind: 'failed' }
            : { kind: 'known', setup }
      }
      note={noteToSay(note, setup)}
      opening={opening}
      onPress={(step) => void press(step)}
      onRetry={retry}
    />
  );
}
