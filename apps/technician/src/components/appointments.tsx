'use client';

import Link from 'next/link';
import { useEffect } from 'react';

import { useServices } from '../lib/app-context';
import { type AppointmentView, stateCopy } from '../lib/appointments';
import { POLL_INTERVAL_MS } from '../lib/offers';
import { ROUTES } from '../lib/routes';
import { type VisitsRead, useVisits } from '../lib/use-visits';
import { type JobsRead, type LeftVisit, tradeText } from '../lib/visits';
import { type Zone, UTC_ZONE } from '../lib/zoned-time';
import { StateView } from './state-view';
import { TimeRange } from './time-range';

/** When this device read the visits: its own clock, as on the other pages. */
const CLOCK = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/**
 * The server's window of an appointment, in the zone the server stated (FIX-TECH-020) or in UTC, or
 * the plain statement that it has none.
 */
export function WindowText({
  appointment,
  zone = UTC_ZONE,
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
  zone = UTC_ZONE,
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
      <p data-testid="last-updated">Last updated {CLOCK.format(read.updatedAt)}</p>
      <button type="button" className="quiet" onClick={read.refresh} disabled={read.refreshing}>
        {read.refreshing ? 'Refreshing' : 'Refresh'}
      </button>
      {read.failedAt === null ? null : (
        <p className="notice" role="status" data-testid="refresh-failed">
          Could not refresh at {CLOCK.format(read.failedAt)}. Showing the last answer.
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

const AREA_TIMES =
  "Times are in the time zone of each visit's area, or in UTC when Fixora states none.";
const JOBS_NOTE: Readonly<Record<JobsRead, string>> = {
  read: AREA_TIMES,
  kept: `${AREA_TIMES} Your job list, which states the time zones, trades and ZIP codes, could not be read again, so they are from the last time it was.`,
  waiting: 'Times are in UTC until your job list, which states the time zones, has been read.',
  failed: 'Times are in UTC: your job list, which states the time zones, could not be read.',
  refused:
    'Times are in UTC: Fixora is not showing you your job list, which states the time zones, right now.',
};

/** Which zone the times are in, and how fresh the page is. */
export function VisitsNote({ jobs }: { readonly jobs: JobsRead }) {
  return (
    <p className="footnote" data-testid="pull-note">
      {JOBS_NOTE[jobs]} This page checks again every {String(POLL_INTERVAL_MS / 1000)} seconds while
      it is open.
    </p>
  );
}

/** What changed on the schedule while it was open, until the person has seen it. */
export function LeftVisits({
  left,
  onDismiss,
}: {
  readonly left: readonly LeftVisit[];
  readonly onDismiss: () => void;
}) {
  return (
    <div className={left.length === 0 ? undefined : 'line-banner'} data-testid="left-visits">
      <div aria-live="polite">
        {left.map(({ visit, now }) => (
          <p key={visit.appointment.id}>
            <strong>
              {now === undefined ? 'A visit left your schedule: ' : 'A visit was moved: '}
            </strong>
            <TimeRange startsAt={visit.startsAt} endsAt={visit.endsAt} zone={visit.zone} />
            {now === undefined ? (
              '. Fixora does not say why here.'
            ) : (
              <>
                {' is now '}
                <TimeRange startsAt={now.startsAt} endsAt={now.endsAt} zone={now.zone} />.
              </>
            )}
          </p>
        ))}
      </div>
      {left.length === 0 ? null : (
        <button type="button" className="quiet" onClick={onDismiss}>
          Got it
        </button>
      )}
    </div>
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
      <LeftVisits left={read.left} onDismiss={read.dismissLeft} />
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
