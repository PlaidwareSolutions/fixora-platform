'use client';

import type {
  TechnicianAvailabilityResponse,
  TechnicianResponse,
  TechniciansResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../lib/app-context';
import { inStartOrder, windowParts } from '../lib/availability';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { TECHNICIAN_STATUS_LABEL, labelOf, toneOf } from '../lib/technician-status';
import { useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { Empty, PageHead, RefusedPage } from './page';
import { StateView } from './state-view';
import { TechnicianCodeNote, TechnicianName, technicianText } from './technician-name';

/**
 * The availability overview (FIX-CON-008). Read-only: a technician sets their own times in the
 * technician app (FIX-TECH-004). Everything shown is what the server answered for the company's own technicians; the client
 * never filters by organization, never computes "available now" and never offers a write. Windows are
 * supply intent, not an assignment, and the page says so. The views are pure so the unit tests render
 * them directly; the containers read through the generated client.
 */

/** Technicians per roster page: each row reads its own availability, so the fan-out stays small. */
export const PAGE_SIZE = 10;

export const INTENT_NOTE =
  'The times your technicians have told Fixora they can work. It is not a job assignment or a booking.';

export function WindowList({
  windows,
}: {
  readonly windows: TechnicianAvailabilityResponse['windows'];
}) {
  if (windows.length === 0) {
    return (
      <p className="row-note" data-testid="no-windows">
        No times set yet. The technician sets them in the Fixora technician app, once technicians
        can sign in.
      </p>
    );
  }
  return (
    <ul className="windows" aria-label="Times they can work">
      {inStartOrder(windows).map((window) => {
        const parts = windowParts(window.starts_at, window.ends_at);
        return (
          <li key={`${window.starts_at}|${window.ends_at}`} data-testid="window">
            {parts === undefined ? (
              'This time could not be read'
            ) : (
              <>
                <span>{parts.start}</span> <span>{parts.end}</span>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One technician's row: the reference and status from the roster, the windows from their own read. */
function AvailabilityRow({ technician }: { readonly technician: TechnicianResponse }) {
  const { api } = useServices();
  const { result, retry } = useLoad<TechnicianAvailabilityResponse>(
    (correlationId) =>
      api.call('getTechnicianAvailability', {
        params: { technicianId: technician.id },
        correlationId,
      }),
    `availability:${technician.id}`,
  );
  return (
    <li data-testid="availability-row" aria-label={technicianText(technician)}>
      <span className="icon-chip" data-icon="account" aria-hidden="true" />
      <div className="row-text">
        <Link className="row-title" href={`${ROUTES.technicians}/${technician.id}`}>
          <TechnicianName technician={technician} />
        </Link>
      </div>
      <strong
        className="chip"
        data-tone={toneOf(technician.status)}
        data-testid="technician-status"
        data-status={technician.status}
      >
        {labelOf(TECHNICIAN_STATUS_LABEL, technician.status)}
      </strong>
      <div className="row-more">
        {result.phase === 'loading' ? <StateView state="loading" /> : null}
        {result.phase === 'error' && result.state === 'forbidden' ? (
          <section className="state" data-state="forbidden" role="status" aria-live="polite">
            <h2>You do not have access</h2>
            <p>Your account cannot see this technician&apos;s availability.</p>
          </section>
        ) : null}
        {result.phase === 'error' && result.state !== 'forbidden' ? (
          <StateView
            state={result.state}
            reference={result.failure.correlationId}
            onRetry={retry}
          />
        ) : null}
        {result.phase === 'success' ? <WindowList windows={result.data.windows} /> : null}
      </div>
    </li>
  );
}

function OverviewPage({
  contractorId,
  after,
  first,
}: {
  readonly contractorId: string;
  readonly after?: string;
  readonly first: boolean;
}) {
  const { api } = useServices();
  const [more, setMore] = useState(false);
  const { result, retry } = useLoad<TechniciansResponse>(
    (correlationId) =>
      api.call('listTechnicians', {
        params: { contractorId },
        query: after === undefined ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, after },
        correlationId,
      }),
    `availability-roster:${contractorId}:${after ?? 'first'}`,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const { technicians, next_after: next } = result.data;
  if (technicians.length === 0 && first) {
    return (
      <Empty icon="calendar" title="No technicians yet">
        <p>Once you have technicians, the times they can work appear here.</p>
        <p>
          <Link href={ROUTES.technicianInvite}>Invite a technician</Link>
        </p>
      </Empty>
    );
  }
  return (
    <>
      <ul className="rows roster" aria-label="Technician availability">
        {technicians.map((technician) => (
          <AvailabilityRow key={technician.id} technician={technician} />
        ))}
      </ul>
      {next === null ? null : more ? (
        <OverviewPage contractorId={contractorId} after={next} first={false} />
      ) : (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setMore(true);
          }}
        >
          Show more
        </button>
      )}
    </>
  );
}

export function AvailabilityScreen() {
  const { view, retry } = useOrganization();
  const { reporter } = useServices();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.availability);
  useEffect(() => {
    if (allowed) {
      reporter.report({ kind: 'funnel', name: 'availability_viewed', route: ROUTES.availability });
    }
  }, [allowed, reporter]);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return (
    <>
      <PageHead title="Availability" lead={`${INTENT_NOTE} Times are shown in your time zone.`} />
      <OverviewPage contractorId={view.organizationId} first />
      <TechnicianCodeNote />
    </>
  );
}
