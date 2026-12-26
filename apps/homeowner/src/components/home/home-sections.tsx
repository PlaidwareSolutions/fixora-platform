'use client';

import type { PropertyResponse } from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { DataState } from '../../lib/property-dashboard/revalidating-load';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import {
  type ServiceHome,
  type ServicesView,
  type SettledCases,
  loadServices,
  serviceHomes,
} from '../../lib/services/load';
import { passportProgress } from '../../lib/services/passport';
import { StaleNotice } from '../property/property-views';
import { ServiceRows } from '../services/service-rows';
import { EnrollCard, FixingHero, HomeAddress, PassportCard, TradeTiles } from './home-views';

/** How many open services the home page shows before it points to the full list. */
const SHOWN = 3;

/** A part of the page that could not be read, said in its place; the rest of the page stays. */
function PartFailed({ text, onRetry }: { readonly text: string; readonly onRetry: () => void }) {
  return (
    <p role="status" className="part-failed">
      {text}{' '}
      <button type="button" className="secondary" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}

/** The open services of the homes, and under them the ones that were cancelled or found nobody. */
export function OpenServices({
  view,
  showHome,
}: {
  readonly view: ServicesView;
  readonly showHome: boolean;
}) {
  const [all, setAll] = useState(false);
  const { open, ended, mayHaveOlder } = view;
  return (
    <>
      {open.length === 0 ? null : (
        <section aria-labelledby="open-services" data-testid="open-services">
          <h2 id="open-services">Open services</h2>
          <ServiceRows rows={all ? open : open.slice(0, SHOWN)} showHome={showHome} />
          {open.length > SHOWN && !all ? (
            <p>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setAll(true);
                }}
              >
                {mayHaveOlder ? 'Show more' : `Show all ${String(open.length)}`}
              </button>
            </p>
          ) : null}
        </section>
      )}
      {ended.length === 0 ? null : (
        // a request nobody could take is said without a tap; one that was cancelled waits for one
        <details data-testid="ended-services" open={ended.some((row) => row.outcome === 'none')}>
          <summary>Cancelled and closed ({ended.length})</summary>
          <ServiceRows rows={ended} showHome={showHome} />
        </details>
      )}
      {mayHaveOlder && (all || open.length <= SHOWN) ? (
        <p data-testid="services-older">
          Only the newest cases of each home are shown here. Older ones may be missing.
        </p>
      ) : null}
    </>
  );
}

/** What the server last answered about a home that is on the page; `stale` when a newer read failed. */
interface Part {
  readonly stale: boolean;
  readonly retry: () => void;
}

/** One notice for the whole page while anything on it is kept from before a failed read. */
function Stale({ parts }: { readonly parts: readonly Part[] }) {
  const kept = parts.filter(({ stale }) => stale);
  if (kept.length === 0) return null;
  return (
    <StaleNotice
      onRetry={() => {
        for (const { retry } of kept) retry();
      }}
    />
  );
}

const isStale = (state: DataState<unknown>): boolean => state.phase === 'success' && state.stale;

function WithHome({
  homes,
  selected,
  list,
}: {
  readonly homes: readonly ServiceHome[];
  readonly selected: ServiceHome;
  readonly list: Part;
}) {
  const { api } = useServices();
  const router = useRouter();
  const [settled] = useState<SettledCases>(() => new Map());
  const services = useRevalidatingLoad(
    (correlationId, signal) => loadServices(api, homes, correlationId, signal, settled),
    `open-services:${homes.map((home) => home.propertyId).join(',')}`,
  );
  const { propertyId } = selected;
  const passport = useRevalidatingLoad(
    (correlationId) => api.call('getPropertyTwin', { params: { propertyId }, correlationId }),
    `passport:${propertyId}`,
  );
  return (
    <>
      <Stale
        parts={[
          list,
          { stale: isStale(services.state), retry: services.retry },
          { stale: isStale(passport.state), retry: passport.retry },
        ]}
      />
      <HomeAddress
        homes={homes}
        selected={selected}
        onSelect={(chosen) => {
          router.replace(ROUTES.homeFor(chosen), { scroll: false });
        }}
      />
      {services.state.phase === 'error' ? (
        <PartFailed text="Your open services could not be shown." onRetry={services.retry} />
      ) : null}
      {services.state.phase === 'success' ? (
        <OpenServices view={services.state.data} showHome={homes.length > 1} />
      ) : null}
      <PassportCard
        propertyId={propertyId}
        progress={
          passport.state.phase === 'success' ? passportProgress(passport.state.data) : undefined
        }
      />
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
  const homes = serviceHomes(properties);
  const selected = homes.find((home) => home.propertyId === asked) ?? homes[0];
  if (selected === undefined) {
    return (
      <>
        <Stale parts={[list]} />
        <EnrollCard />
        <FixingHero />
        <TradeTiles propertyId={undefined} />
      </>
    );
  }
  return <WithHome homes={homes} selected={selected} list={list} />;
}

/** The founder's home page, from the server's homes: address, open services, passport, trades. */
export function HomeSections() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'home-properties',
  );
  if (state.phase === 'success') {
    return (
      <OfHomes
        properties={state.data.properties.filter((property) => property.status !== 'ARCHIVED')}
        list={{ stale: state.stale, retry }}
      />
    );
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
