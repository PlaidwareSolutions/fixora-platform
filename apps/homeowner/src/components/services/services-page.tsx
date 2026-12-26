'use client';

import type { PropertyResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import {
  type ServicesView,
  type SettledCases,
  loadServices,
  serviceHomes,
} from '../../lib/services/load';
import { countOf, openCount } from '../../lib/services/open-count';
import { Protected } from '../protected';
import { type Part, StaleParts, isStale } from '../stale-parts';
import { StateView } from '../state-view';
import { ServicesNotRead } from './not-read';
import { ServiceRows } from './service-rows';

const HEADING = 'Open services';

/** The Services tab of the founder's mobile design: what is open in every home, then what is no longer open. */
export function ServicesList({
  view,
  showHome,
  parts,
  onRetry,
}: {
  readonly view: ServicesView;
  readonly showHome: boolean;
  readonly parts: readonly Part[];
  readonly onRetry?: () => void;
}) {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{HEADING}</h1>
          <p className="lead">What is under way in your homes, newest first.</p>
        </div>
        {view.open.length === 0 ? null : (
          <p className="actions">
            <Link href={ROUTES.diagnose} className="button">
              Start a diagnosis
            </Link>
          </p>
        )}
      </div>
      <StaleParts parts={parts} />
      {view.notRead ? <ServicesNotRead onRetry={onRetry} /> : null}
      {view.open.length === 0 && view.notRead ? null : view.open.length === 0 ? (
        <section className="empty" data-state="empty" role="status">
          <span className="icon-chip" data-icon="calendar" aria-hidden="true" />
          <p>No open services. Start a diagnosis when you need help.</p>
          <p>
            <Link href={ROUTES.diagnose} className="button">
              Start a diagnosis
            </Link>
          </p>
        </section>
      ) : (
        <ServiceRows rows={view.open} showHome={showHome} />
      )}
      {view.ended.length === 0 ? null : (
        <section aria-labelledby="ended" data-testid="ended-services">
          <h2 id="ended">No longer open</h2>
          <ServiceRows rows={view.ended} showHome={showHome} />
        </section>
      )}
      {view.mayHaveOlder ? (
        <p data-testid="services-older">
          This page shows the newest cases of each home. Older ones may be missing here.
        </p>
      ) : null}
      <p>
        <Link href={ROUTES.history}>See finished work</Link>
      </p>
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
  const { api } = useServices();
  const homes = serviceHomes(properties);
  const [settled] = useState<SettledCases>(() => new Map());
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServices(api, homes, correlationId, signal, settled),
    `services:${homes.map((home) => home.propertyId).join(',')}`,
  );
  const read = state.phase === 'success' ? state.data : undefined;
  useEffect(() => {
    if (read !== undefined) openCount.set(countOf(read));
  }, [read]);
  if (state.phase === 'error') {
    return (
      <StateView
        state={state.state}
        reference={state.failure.correlationId}
        onRetry={retry}
        pageHeading={HEADING}
      />
    );
  }
  if (state.phase !== 'success') return <StateView state="loading" />;
  return (
    <ServicesList
      view={state.data}
      showHome={homes.length > 1}
      parts={[list, { stale: isStale(state), retry }]}
      onRetry={retry}
    />
  );
}

function Services() {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'services-properties',
  );
  if (state.phase === 'error') {
    return (
      <StateView
        state={state.state}
        reference={state.failure.correlationId}
        onRetry={retry}
        pageHeading={HEADING}
      />
    );
  }
  if (state.phase !== 'success') return <StateView state="loading" />;
  // an archived home's request is still the person's: every home is read here
  return <OfHomes properties={state.data.properties} list={{ stale: state.stale, retry }} />;
}

export function ServicesPage() {
  return (
    <Protected>
      <Services />
    </Protected>
  );
}
