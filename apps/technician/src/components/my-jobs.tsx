'use client';

import {
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type JobView, type JobWindow, type JobsAnswer, loadMyJobs } from '../lib/jobs';
import { POLL_INTERVAL_MS } from '../lib/offers';
import { type Poller, createPoller } from '../lib/poller';
import { ROUTES, briefPath, findingsPath, visitTimePath } from '../lib/routes';
import { type Zone, whenIn, zoneOf } from '../lib/zoned-time';
import { isExpiredAnswer } from '../lib/use-load';
import { StateView } from './state-view';

/** When this device read the jobs: its own clock, as on the other pages. */
const CLOCK = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/**
 * A window in the zone the server stated for the job, each end carrying its zone abbreviation (so a
 * window across a DST change reads truthfully); UTC with the label when no zone was stated.
 */
export function ZonedWindowText({
  window,
  zone,
}: {
  readonly window: JobWindow;
  readonly zone: Zone;
}) {
  return (
    <>
      <time dateTime={window.startsAt}>{whenIn(window.startsAt, zone)}</time> to{' '}
      <time dateTime={window.endsAt}>{whenIn(window.endsAt, zone)}</time>
    </>
  );
}

/**
 * One job: trade, area and the homeowner's windows, and exactly one way forward, each from the
 * server's own fields (D-4): the appointment it names, else the visit-time form when it says one may
 * be set, else a plain statement. Never an address, name or contact; the request id is only in links.
 */
export function JobCard({
  job,
  onVisitPage = false,
}: {
  readonly job: JobView;
  /** On the visit-time page itself: no link back to the same page. */
  readonly onVisitPage?: boolean;
}) {
  const brief = briefPath(job.requestId);
  const visit = visitTimePath(job.requestId);
  const findings = findingsPath(job.requestId);
  const heading = `job-${job.assignmentId}`;
  const zone = zoneOf(job.timeZone);
  // alone on its page it follows the page title; in the list it follows the list's heading
  const Heading = onVisitPage ? 'h2' : 'h3';
  return (
    <article className="profile offer" aria-labelledby={heading} data-testid="job">
      <Heading id={heading}>
        <span data-testid="job-trade">{job.tradeCode}</span>
        {' in '}
        <span data-testid="job-area">{job.postalCode ?? 'an area not stated'}</span>
      </Heading>
      <dl>
        <dt>
          Homeowner is available (<span data-testid="job-zone">{zone.label}</span>)
        </dt>
        <dd>
          {job.windows.length === 0 ? (
            <span data-testid="job-no-windows">No windows stated</span>
          ) : (
            <ul className="plain">
              {job.windows.map((w) => (
                <li key={`${w.startsAt}|${w.endsAt}`} data-testid="job-window">
                  <ZonedWindowText window={w} zone={zone} />
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Visit time</dt>
        <dd data-testid="job-visit">
          {job.appointmentId !== null
            ? 'Set. Open the appointment to see it.'
            : job.canSchedule
              ? 'Not set yet.'
              : 'No visit time can be set from here right now.'}
        </dd>
      </dl>
      <p>
        {job.appointmentId !== null ? (
          <Link
            href={`${ROUTES.schedule}/${encodeURIComponent(job.appointmentId)}`}
            data-testid="job-appointment"
          >
            Open the appointment
          </Link>
        ) : job.canSchedule && visit !== undefined && !onVisitPage ? (
          <Link href={visit} data-testid="job-schedule">
            Set the visit time
          </Link>
        ) : null}
        {brief === undefined ? null : (
          <>
            {' '}
            <Link href={brief} data-testid="job-brief">
              Open the diagnostic brief
            </Link>
          </>
        )}
        {findings === undefined ? null : (
          <>
            {' '}
            <Link href={findings} data-testid="job-findings">
              Findings
            </Link>
          </>
        )}
      </p>
    </article>
  );
}

type Phase =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | { readonly phase: 'ready'; readonly answer: JobsAnswer };

interface Polled {
  readonly answer: ApiResult<JobsAnswer>;
  readonly correlationId: string;
}

/** The ready body (static-markup testable). */
export function JobsBody({
  answer,
  refreshButton,
  freshness,
}: {
  readonly answer: JobsAnswer;
  readonly refreshButton: ReactNode;
  readonly freshness: ReactNode;
}) {
  if (answer.kind === 'refused') {
    return (
      <>
        <section className="state" data-state="jobs_blocked" aria-labelledby="jobs-blocked">
          <h2 id="jobs-blocked">Your jobs are not available to you right now</h2>
          <p>
            The server is not showing jobs for your account. Check your profile status or contact
            your company or Fixora.
          </p>
        </section>
        <p>{refreshButton}</p>
        {freshness}
      </>
    );
  }
  const { jobs } = answer;
  return (
    <>
      <p className="notice" data-testid="jobs-note">
        Each job's times are shown in the time zone of its area, as Fixora states it (UTC when it
        states none). This page checks again every {String(POLL_INTERVAL_MS / 1000)} seconds while
        it is open.
      </p>
      <p>{refreshButton}</p>
      {freshness}
      {jobs.length === 0 ? (
        <section className="state" data-state="jobs_empty" aria-labelledby="jobs-empty">
          <h2 id="jobs-empty">No jobs</h2>
          <p>
            No job is assigned to you. A job appears here once you accept an offer or Fixora assigns
            you one.
          </p>
        </section>
      ) : (
        <section aria-labelledby="jobs-heading">
          <h2 id="jobs-heading">Your jobs ({jobs.length})</h2>
          <ul className="plain" data-testid="my-jobs-list">
            {jobs.map((job) => (
              <li key={job.assignmentId}>
                <JobCard job={job} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {answer.more ? (
        <p className="notice" data-testid="jobs-more">
          You have more jobs than this page shows. The oldest are shown first.
        </p>
      ) : null}
    </>
  );
}

/** My jobs: polls the server's list and shows what it says (the TECH-002 pattern). */
export function MyJobsScreen() {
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
        () => loadMyJobs(api, correlationId),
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
          route: '/jobs',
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
    if (viewed) reporter.report({ kind: 'funnel', name: 'jobs_viewed', route: '/jobs' });
  }, [viewed, reporter]);

  if (view.phase === 'loading') return <StateView state="loading" />;
  if (view.phase === 'error') {
    return (
      <StateView state={view.state} reference={view.reference} onRetry={refresh} alwaysRetry />
    );
  }
  return (
    <JobsBody
      answer={view.answer}
      refreshButton={
        <button type="button" onClick={refresh} disabled={refreshing} data-testid="jobs-refresh">
          {refreshing ? 'Refreshing' : 'Refresh'}
        </button>
      }
      freshness={
        <>
          <p data-testid="jobs-last-updated">Last updated {CLOCK.format(updatedAt)}</p>
          {failedAt === null ? null : (
            <p className="notice" data-testid="jobs-refresh-failed">
              Could not refresh at {CLOCK.format(failedAt)}. Showing the last answer.
            </p>
          )}
        </>
      }
    />
  );
}
