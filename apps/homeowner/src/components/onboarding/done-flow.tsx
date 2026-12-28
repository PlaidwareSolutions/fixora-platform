'use client';

import { useSearchParams } from 'next/navigation';

import { isUuid } from '@fixora/api-client';

import { usePropertyAccess } from '../../lib/onboarding-property/use-property-access';
import { StateView } from '../state-view';
import { DoneView } from './done-view';

/** The confirmation container: reads the property named in the URL (an id only). */
export function DoneFlow() {
  const raw = useSearchParams().get('property');
  const propertyId = isUuid(raw) ? raw : undefined;
  const { access, recheck } = usePropertyAccess(propertyId);
  if (propertyId === undefined)
    return <StateView state="not_found" pageHeading="Your home is added" />;
  if (access.phase === 'loading') return <StateView state="loading" />;
  if (access.phase === 'pending')
    return (
      <section role="status" data-testid="access-pending">
        <p>Your home is saved. We are still finishing setting up access.</p>
        <button className="secondary" type="button" onClick={recheck}>
          Check again
        </button>
      </section>
    );
  if (access.phase === 'error')
    return (
      <StateView
        state={access.state}
        reference={access.failure.correlationId}
        onRetry={recheck}
        pageHeading="Your home is added"
      />
    );
  return <DoneView twin={access.twin} />;
}
