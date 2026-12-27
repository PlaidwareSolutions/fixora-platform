'use client';

import { type PropertyTwinResponse, isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';

import { usePropertyAccess } from '../../lib/onboarding-property/use-property-access';
import { ROUTES } from '../../lib/routes';
import { PendingAccess } from '../property/property-views';
import { Protected } from '../protected';
import { StateView } from '../state-view';

function Gated({
  heading,
  children,
}: {
  readonly heading: string;
  readonly children: (twin: PropertyTwinResponse, recheck: () => void) => ReactNode;
}) {
  const raw = useSearchParams().get('property');
  const { access, recheck } = usePropertyAccess(isUuid(raw) ? raw : undefined);
  if (!isUuid(raw)) return <StateView state="not_found" pageHeading={heading} />;
  if (access.phase === 'loading') return <StateView state="loading" />;
  if (access.phase === 'pending') {
    return (
      <>
        <h1>{heading}</h1>
        <PendingAccess waiting={false} onRecheck={recheck} />
      </>
    );
  }
  if (access.phase === 'error') {
    return (
      <StateView
        state={access.state}
        reference={access.failure.correlationId}
        onRetry={recheck}
        pageHeading={heading}
      />
    );
  }
  if (access.twin.property.status === 'ARCHIVED') {
    return (
      <>
        <h1>{heading}</h1>
        <ArchivedHome propertyId={raw} />
      </>
    );
  }
  return children(access.twin, recheck);
}

/** An archived home is kept as it is: the server refuses every change to it. */
export function ArchivedHome({ propertyId }: { readonly propertyId: string }) {
  return (
    <section className="empty" data-state="archived" role="status">
      <span aria-hidden="true" className="icon-chip" data-icon="property" />
      <h2>This home is archived</h2>
      <p>What is recorded for it stays readable, but it can no longer be changed.</p>
      <p>
        <Link href={ROUTES.propertyFor(propertyId)} className="button">
          Back to your home
        </Link>
      </p>
    </section>
  );
}

/** A page that changes one home: signed in, the home readable, and not archived. */
export function EditGate(props: {
  readonly heading: string;
  readonly children: (twin: PropertyTwinResponse, recheck: () => void) => ReactNode;
}) {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <Gated {...props} />
      </Suspense>
    </Protected>
  );
}
