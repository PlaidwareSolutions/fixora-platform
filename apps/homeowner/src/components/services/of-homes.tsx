'use client';

import type { PropertyResponse } from '@fixora/api-client';
import { type ReactNode, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import {
  type ServiceHome,
  type ServicesView,
  type SettledCases,
  loadServices,
  serviceHomes,
} from '../../lib/services/load';
import { countOf, openCount } from '../../lib/services/open-count';
import { type Part, isStale } from '../stale-parts';
import { StateView } from '../state-view';

export interface ServicesRead {
  readonly view: ServicesView;
  readonly homes: readonly ServiceHome[];
  readonly properties: readonly PropertyResponse[];
  readonly parts: readonly Part[];
  readonly retry: () => void;
}

interface Props {
  /** The page's heading, also in the states that take the whole page. */
  readonly heading: string;
  readonly children: (read: ServicesRead) => ReactNode;
}

function OfHomes({
  properties,
  list,
  heading,
  children,
}: Props & { readonly properties: readonly PropertyResponse[]; readonly list: Part }) {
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
        pageHeading={heading}
      />
    );
  }
  if (state.phase !== 'success') return <StateView state="loading" />;
  return children({
    view: state.data,
    homes,
    properties,
    parts: [list, { stale: isStale(state), retry }],
    retry,
  });
}

/** The services of every home of the person, for the pages that show them (Services, Calendar). */
export function ServicesOfHomes({ heading, children }: Props) {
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
        pageHeading={heading}
      />
    );
  }
  if (state.phase !== 'success') return <StateView state="loading" />;
  // an archived home's request is still the person's: every home is read here
  return (
    <OfHomes
      properties={state.data.properties}
      list={{ stale: state.stale, retry }}
      heading={heading}
    >
      {children}
    </OfHomes>
  );
}
