'use client';

import type { PropertyResponse, PropertyTwinResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, useId } from 'react';

import { useServices } from '../../lib/app-context';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import {
  type ServiceHome,
  type ServicesView,
  type SettledCases,
  loadServices,
  serviceHomes,
} from '../../lib/services/load';
import { countOf, openCount } from '../../lib/services/open-count';
import { passportProgress } from '../../lib/services/passport';
import { ServicesNotRead } from '../services/not-read';
import { ServiceRows } from '../services/service-rows';
import { type Part, StaleParts, isStale } from '../stale-parts';
import { EnrollCard, FixingHero, HomeAddress, PassportCard, TradeTiles } from './home-views';
import { TryAgain } from '../try-again';

/** How many open services the home page shows before it points to the full list. */
const SHOWN = 3;

/** A part of the page that could not be read, said in its place; the rest of the page stays. */
function PartFailed({ text, onRetry }: { readonly text: string; readonly onRetry: () => void }) {
  const about = useId();
  return (
    <p role="status" className="part-failed">
      <span id={about}>{text}</span> <TryAgain inRegion onRetry={onRetry} about={about} />
    </p>
  );
}

/** The open services of the homes, and under them the ones that were cancelled or found nobody. */
export function OpenServices({
  view,
  showHome,
  onRetry,
}: {
  readonly view: ServicesView;
  readonly showHome: boolean;
  readonly onRetry?: () => void;
}) {
  const { open, ended, mayHaveOlder, notRead } = view;
  return (
    <>
      {notRead ? <ServicesNotRead onRetry={onRetry} /> : null}
      {open.length === 0 ? null : (
        <section aria-labelledby="open-services" data-testid="open-services" className="plain">
          <h2 id="open-services">Open services</h2>
          <ServiceRows rows={open.slice(0, SHOWN)} showHome={showHome} />
          {open.length > SHOWN ? (
            <p>
              <Link href={ROUTES.services}>
                {mayHaveOlder || notRead ? 'See all services' : `See all ${String(open.length)}`}
              </Link>
            </p>
          ) : null}
        </section>
      )}
      {ended.length === 0 ? null : (
        // a request nobody could take is said without a tap; one that was cancelled waits for one
        <details data-testid="ended-services" open={ended.some((row) => row.outcome === 'none')}>
          <summary>No longer open ({ended.length})</summary>
          <ServiceRows rows={ended} showHome={showHome} />
        </details>
      )}
      {mayHaveOlder && open.length <= SHOWN ? (
        <p data-testid="services-older">
          Only the newest problems of each home are shown here. Older ones may be missing.
        </p>
      ) : null}
    </>
  );
}

function WithHome({
  homes,
  every,
  selected,
  list,
}: {
  readonly homes: readonly ServiceHome[];
  /** With the archived homes: a request there is still the person's. */
  readonly every: readonly ServiceHome[];
  /** The home the page is about; none when every home is archived. */
  readonly selected: ServiceHome | undefined;
  readonly list: Part;
}) {
  const { api } = useServices();
  const router = useRouter();
  const [settled] = useState<SettledCases>(() => new Map());
  const services = useRevalidatingLoad(
    (correlationId, signal) => loadServices(api, every, correlationId, signal, settled),
    `open-services:${every.map((home) => home.propertyId).join(',')}`,
  );
  const read = services.state.phase === 'success' ? services.state.data : undefined;
  useEffect(() => {
    if (read !== undefined) openCount.set(countOf(read));
  }, [read]);
  const propertyId = selected?.propertyId;
  const passport = useRevalidatingLoad<PropertyTwinResponse>(
    (correlationId) =>
      propertyId === undefined
        ? Promise.resolve('pending')
        : api.call('getPropertyTwin', { params: { propertyId }, correlationId }),
    `passport:${propertyId ?? 'none'}`,
  );
  return (
    <>
      <StaleParts
        parts={[
          list,
          { stale: isStale(services.state), retry: services.retry },
          { stale: isStale(passport.state), retry: passport.retry },
        ]}
      />
      {selected === undefined ? null : (
        <HomeAddress
          homes={homes}
          selected={selected}
          onSelect={(chosen) => {
            router.replace(ROUTES.homeFor(chosen), { scroll: false });
          }}
        />
      )}
      {services.state.phase === 'error' ? (
        <PartFailed text="Your open services could not be shown." onRetry={services.retry} />
      ) : null}
      {services.state.phase === 'success' ? (
        <OpenServices
          view={services.state.data}
          showHome={every.length > 1}
          onRetry={services.retry}
        />
      ) : null}
      {propertyId === undefined ? (
        <EnrollCard />
      ) : (
        <PassportCard
          propertyId={propertyId}
          progress={
            passport.state.phase === 'success' ? passportProgress(passport.state.data) : undefined
          }
        />
      )}
      <FixingHero />
      <TradeTiles propertyId={propertyId} />
    </>
  );
}

function OfHomes({
  properties,
  list,
}: {
  readonly properties: readonly PropertyResponse[];
  readonly list: Part;
}) {
  const asked = useSearchParams().get('home');
  const homes = serviceHomes(properties.filter((property) => property.status !== 'ARCHIVED'));
  const selected = homes.find((home) => home.propertyId === asked) ?? homes[0];
  // no home at all: nothing to read. An archived home is read here as on the Services page
  if (properties.length === 0) {
    return (
      <>
        <StaleParts parts={[list]} />
        <EnrollCard />
        <FixingHero />
        <TradeTiles propertyId={undefined} />
      </>
    );
  }
  return (
    <WithHome homes={homes} every={serviceHomes(properties)} selected={selected} list={list} />
  );
}

/** The founder's home page, from the server's homes: address, open services, passport, trades. */
export function HomeSections() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'home-properties',
  );
  if (state.phase === 'success') {
    return <OfHomes properties={state.data.properties} list={{ stale: state.stale, retry }} />;
  }
  return (
    <>
      {state.phase === 'error' ? (
        <PartFailed text="Your homes could not be shown." onRetry={retry} />
      ) : null}
      <FixingHero />
      <TradeTiles propertyId={undefined} />
    </>
  );
}
