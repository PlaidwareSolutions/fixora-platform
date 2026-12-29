'use client';

import { useId } from 'react';
import type {
  ClientState,
  CurrentUserContextResponse,
  PropertyListResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import type { DataState } from '../../lib/property-dashboard/revalidating-load';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { recordScreensShown } from '../../lib/records/release';
import { RECORD_WORDS } from '../../lib/records/words';
import { ROUTES } from '../../lib/routes';
import { type ServiceHome, serviceHomes } from '../../lib/services/load';
import { passportProgress } from '../../lib/services/passport';
import { Ring } from '../home/home-views';
import { Protected } from '../protected';
import { SignOutButton } from '../sign-out-button';
import { type Part, StaleParts, isStale } from '../stale-parts';
import { AppearanceChoice } from './appearance-choice';
import { RowIcon, type RowIconName } from './row-icon';
import { TryAgain } from '../try-again';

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

/** A read that failed with nothing kept, said in its place with a way to try again. */
function FailedRow({
  text,
  state,
  onRetry,
}: {
  readonly text: string;
  readonly state: ClientState;
  readonly onRetry: () => void;
}) {
  const about = useId();
  return (
    <div className="row" role="alert" data-state={state}>
      <span className="row-text" id={about}>
        {text}
      </span>
      <TryAgain inRegion onRetry={onRetry} about={about} />
    </div>
  );
}

type Homes = DataState<PropertyListResponse>;
type Me = DataState<CurrentUserContextResponse>;

/** The rows of the person's homes and household, from what the server answered. */
export function PlaceRows({
  homes,
  me,
  passport,
  onRetryHomes,
  onRetryMe,
}: {
  readonly homes: Homes;
  readonly me: Me;
  readonly passport?: ReactNode;
  readonly onRetryHomes: () => void;
  readonly onRetryMe: () => void;
}) {
  const count = homes.phase === 'success' ? currentHomes(homes).length : undefined;
  return (
    <>
      {passport}
      {/* always here: on a phone this row is the menu's way to the homes */}
      <Row href={ROUTES.property} icon="homes" value={count?.toString()}>
        My homes
      </Row>
      {homes.phase === 'error' ? (
        <FailedRow
          text="Your homes could not be shown."
          state={homes.state}
          onRetry={onRetryHomes}
        />
      ) : null}
      {count === undefined ? null : (
        <Row href={ROUTES.propertyOnboarding} icon="add">
          {count === 0 ? 'Add your home' : 'Add another home'}
        </Row>
      )}
      {me.phase === 'error' ? (
        <FailedRow text="Your household could not be shown." state={me.state} onRetry={onRetryMe} />
      ) : null}
      {me.phase === 'success'
        ? (me.data.households ?? []).map((household) => (
            <Row
              key={household.household_id}
              href={ROUTES.household(household.household_id)}
              icon="household"
              value={household.household_role}
            >
              Household
            </Row>
          ))
        : null}
    </>
  );
}

function currentHomes(homes: Homes) {
  return homes.phase === 'success'
    ? serviceHomes(homes.data.properties.filter((property) => property.status !== 'ARCHIVED'))
    : [];
}

/** The rows with the passport of the first home on top, as the design's grouped row. */
function WithPassport({
  home,
  parts,
  children,
}: {
  readonly home: ServiceHome;
  readonly parts: readonly Part[];
  readonly children: (passport: ReactNode) => ReactNode;
}) {
  const { api } = useServices();
  const { propertyId } = home;
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('getPropertyTwin', { params: { propertyId }, correlationId }),
    `passport:${propertyId}`,
  );
  return (
    <>
      <StaleParts parts={[...parts, { stale: isStale(state), retry }]} />
      <div className="menu-rows">
        {children(
          <Link href={ROUTES.propertyFor(propertyId)} data-testid="account-passport">
            <Ring progress={state.phase === 'success' ? passportProgress(state.data) : undefined} />
            <span className="row-text">
              <strong>Home passport</strong>
              <span className="row-when">{home.address}</span>
            </span>
          </Link>,
        )}
      </div>
    </>
  );
}

function Places() {
  const { api } = useServices();
  const homes = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'account-properties',
  );
  const me = useRevalidatingLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'account-me',
  );
  const parts = [homes, me].map(({ state, retry }) => ({ stale: isStale(state), retry }));
  const rows = (passport?: ReactNode) => (
    <>
      <ProfileRow />
      <PlaceRows
        homes={homes.state}
        me={me.state}
        passport={passport}
        onRetryHomes={homes.retry}
        onRetryMe={me.retry}
      />
    </>
  );
  const first = currentHomes(homes.state)[0];
  if (first !== undefined) {
    return (
      <WithPassport home={first} parts={parts}>
        {rows}
      </WithPassport>
    );
  }
  return (
    <>
      <StaleParts parts={parts} />
      <div className="menu-rows">{rows()}</div>
    </>
  );
}

function ProfileRow() {
  return (
    <div className="row profile-row">
      <span className="portrait">
        <RowIcon name="person" />
      </span>
      <span className="row-text">
        <strong>Your account</strong>
        <span className="row-status">Homeowner</span>
      </span>
    </div>
  );
}

function Account() {
  const { settings } = useServices();
  return (
    <>
      <h1>Account</h1>
      <div className="account-groups">
        <div>
          <Places />
        </div>
        <div>
          <div className="menu-rows">
            <Row href={ROUTES.calendar} icon="calendar">
              Calendar
            </Row>
            <AppearanceChoice />
            <Row href={ROUTES.accountPreferences} icon="bell">
              Notification choices
            </Row>
          </div>
          <div className="menu-rows">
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
            <Row href={ROUTES.welcome} icon="route">
              How Fixora works
            </Row>
            <Row href={ROUTES.support} icon="support">
              Support
            </Row>
          </div>
        </div>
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
