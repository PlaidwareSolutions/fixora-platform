'use client';

import type { OwnPayeeSetupResponse } from '@fixora/api-client';

import Link from 'next/link';

import { useServices } from '../lib/app-context';
import {
  PAYMENT_SETUP_SAFETY,
  PAYMENT_SETUP_WORDS,
  type PaymentSetup,
  readPaymentSetup,
} from '../lib/payment-setup';
import { ROUTES } from '../lib/routes';
import { useLoad } from '../lib/use-server';

/** What the card shows. `failed`: no answer, or one that cannot be read. */
export type PaymentSetupDisplay =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'known'; readonly setup: PaymentSetup };

function Known({ setup }: { readonly setup: PaymentSetup }) {
  const { title, text, support } = PAYMENT_SETUP_WORDS[setup.state];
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

/** The card over the payouts (pure: props in, markup out). It has no control to start anything (Part 2). */
export function PaymentSetupCard({
  display,
  onRetry,
}: {
  readonly display: PaymentSetupDisplay;
  readonly onRetry: () => void;
}) {
  return (
    <section
      className="card"
      aria-labelledby="payment-setup-heading"
      aria-busy={display.kind === 'loading'}
      data-testid="payment-setup"
      data-setup={display.kind === 'known' ? display.setup.state : display.kind}
    >
      <h2 id="payment-setup-heading">Payment setup</h2>
      {display.kind === 'known' ? (
        <Known setup={display.setup} />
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

/** Reads it for the signed-in administrator. A refusal shows nothing: the payouts below say it once. */
export function PaymentSetupPanel({ contractorId }: { readonly contractorId: string }) {
  const { api } = useServices();
  const { result, retry } = useLoad<OwnPayeeSetupResponse>(
    (correlationId) => api.call('getOwnPayeeSetup', { params: { contractorId }, correlationId }),
    `payment-setup:${contractorId}`,
  );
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
      onRetry={retry}
    />
  );
}
