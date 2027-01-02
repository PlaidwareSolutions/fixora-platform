'use client';

import Link from 'next/link';
import { type Ref, useEffect, useRef, useState } from 'react';

import {
  type EntryResult,
  type FieldsOpener,
  type MountedFields,
  PAYMENT_OFF_TEXT,
  type ProviderEntry,
  fixtureReference,
  openProviderFields,
} from '../../lib/payment/entry';
import { ROUTES } from '../../lib/routes';

/** The entry the screen opened: the development fixture, or the provider's fields with their entry. */
export type OpenEntry =
  { readonly kind: 'fixture' } | { readonly kind: 'provider'; readonly entry: ProviderEntry };

/**
 * MINOR-4 (review round 2026-12-01): where no card entry is offered (production, OD-W6-09), nothing
 * is offered and nothing is sent; the page says so in place of the offer.
 */
export function EntryUnavailable() {
  return (
    <section
      data-testid="payment-entry"
      data-entry="unavailable"
      aria-labelledby="payment-entry-heading"
    >
      <h2 id="payment-entry-heading">Card entry</h2>
      <p data-testid="payment-entry-unavailable">
        Card entry is not available in this app yet, so nothing can be authorized here.{' '}
        <Link className="in-text" href={ROUTES.support} data-testid="payment-support">
          Fixora support can help
        </Link>
      </p>
    </section>
  );
}

/** In place of the offer, before anything is pressed: the server takes no payment (`payment_available`). */
export function PaymentOff() {
  return (
    <section data-testid="payment-off" aria-labelledby="payment-off-heading">
      <h2 id="payment-off-heading">Card entry</h2>
      <p>
        {PAYMENT_OFF_TEXT}{' '}
        <Link className="in-text" href={ROUTES.support} data-testid="payment-support">
          Fixora support can help
        </Link>
      </p>
    </section>
  );
}

/** What the provider's fields section says (placeholder wording, OD-W6-12). */
export const PROVIDER_ENTRY_WORDS = Object.freeze({
  heading: 'Card entry',
  intro:
    'Your card is entered with the card provider, in its own fields below. Fixora never sees or keeps your card details.',
  loading: 'Loading the card provider’s fields.',
  loadFailed:
    'The card provider’s fields could not be loaded, so nothing was sent. Close card entry and try again.',
  incomplete: 'The card provider needs something more in its fields above. Nothing was sent.',
  notTaken:
    'The card provider did not take this card. Nothing was sent to Fixora and nothing was charged. Check the fields above and try again, or close card entry.',
  expired:
    'This card entry is no longer valid. Nothing was sent. Close card entry and open it again.',
  confirm: 'Use this card',
  cancel: 'Cancel',
});

type FieldsPhase = 'loading' | 'ready' | 'load_failed';
type FieldsMessage = 'incomplete' | 'notTaken' | 'expired' | undefined;

/**
 * The provider's own fields (FIX-HO-013 Part 2, P2-3, P2-5). The provider draws them in its own
 * frames inside the container; this component holds no card field, reads nothing of the card and
 * hands back only the provider's opaque reference or a cancel. Closing destroys the fields.
 */
