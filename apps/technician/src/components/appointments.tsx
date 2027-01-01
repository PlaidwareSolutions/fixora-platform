'use client';

import Link from 'next/link';
import { useEffect } from 'react';

import { useServices } from '../lib/app-context';
import { type AppointmentView, stateCopy } from '../lib/appointments';
import { POLL_INTERVAL_MS } from '../lib/offers';
import { ROUTES } from '../lib/routes';
import { clockHere } from '../lib/time';
import { type VisitsRead, useVisits } from '../lib/use-visits';
import { type JobsRead, tradeText } from '../lib/visits';
import { type Zone, deviceZone } from '../lib/zoned-time';
import { StateView } from './state-view';
import { TimeRange } from './time-range';

/**
 * The server's window of an appointment, in the zone the server stated (FIX-TECH-020) or in the one
 * of this device, or the plain statement that it has none.
 */
export function WindowText({
  appointment,
  zone = deviceZone(),
}: {
  readonly appointment: AppointmentView;
  readonly zone?: Zone;
}) {
  const { startsAt, endsAt } = appointment;
  if (startsAt === null || endsAt === null) {
    return <span data-testid="appointment-window">No arrival window yet</span>;
  }
  return (
    <span data-testid="appointment-window">
      <TimeRange startsAt={startsAt} endsAt={endsAt} zone={zone} />
    </span>
  );
}

const GOOD: ReadonlySet<string> = new Set(['CONFIRMED', 'EN_ROUTE', 'ARRIVED']);

/** The server's state in its fixed words, as a chip; the closing full stop is only read aloud. */
export function StateChip({ state }: { readonly state: string }) {
  const words = stateCopy(state);
  return (
    <span
      className="chip"
      data-tone={GOOD.has(state) ? 'good' : undefined}
      data-testid="appointment-state"
    >
      {words.replace(/\.$/, '')}
      {words.endsWith('.') ? <span className="hidden-words">.</span> : null}
    </span>
  );
}

/**
 * One appointment row: the trade when the job list names it (else the window is the heading), the
 * server's state in words, the window and ZIP, and one link that covers the card.
 */
export function AppointmentCard({
  appointment,
  tradeCode = null,
  postalCode = null,
  zone = deviceZone(),
}: {
  readonly appointment: AppointmentView;
  readonly tradeCode?: string | null;
  readonly postalCode?: string | null;
  readonly zone?: Zone;
}) {
  const window = <WindowText appointment={appointment} zone={zone} />;
  return (
    <article className="profile offer job-card" aria-labelledby={`appt-${appointment.id}`}>
      <h3 id={`appt-${appointment.id}`}>{tradeCode === null ? window : tradeText(tradeCode)}</h3>
      <p className="job-status">
        <StateChip state={appointment.state} />
      </p>
      {tradeCode === null ? null : (
        <dl className="facts">
          <div className="fact" data-icon="calendar">
            <dt>Arrival window</dt>
            <dd>{window}</dd>
          </div>
          <div className="fact" data-icon="pin">
            <dt>Area</dt>
            <dd>{postalCode === null ? 'Area not stated' : `ZIP ${postalCode}`}</dd>
          </div>
        </dl>
      )}
      <p className="card-link">
        <Link
          href={`${ROUTES.schedule}/${encodeURIComponent(appointment.id)}`}
          data-testid="open-appointment"
        >
          <span className="hidden-words">Open this appointment</span>
        </Link>
      </p>
    </article>
  );
}

/** When the visits were last read, the refresh, and a visible notice when the latest poll failed. */
export function VisitsFreshness({ read }: { readonly read: VisitsRead }) {
  return (
    <div className="freshness">
      <p data-testid="last-updated">Last updated {clockHere(read.updatedAt)}</p>
      <button type="button" className="quiet" onClick={read.refresh} disabled={read.refreshing}>
        {read.refreshing ? 'Refreshing' : 'Refresh'}
      </button>
      {read.failedAt === null ? null : (
        <p className="notice" role="status" data-testid="refresh-failed">
          Could not refresh at {clockHere(read.failedAt)}. Showing the last answer.
        </p>
      )}
    </div>
  );
}

/** The server refused the list: said once, with where to look next. */
export function ScheduleBlocked() {
  return (
    <section
      className="state"
      data-state="schedule_blocked"
      role="status"
      aria-labelledby="blocked"
    >
      <h2 id="blocked">The schedule is not available to you right now</h2>
      <p>
        The server is not showing appointments for your account. Check your profile status or
        contact your company or Fixora.
      </p>
    </section>
  );
}

function jobsNote(jobs: JobsRead): string {
  const here = `${deviceZone().label}, the time zone of this device`;
  const area = `Times are in the time zone of each visit's area, or in ${here}, when Fixora states none.`;
  switch (jobs) {
    case 'read':
      return area;
    case 'kept':
      return `${area} Your job list, which states the time zones, trades and ZIP codes, could not be read again, so they are from the last time it was.`;
    case 'waiting':
      return `Times are in ${here}, until your job list, which states the time zones, has been read.`;
    case 'failed':
      return `Times are in ${here}: your job list, which states the time zones, could not be read.`;
    case 'refused':
      return `Times are in ${here}: Fixora is not showing you your job list, which states the time zones, right now.`;
  }
}

/** Which zone the times are in, and how fresh the page is. */
export function VisitsNote({ jobs }: { readonly jobs: JobsRead }) {
  return (
    <p className="footnote" data-testid="pull-note">
      {jobsNote(jobs)} This page checks again every {String(POLL_INTERVAL_MS / 1000)} seconds while
      it is open.
    </p>
  );
}

/** The schedule: polls the server and shows what it says (TECH-002 pattern). */
export function AppointmentsScreen() {
  const { reporter } = useServices();
  const read = useVisits('/schedule');
  const { view } = read;

  const viewed = view.phase === 'ready';
  useEffect(() => {
    if (viewed) reporter.report({ kind: 'funnel', name: 'schedule_viewed', route: '/schedule' });
  }, [viewed, reporter]);

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={read.refresh} alwaysRetry />
    );
  }
  const freshness = <VisitsFreshness read={read} />;
  if (view.answer.kind === 'refused') {
    return (
      <>
        <ScheduleBlocked />
        {freshness}
      </>
    );
  }
  const { visits, jobs } = view.answer;
  return (
    <>
      {freshness}
      {visits.length === 0 ? (
        <section
          className="state"
          data-state="empty"
          data-icon="calendar"
          role="status"
          aria-labelledby="empty"
        >
          <h2 id="empty">No appointments</h2>
          <p>You have no appointments on your schedule. They appear here once a job is booked.</p>
        </section>
      ) : (
        <section aria-labelledby="upcoming">
          <h2 id="upcoming">Appointments ({visits.length})</h2>
          <ul className="grid wide-cards" data-testid="appointment-list">
            {visits.map((visit) => (
              <li key={visit.appointment.id}>
                <AppointmentCard {...visit} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="actions">
        <Link className="pill" href={ROUTES.calendar} data-testid="to-calendar">
          Open your calendar
        </Link>
        <Link className="pill" href={ROUTES.availability} data-testid="to-availability">
          Set your availability
        </Link>
      </p>
      <VisitsNote jobs={jobs} />
    </>
  );
}
