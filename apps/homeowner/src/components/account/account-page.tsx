'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { recordScreensShown } from '../../lib/records/release';
import { RECORD_WORDS } from '../../lib/records/words';
import { ROUTES } from '../../lib/routes';
import { serviceHomes } from '../../lib/services/load';
import { passportProgress } from '../../lib/services/passport';
import { Ring } from '../home/home-views';
import { Protected } from '../protected';
import { SignOutButton } from '../sign-out-button';
import { AppearanceChoice } from './appearance-choice';
import { RowIcon, type RowIconName } from './row-icon';

/**
 * The Account page of the founder's mobile design, with this platform's own rows. No name, email or
 * phone number is stored for a person, so none is shown. The design's phone-notification switch is
 * the page of notification choices here: there is no phone push. Signing out works whatever a read
 * answers.
 */
function Row({
  href,
  icon,
  value,
  children,
}: {
  readonly href: string;
  readonly icon: RowIconName;
  readonly value?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Link href={href}>
      <RowIcon name={icon} />
      <span className="row-text">{children}</span>
      {value === undefined ? null : <span className="row-value">{value}</span>}
    </Link>
  );
}

/** The passport of the first home, as the design's grouped row. */
function PassportRow({ propertyId, address }: { propertyId: string; address: string }) {
  const { api } = useServices();
  const { state } = useRevalidatingLoad(
    (correlationId) => api.call('getPropertyTwin', { params: { propertyId }, correlationId }),
    `passport:${propertyId}`,
  );
  return (
    <Link href={ROUTES.propertyFor(propertyId)} data-testid="account-passport">
      <Ring progress={state.phase === 'success' ? passportProgress(state.data) : undefined} />
      <span className="row-text">
        <strong>Home passport</strong>
        <span className="row-when">{address}</span>
      </span>
    </Link>
  );
}

function Homes() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'account-properties',
  );
  const homes =
    state.phase === 'success'
      ? serviceHomes(state.data.properties.filter((property) => property.status !== 'ARCHIVED'))
      : undefined;
  const first = homes?.[0];
  return (
    <>
      {first === undefined ? null : (
        <PassportRow propertyId={first.propertyId} address={first.address} />
      )}
      {/* always here: on a phone this row is the menu's way to the homes */}
      <Row href={ROUTES.property} icon="homes" value={homes?.length.toString()}>
        My homes
      </Row>
      {state.phase === 'error' ? (
        <div className="row" role="status">
          <span className="row-text">Your homes could not be shown.</span>
          <button type="button" className="secondary" onClick={retry}>
            Try again
          </button>
        </div>
      ) : null}
      {homes === undefined ? null : (
        <Row href={ROUTES.propertyOnboarding} icon="add">
          {first === undefined ? 'Add your home' : 'Add another home'}
        </Row>
      )}
    </>
  );
}

function Households() {
  const { api } = useServices();
  const { state } = useRevalidatingLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'account-me',
  );
  if (state.phase !== 'success') return null;
  return (state.data.households ?? []).map((household) => (
    <Row
      key={household.household_id}
      href={ROUTES.household(household.household_id)}
      icon="household"
      value={household.household_role}
    >
      Household
    </Row>
  ));
}

function Account() {
  const { settings } = useServices();
  return (
    <>
      <h1>Account</h1>
      <div className="rows">
        <div className="row profile-row">
          <span className="portrait">
            <RowIcon name="person" />
          </span>
          <span className="row-text">
            <strong>Your account</strong>
            <span className="row-status">Homeowner</span>
          </span>
        </div>
        <Homes />
        <Households />
      </div>
      <div className="rows">
        <AppearanceChoice />
        <Row href={ROUTES.accountPreferences} icon="bell">
          Notification choices
        </Row>
      </div>
      <div className="rows">
        <Row href={ROUTES.accountPasskeys} icon="key">
          Passkeys
        </Row>
        <Row href={ROUTES.accountPrivacy} icon="privacy">
          Privacy
        </Row>
        {recordScreensShown(settings.appEnv) ? (
          <Row href={ROUTES.maintenance} icon="tools">
            {RECORD_WORDS.navLabel}
          </Row>
        ) : null}
        <Row href={ROUTES.support} icon="support">
          Support
        </Row>
      </div>
      <p className="sign-out">
        <SignOutButton className="secondary" />
      </p>
    </>
  );
}

export function AccountPage() {
  return (
    <Protected>
      <Account />
    </Protected>
  );
}
