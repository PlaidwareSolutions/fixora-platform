import Link from 'next/link';
import type { Ref } from 'react';

import { type EntryResult, type PaymentEntryKind, fixtureReference } from '../../lib/payment/entry';
import { ROUTES } from '../../lib/routes';

/**
 * MINOR-4 (review round 2026-12-01): where no card entry exists (staging and production until H-2),
 * nothing is offered and nothing is sent; the page says so in place of the offer.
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
        <Link href={ROUTES.support} data-testid="payment-support">
          Fixora support can help
        </Link>
      </p>
    </section>
  );
}

/**
 * The card entry (FIX-HO-013 D-6). It holds no card field of any kind: the card is entered only on
 * the provider's own page or fields (hand-off H-2), and this component hands back the provider's
 * opaque reference or a cancel. The development fixture stands in for the provider's fields and
 * hands back a test reference; staging and production show that card entry is not available.
 */
export function PaymentEntry({
  kind,
  busy,
  onResult,
  heading,
}: {
  readonly kind: PaymentEntryKind;
  readonly busy: boolean;
  readonly onResult: (result: EntryResult) => void;
  readonly heading?: Ref<HTMLHeadingElement>;
}) {
  if (kind === 'unavailable') return <EntryUnavailable />;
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
        type="button"
        data-testid="payment-entry-cancel"
        disabled={busy}
        onClick={() => {
          onResult({ kind: 'cancelled' });
        }}
      >
        Cancel
      </button>
    </section>
  );
}