function ProviderFields({
  entry,
  busy,
  onResult,
  heading,
  open,
}: {
  readonly entry: ProviderEntry;
  readonly busy: boolean;
  readonly onResult: (result: EntryResult) => void;
  readonly heading?: Ref<HTMLHeadingElement> | undefined;
  readonly open: FieldsOpener;
}) {
  const container = useRef<HTMLDivElement>(null);
  const fields = useRef<MountedFields | undefined>(undefined);
  const confirming = useRef(false);
  // false once the section is gone: a confirmation that answers later hands nothing back
  const shown = useRef(true);
  const [phase, setPhase] = useState<FieldsPhase>('loading');
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<FieldsMessage>(undefined);

  useEffect(() => {
    const target = container.current;
    if (target === null) return;
    let live = true;
    shown.current = true;
    void open(entry, target).then((mounted) => {
      if (!live) {
        mounted?.close();
        return;
      }
      fields.current = mounted;
      setPhase(mounted === undefined ? 'load_failed' : 'ready');
    });
    return () => {
      live = false;
      shown.current = false;
      fields.current?.close();
      fields.current = undefined;
    };
  }, [entry, open]);

  async function confirm(): Promise<void> {
    const mounted = fields.current;
    // one confirmation at a time: a second tap asks the provider nothing
    if (mounted === undefined || confirming.current) return;
    confirming.current = true;
    setWorking(true);
    setMessage(undefined);
    // the path alone: a return from the provider is a prompt to read Fixora again, never a result
    const answer = await mounted.confirm(`${window.location.origin}${window.location.pathname}`);
    confirming.current = false;
    // review MINOR-2, MINOR-3: closed or cancelled meanwhile: the late answer is dropped, unsent
    if (!shown.current) return;
    setWorking(false);
    if (answer.kind === 'method') {
      onResult({ kind: 'method', reference: answer.reference });
      return;
    }
    setMessage(answer.kind === 'not_taken' ? 'notTaken' : answer.kind);
  }

  return (
    <section
      data-testid="payment-entry"
      data-entry="provider"
      data-phase={phase}
      aria-labelledby="payment-entry-heading"
    >
      <h2 id="payment-entry-heading" tabIndex={-1} ref={heading}>
        {PROVIDER_ENTRY_WORDS.heading}
      </h2>
      <p>{PROVIDER_ENTRY_WORDS.intro}</p>
      <div ref={container} data-testid="payment-entry-fields" />
      <div aria-live="polite" data-testid="payment-entry-status">
        {phase === 'loading' ? <p>{PROVIDER_ENTRY_WORDS.loading}</p> : null}
        {phase === 'load_failed' ? (
          <p data-testid="payment-entry-load-failed">{PROVIDER_ENTRY_WORDS.loadFailed}</p>
        ) : null}
        {message === undefined ? null : (
          <p data-testid="payment-entry-message" data-message={message}>
            {PROVIDER_ENTRY_WORDS[message]}
          </p>
        )}
      </div>
      <p className="actions">
        <button
          type="button"
          data-testid="payment-entry-confirm"
          disabled={busy || working || phase !== 'ready'}
          onClick={() => {
            void confirm();
          }}
        >
          {PROVIDER_ENTRY_WORDS.confirm}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          data-testid="payment-entry-cancel"
          // never disabled by a confirmation in flight: the person can always leave card entry
          disabled={busy}
          onClick={() => {
            shown.current = false;
            onResult({ kind: 'cancelled' });
          }}
        >
          {PROVIDER_ENTRY_WORDS.cancel}
        </button>
      </p>
    </section>
  );
}

/**
 * The card entry (FIX-HO-013 D-6; Part 2 P2-3). It holds no card field of any kind: the card is
 * entered only in the provider's own fields, and this component hands back the provider's opaque
 * reference or a cancel. The development fixture stands in for the provider's fields where the
 * server has no provider, and hands back a test reference.
 */
export function PaymentEntry({
  entry,
  busy,
  onResult,
  heading,
  open = openProviderFields,
}: {
  readonly entry: OpenEntry;
  readonly busy: boolean;
  readonly onResult: (result: EntryResult) => void;
  readonly heading?: Ref<HTMLHeadingElement>;
  /** The opener of the provider's fields (a test's stand-in; the page uses the real one). */
  readonly open?: FieldsOpener;
}) {
  if (entry.kind === 'provider') {
    return (
      <ProviderFields
        entry={entry.entry}
        busy={busy}
        onResult={onResult}
        heading={heading}
        open={open}
      />
    );
  }
  return (
    <section
      data-testid="payment-entry"
      data-entry="fixture"
      aria-labelledby="payment-entry-heading"
    >
      <h2 id="payment-entry-heading" tabIndex={-1} ref={heading}>
        Card entry (test only)
      </h2>
      <p>
        This development build has no card provider. The button below stands in for the card
        provider&apos;s own page: it sends Fixora a test payment method, never a card.
      </p>
      <p className="actions">
        <button
          type="button"
          data-testid="payment-entry-fixture"
          disabled={busy}
          onClick={() => {
            onResult({ kind: 'method', reference: fixtureReference() });
          }}
        >
          Use the test payment method
        </button>{' '}
        <button
          className="secondary"
          type="button"
          data-testid="payment-entry-cancel"
          disabled={busy}
          onClick={() => {
            onResult({ kind: 'cancelled' });
          }}
        >
          Cancel
        </button>
      </p>
    </section>
  );
}
