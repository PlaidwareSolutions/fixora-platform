import Link from 'next/link';
import type { ReactNode } from 'react';

import type { WaitlistEntryResponse } from '@fixora/api-client';

import { WAITLIST_COPY } from '../../lib/onboarding-property/waitlist-copy';
import { ROUTES } from '../../lib/routes';
import { Placeholder } from '../placeholder';

/** `/waitlist`: entries with Leave, and the consent with its separate Withdraw (D7). */
export function WaitlistView({
  entries,
  consentGranted,
  busy,
  onLeave,
  onWithdraw,
  children,
}: {
  readonly entries: readonly WaitlistEntryResponse[];
  readonly consentGranted: boolean;
  readonly busy: boolean;
  readonly onLeave: (entryId: string) => void;
  readonly onWithdraw: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <h1 tabIndex={-1}>Your waitlist</h1>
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
        <p data-testid="consent-state">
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
