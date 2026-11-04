import Link from 'next/link';
import type { ReactNode } from 'react';

import type { PropertyResponse } from '@fixora/api-client';

import { WAITLIST_COPY } from '../../lib/onboarding-property/waitlist-copy';
import { ROUTES } from '../../lib/routes';

/** The out-of-area outcome (FIX-HO-002 D6): the waitlist offer with its own consent, or save the address. */
export function OutOfAreaView({
  consentChecked,
  onConsent,
  joined,
  busy,
  onJoin,
  onSaveAnyway,
  children,
}: {
  readonly consentChecked: boolean;
  readonly onConsent: (checked: boolean) => void;
  readonly joined: boolean;
  readonly busy: boolean;
  readonly onJoin: () => void;
  readonly onSaveAnyway: () => void;
  readonly children?: ReactNode;
}) {
  if (joined) {
    return (
      <section aria-labelledby="joined-heading" data-testid="waitlist-joined">
        <h1 id="joined-heading">You are on the waitlist</h1>
        <p>We will tell you when Fixora serves your area.</p>
        <p>
          <Link href={ROUTES.waitlist}>See or change your waitlist entries</Link>
        </p>
        <p>
          <button type="button" disabled={busy} onClick={onSaveAnyway}>
            Save this address as my home anyway
          </button>
        </p>
        {children}
      </section>
    );
  }
  return (
    <section aria-labelledby="out-heading" data-testid="out-of-area">
      <h1 id="out-heading">Fixora does not serve your area yet</h1>
      <p>You can join the waitlist for your area, or save this address as your home.</p>
      <fieldset>
        <legend>Waitlist</legend>
        <p>
          <input
            id="waitlist-consent"
            type="checkbox"
            checked={consentChecked}
            onChange={(event) => {
              onConsent(event.target.checked);
            }}
          />{' '}
          <label htmlFor="waitlist-consent">{WAITLIST_COPY.consentLabel}</label>
        </p>
        <p className="muted">{WAITLIST_COPY.consentNote}</p>
        {consentChecked ? null : <p>{WAITLIST_COPY.nothingKept}</p>}
        <button type="button" disabled={busy || !consentChecked} onClick={onJoin}>
          Join the waitlist
        </button>
      </fieldset>
      {children}
      <p>
        <button type="button" disabled={busy} onClick={onSaveAnyway}>
          Save this address as my home
        </button>
      </p>
    </section>
  );
}

export type AccessView = 'waiting' | 'ready' | 'pending';

/** The created property: what the server recorded and the access state (D3). */
export function CreatedView({
  property,
  access,
  onRecheck,
  equipmentHref,
  doneHref,
  children,
}: {
  readonly property: PropertyResponse;
  readonly access: AccessView;
  readonly onRecheck: () => void;
  readonly equipmentHref: string;
  readonly doneHref: string;
  readonly children?: ReactNode;
}) {
  const geography = property.geography;
  const served = geography.market_name !== null;
  return (
    <section aria-labelledby="created-heading" data-testid="created">
      <h1 id="created-heading">Your home is saved</h1>
      <dl>
        <dt>Status</dt>
        <dd data-testid="property-status">{property.status}</dd>
        {served ? (
          <>
            <dt>Market</dt>
            <dd data-testid="market-name">{geography.market_name}</dd>
            {geography.service_region_name === null ? null : (
              <>
                <dt>Service region</dt>
                <dd data-testid="region-name">{geography.service_region_name}</dd>
              </>
            )}
            {geography.community_name === null ? null : (
              <>
                <dt>Community</dt>
                <dd>{geography.community_name}</dd>
              </>
            )}
          </>
        ) : null}
      </dl>
      {served ? null : (
        <p>Fixora does not serve this area yet, so there is nothing to book here.</p>
      )}
      {access === 'waiting' ? (
        <p role="status" data-testid="access-waiting">
          Setting up access to your home.
        </p>
      ) : null}
      {access === 'pending' ? (
        <section role="status" data-testid="access-pending">
          <p>Your home is saved. We are still finishing setting up access.</p>
          <button type="button" onClick={onRecheck}>
            Check again
          </button>
        </section>
      ) : null}
      {children}
      {access === 'ready' ? (
        <p>
          <Link href={equipmentHref}>Add equipment details</Link> or{' '}
          <Link href={doneHref}>finish for now</Link>.
        </p>
      ) : (
        <p>
          <span aria-disabled="true">Add equipment details</span> and finishing wait for access.
        </p>
      )}
    </section>
  );
}
