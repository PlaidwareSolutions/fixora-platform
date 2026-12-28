import Link from 'next/link';
import type { ReactNode } from 'react';

import type { PropertyResponse } from '@fixora/api-client';

import { statusLabel } from '../../lib/onboarding-property/status';
import { WAITLIST_COPY } from '../../lib/onboarding-property/waitlist-copy';
import { ROUTES } from '../../lib/routes';
import { Placeholder } from '../placeholder';

/** The out-of-area outcome (FIX-HO-002 D6): the waitlist offer with its own consent, or save the address. */
export function OutOfAreaView({
  consentChecked,
  onConsent,
  joined,
  consentOnRecord,
  busy,
  onJoin,
  onSaveAnyway,
  children,
}: {
  readonly consentChecked: boolean;
  readonly onConsent: (checked: boolean) => void;
  readonly joined: boolean;
  /** Consent was granted but no waitlist entry exists (a failed join, then unticking). */
  readonly consentOnRecord: boolean;
  readonly busy: boolean;
  readonly onJoin: () => void;
  readonly onSaveAnyway: () => void;
  readonly children?: ReactNode;
}) {
  if (joined) {
    return (
      <section
        aria-labelledby="joined-heading"
        data-testid="waitlist-joined"
        className="card form-page"
      >
        <span aria-hidden="true" className="icon-chip" data-icon="check" />
        <h1 id="joined-heading" tabIndex={-1}>
          You are on the waitlist
        </h1>
        <p>
          {WAITLIST_COPY.joinedPromise} <Placeholder status="not-for-release" />
        </p>
        <p>
          <Link href={ROUTES.waitlist}>See or change your waitlist entries</Link>
        </p>
        <p>
          <button className="secondary" type="button" disabled={busy} onClick={onSaveAnyway}>
            Save this address as my home anyway
          </button>
        </p>
        {children}
      </section>
    );
  }
  return (
    <section aria-labelledby="out-heading" data-testid="out-of-area" className="card form-page">
      <span aria-hidden="true" className="icon-chip" data-icon="pin" />
      <h1 id="out-heading" tabIndex={-1}>
        Fixora does not serve your area yet
      </h1>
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
        {consentChecked ? null : <p>{WAITLIST_COPY.nothingKept}</p>}
        <p className="help">
          {WAITLIST_COPY.beingPrepared} <Placeholder status="not-for-release" />
        </p>
        {consentOnRecord ? (
          <p role="status" data-testid="consent-on-record">
            Your consent is on record but you are not on the waitlist. You can withdraw it on{' '}
            <Link className="in-text" href={ROUTES.waitlist}>
              your waitlist page
            </Link>
            .
          </p>
        ) : null}
        <button type="button" disabled={busy || !consentChecked} onClick={onJoin}>
          Join the waitlist
        </button>
      </fieldset>
      {children}
      <p>
        <button className="secondary" type="button" disabled={busy} onClick={onSaveAnyway}>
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
    <section aria-labelledby="created-heading" data-testid="created" className="card form-page">
      <span aria-hidden="true" className="icon-chip" data-icon="check" />
      <h1 id="created-heading" tabIndex={-1}>
        Your home is saved
      </h1>
      <dl>
        <dt>Status</dt>
        <dd data-testid="property-status">{statusLabel(property.status)}</dd>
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
          <button className="secondary" type="button" onClick={onRecheck}>
            Check again
          </button>
        </section>
      ) : null}
      {children}
      {access === 'ready' ? (
        <p className="actions">
          <Link href={equipmentHref} className="button">
            Add equipment details
          </Link>
          <Link href={doneHref} className="button secondary">
            Finish for now
          </Link>
        </p>
      ) : (
        <p>
          <span aria-disabled="true">Add equipment details</span> and finishing wait for access.
        </p>
      )}
    </section>
  );
}
