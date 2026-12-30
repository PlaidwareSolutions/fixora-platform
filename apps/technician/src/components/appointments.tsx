'use client';

import {
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import {
  type AppointmentView,
  type ScheduleAnswer,
  loadAppointments,
  stateCopy,
} from '../lib/appointments';
import { POLL_INTERVAL_MS } from '../lib/offers';
import { type Poller, createPoller } from '../lib/poller';
import { ROUTES } from '../lib/routes';
import { type Zone, deviceZone, whenIn } from '../lib/zoned-time';
import { isExpiredAnswer } from '../lib/use-load';
import { clockHere } from '../lib/time';
import { StateView } from './state-view';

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
      <time dateTime={startsAt}>{whenIn(startsAt, zone)}</time> to{' '}
      <time dateTime={endsAt}>{whenIn(endsAt, zone)}</time>
    </span>
  );
}

/** One appointment row: the window and the server's state in words, and a link to the detail. */
export function AppointmentCard({ appointment }: { readonly appointment: AppointmentView }) {
  return (
    <article className="profile offer" aria-labelledby={`appt-${appointment.id}`}>
      <h3 id={`appt-${appointment.id}`}>
        <WindowText appointment={appointment} />
      </h3>
      <dl>
        <dt>Status</dt>
        <dd data-testid="appointment-state">{stateCopy(appointment.state)}</dd>
      </dl>
      <p>
        <Link
          href={`${ROUTES.schedule}/${encodeURIComponent(appointment.id)}`}
          data-testid="open-appointment"
        >
          Open this appointment
        </Link>
      </p>
    </article>
  );
}

type Phase =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | { readonly phase: 'ready'; readonly answer: ScheduleAnswer };

interface Polled {
  readonly answer: ApiResult<ScheduleAnswer>;
  readonly correlationId: string;
}

/** The schedule: polls the server and shows what it says (TECH-002 pattern). */
export function AppointmentsScreen() {
  const { api, session, reporter } = useServices();
  const [view, setView] = useState<Phase>({ phase: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => Date.now());
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const pollerRef = useRef<Poller | undefined>(undefined);

  const refresh = useCallback(() => {
    void pollerRef.current?.refresh();
  }, []);

  useEffect(() => {
    const load = async (): Promise<Polled> => {
      const { correlationId } = createCorrelation();
      const answer = await session.withRenewal(
        () => loadAppointments(api, correlationId),
        isExpiredAnswer,
      );
      return { answer, correlationId };
    };
    const apply = ({ answer, correlationId }: Polled): void => {
      const at = Date.now();
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route: '/schedule',
          state,
          correlationId,
        });
        setFailedAt(at);
        setView((current) =>
          current.phase === 'ready'
            ? current
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      setFailedAt(null);
      setUpdatedAt(at);
      setView({ phase: 'ready', answer: answer.data });
    };
    const poller = createPoller({
      intervalMs: POLL_INTERVAL_MS,
      isVisible: () => document.visibilityState === 'visible',
      load,
      apply,
      onBusy: setRefreshing,
    });
    pollerRef.current = poller;
    poller.start();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poller.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      poller.stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api, session, reporter]);

  const viewed = view.phase === 'ready';
  useEffect(() => {
    if (viewed) reporter.report({ kind: 'funnel', name: 'schedule_viewed', route: '/schedule' });
  }, [viewed, reporter]);

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={refresh} alwaysRetry />
    );
  }
  const refreshButton = (
    <button type="button" onClick={refresh} disabled={refreshing}>
      {refreshing ? 'Refreshing' : 'Refresh'}
    </button>
  );
  const freshness = (
    <>
      <p data-testid="last-updated">Last updated {clockHere(updatedAt)}</p>
      {failedAt === null ? null : (
        <p className="notice" role="status" data-testid="refresh-failed">
          Could not refresh at {clockHere(failedAt)}. Showing the last answer.
        </p>
      )}
    </>
  );

  if (view.answer.kind === 'refused') {
    return (
      <>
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
        <p>{refreshButton}</p>
        {freshness}
      </>
    );
  }
  const { appointments } = view.answer;
  return (
    <>
      <p className="notice" data-testid="pull-note">
        Times are in {deviceZone().label}, the time zone of this device. The page of a visit shows
        them in the time zone of its area, where Fixora states it. This page checks again every{' '}
        {String(POLL_INTERVAL_MS / 1000)} seconds while it is open.
      </p>
      <p>{refreshButton}</p>
      {freshness}
      {appointments.length === 0 ? (
        <section className="state" data-state="empty" role="status" aria-labelledby="empty">
          <h2 id="empty">No appointments</h2>
          <p>You have no appointments on your schedule. They appear here once a job is booked.</p>
        </section>
      ) : (
        <section aria-labelledby="upcoming">
          <h2 id="upcoming">Appointments ({appointments.length})</h2>
          <ul className="plain" data-testid="appointment-list">
            {appointments.map((appointment) => (
              <li key={appointment.id}>
                <AppointmentCard appointment={appointment} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <p>
        <Link href={ROUTES.availability} data-testid="to-availability">
          Set your availability
        </Link>
      </p>
    </>
  );
}
