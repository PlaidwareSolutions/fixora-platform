import Link from 'next/link';
import { type ReactNode, useEffect, useRef } from 'react';

import type { WaitlistEntryResponse } from '@fixora/api-client';

import { WAITLIST_COPY } from '../../lib/onboarding-property/waitlist-copy';
import { ROUTES } from '../../lib/routes';
import { Placeholder } from '../placeholder';

export type WaitlistDone =
  { readonly kind: 'left'; readonly zip: string } | { readonly kind: 'withdrawn' };

/** `/waitlist`: entries with Leave, and the consent with its separate Withdraw (D7). */
export function WaitlistView({
  entries,
  consentGranted,
  busy,
  done,
  onLeave,
  onWithdraw,
  children,
}: {
  readonly entries: readonly WaitlistEntryResponse[];
  readonly consentGranted: boolean;
  readonly busy: boolean;
  /** What the last press did. The page is shown anew after it, and its result takes the focus. */
  readonly done?: WaitlistDone | undefined;
  readonly onLeave: (entryId: string) => void;
  readonly onWithdraw: () => void;
  readonly children?: ReactNode;
}) {
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) result.current?.focus();
  }, [done]);
  // the list decides: not said while this ZIP code is in it, also when it was joined again elsewhere
  const left =
    done?.kind === 'left' && !entries.some((entry) => entry.postal_code === done.zip)
      ? done.zip
      : undefined;
  return (
    <>
      <h1 tabIndex={-1}>Your waitlist</h1>
      {left === undefined ? null : (
        <p ref={result} tabIndex={-1} data-testid="just-left">
          You are no longer on the waitlist for ZIP {left}.
        </p>
      )}
      {entries.length === 0 ? (
        <section className="empty">
          <span aria-hidden="true" className="icon-chip" data-icon="pin" />
          <p data-testid="no-entries">You are not on a waitlist.</p>
          <p>
            <Link href={ROUTES.propertyOnboarding} className="button">
              Add your home
            </Link>
          </p>
        </section>
      ) : (
        <ul className="rows">
          {entries.map((entry) => (
            <li key={entry.waitlist_entry_id}>
              <span className="row-text">
                <span className="row-title">ZIP {entry.postal_code}</span>
              </span>
              <button
                className="secondary"
                type="button"
                disabled={busy}
                aria-label={`Leave the waitlist for ZIP ${entry.postal_code}`}
                onClick={() => {
                  onLeave(entry.waitlist_entry_id);
                }}
              >
                Leave the waitlist
              </button>
            </li>
          ))}
        </ul>
      )}
      <section className="card">
        <h2>Your consent</h2>
        <p
          data-testid="consent-state"
          {...(done?.kind === 'withdrawn' ? { ref: result, tabIndex: -1 } : {})}
        >
          {consentGranted
            ? 'You agreed to be contacted when Fixora serves your area.'
            : 'You have not agreed to be contacted about the waitlist.'}
        </p>
        <p>
          {WAITLIST_COPY.leaveExplainer} <Placeholder status="not-for-release" />
        </p>
        {consentGranted ? (
          <button className="secondary" type="button" disabled={busy} onClick={onWithdraw}>
            Withdraw my consent
          </button>
        ) : null}
      </section>
      {children}
    </>
  );
}
