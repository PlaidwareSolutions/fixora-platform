'use client';

import Link from 'next/link';

import { ROUTES } from '../../lib/routes';
import type { ServicesView } from '../../lib/services/load';
import { Protected } from '../protected';
import { type Part, StaleParts } from '../stale-parts';
import { ServicesNotRead } from './not-read';
import { ServicesOfHomes } from './of-homes';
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
          This page shows the newest problems of each home. Older ones may be missing here.
        </p>
      ) : null}
      <p>
        <Link href={ROUTES.calendar}>See your visits in the calendar</Link>
      </p>
      <p>
        <Link href={ROUTES.history}>See finished work</Link>
      </p>
    </>
  );
}

export function ServicesPage() {
  return (
    <Protected>
      <ServicesOfHomes heading={HEADING}>
        {({ view, homes, parts, retry }) => (
          <ServicesList view={view} showHome={homes.length > 1} parts={parts} onRetry={retry} />
        )}
      </ServicesOfHomes>
    </Protected>
  );
}
