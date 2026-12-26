'use client';

import type { PropertyResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

import { useServices } from '../../lib/app-context';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { type ServiceHome, loadServices, serviceHomes } from '../../lib/services/load';
import { openCount } from '../../lib/services/open-count';
import { passportProgress } from '../../lib/services/passport';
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

function OpenServices({ homes }: { readonly homes: readonly ServiceHome[] }) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServices(api, homes, correlationId, signal),
    `open-services:${homes.map((home) => home.propertyId).join(',')}`,
  );
  const count = state.phase === 'success' ? state.data.open.length : undefined;
  useEffect(() => {
    if (count !== undefined) openCount.set(count);
  }, [count]);
  if (state.phase === 'error') {
    return <PartFailed text="Your open services could not be shown." onRetry={retry} />;
  }
  if (state.phase !== 'success' || state.data.open.length === 0) return null;
  const { open } = state.data;
  return (
    <section aria-labelledby="open-services" data-testid="open-services">
      <h2 id="open-services">Open services</h2>
      <ServiceRows rows={open.slice(0, SHOWN)} showHome={homes.length > 1} />
      {open.length > SHOWN ? (
        <p>
          <Link href={ROUTES.services}>See all {String(open.length)}</Link>
        </p>
      ) : null}
    </section>
  );
}

function Passport({ propertyId }: { readonly propertyId: string }) {
  const { api } = useServices();
  const { state } = useRevalidatingLoad(
    (correlationId) => api.call('getPropertyTwin', { params: { propertyId }, correlationId }),
    `passport:${propertyId}`,
  );
  return (
    <PassportCard
      propertyId={propertyId}
      progress={state.phase === 'success' ? passportProgress(state.data) : undefined}
    />
  );
}

function OfHomes({ all }: { readonly all: readonly PropertyResponse[] }) {
  const router = useRouter();
  const asked = useSearchParams().get('home');
  const homes = serviceHomes(all.filter((property) => property.status !== 'ARCHIVED'));
  const selected = homes.find((home) => home.propertyId === asked) ?? homes[0];
  if (selected === undefined) {
    return (
      <>
        <EnrollCard />
        <FixingHero />
        <TradeTiles propertyId={undefined} />
      </>
    );
  }
  return (
    <>
      <HomeAddress
        homes={homes}
        selected={selected}
        onSelect={(propertyId) => {
          router.replace(ROUTES.homeFor(propertyId), { scroll: false });
        }}
      />
      <OpenServices homes={serviceHomes(all)} />
      <Passport propertyId={selected.propertyId} />
      <FixingHero />
      <TradeTiles propertyId={selected.propertyId} />
    </>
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
    return <OfHomes all={state.data.properties} />;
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
