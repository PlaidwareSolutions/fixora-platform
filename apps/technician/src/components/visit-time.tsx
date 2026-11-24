'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { type ActionIntentStore, deviceActionIntentStore } from '../lib/action-intents';
import { useServices } from '../lib/app-context';
import { type JobView, findMyJob } from '../lib/jobs';
import { ROUTES } from '../lib/routes';
import { toUtcInput } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import {
  type ScheduleSettled,
  type VisitRange,
  candidateRanges,
  loadOwnAvailability,
  proposeVisit,
  resolvesSchedule,
  sendSchedule,
  settleSchedule,
} from '../lib/visit-time';
import { JobCard, JobWindowText } from './my-jobs';
import { StateView } from './state-view';

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Visit =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The job is not among the caller's jobs (not theirs, ended or unknown: one answer). */
  | { readonly phase: 'absent' }
  /** The server says no visit time may be set now (`can_schedule` false). */
  | { readonly phase: 'not_schedulable'; readonly job: JobView }
  /** No technician record of the person answers for its availability. */
  | { readonly phase: 'no_profile'; readonly job: JobView }
  | {
      readonly phase: 'form';
      readonly job: JobView;
      readonly ranges: readonly VisitRange[];
      /** More than one technician record: the ranges are the union of their availability (D-7). */
      readonly records: number;
      /** Another visit time for this job is still unresolved on this device. */
      readonly blocked?: boolean;
    }
  | { readonly phase: 'sending'; readonly job: JobView; readonly sent: SentWindow }
  | {
      readonly phase: 'unconfirmed';
      readonly job: JobView;
      readonly sent: SentWindow;
      /** Shown from a stored intent on first load: it does not take focus. */
      readonly initial?: boolean;
    }
  | {
      readonly phase: 'settled';
      readonly job: JobView;
      readonly settled: ScheduleSettled;
      /** `changed`: the job as the server lists it now, or absent when it no longer does. */
      readonly reread?: JobView | null | undefined;
    };

export interface SentWindow {
  readonly startsAt: string;
  readonly endsAt: string;
}

export interface VisitHandlers {
  readonly submit: (payload: { starts_at: string; ends_at: string }) => void;
  readonly check: () => void;
  readonly reload: () => void;
}

const BACK = (
  <p>
    <Link href={ROUTES.jobs} data-testid="back-to-jobs">
      Back to My jobs
    </Link>
  </p>
);

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const TITLES: Readonly<Record<ScheduleSettled['kind'], string>> = Object.freeze({
  scheduled: 'Visit time set. Fixora confirmed it.',
  window_length: 'Fixora did not accept the length of that window',
  window_past: 'That start had already passed',
  window_outside_homeowner: "That window is not inside the homeowner's times",
  window_outside_availability: 'That window is not inside your availability',
  window_invalid: 'Fixora did not accept that window',
  overlap: 'That window overlaps another appointment',
  not_eligible: 'Fixora does not allow you to take this visit now',
  eligibility_unconfirmed: 'Fixora could not confirm you can take this visit',
  policy_absent: 'Scheduling is not available for this job right now',
  changed: 'Fixora did not accept a visit time for this job as it stands',
  forbidden: 'This job is not available to you',
  invalid: 'Fixora did not accept that request',
  unconfirmed: 'We could not confirm your visit time',
  failed: 'Fixora could not answer. See the message on the page.',
});

/** What the persistent live region says for a state; empty while nothing has changed yet. */
export function announcementOf(visit: Visit): string {
  switch (visit.phase) {
    case 'sending':
      return 'Sending your visit time. It is not confirmed yet.';
    case 'unconfirmed':
      return 'We could not confirm your visit time. It is not final.';
    case 'settled':
      return TITLES[visit.settled.kind];
    default:
      return '';
  }
}

/** Whether a state replaced the controls and so should take focus. */
export function takesFocus(visit: Visit): boolean {
  if (visit.phase === 'unconfirmed') return visit.initial !== true;
  return visit.phase === 'sending' || visit.phase === 'settled';
}

function Result({
  kind,
  title,
  children,
  focusRef,
}: {
  readonly kind: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  return (
    <section
      className="state"
      data-state={`visit_${kind}`}
      aria-labelledby="visit-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="visit-result-heading">{title}</h2>
      {children}
    </section>
  );
}

/** "Choose again": the job and the server's lists are read again, so the form starts from the truth. */
function ChooseAgain({ reload }: { readonly reload: () => void }) {
  return (
    <p>
      <button type="button" onClick={reload} data-testid="visit-choose-again">
        Choose the times again
      </button>
    </p>
  );
}

const TO_AVAILABILITY = (
  <Link href={ROUTES.availability} data-testid="visit-to-availability">
    Update your availability
  </Link>
);

function SettledView({
  visit,
  handlers,
  focusRef,
}: {
  readonly visit: Extract<Visit, { phase: 'settled' }>;
  readonly handlers: VisitHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const { settled } = visit;
  const title = TITLES[settled.kind];
  const nothing = 'Nothing was changed.';
  switch (settled.kind) {
    case 'scheduled': {
      const { appointment } = settled;
      return (
        <>
          <Result kind="scheduled" title={title} focusRef={focusRef}>
            {appointment.startsAt === null || appointment.endsAt === null ? (
              <p>Fixora has recorded the visit.</p>
            ) : (
              <p data-testid="visit-confirmed-window">
                The arrival window is{' '}
                <JobWindowText
                  window={{ startsAt: appointment.startsAt, endsAt: appointment.endsAt }}
                />
                .
              </p>
            )}
            <p>
              <Link
                href={`${ROUTES.schedule}/${encodeURIComponent(appointment.id)}`}
                data-testid="visit-open-appointment"
              >
                Open the appointment
              </Link>
            </p>
          </Result>
          {BACK}
        </>
      );
    }
    case 'window_length':
    case 'window_past':
    case 'window_outside_homeowner':
    case 'window_outside_availability':
    case 'window_invalid': {
      const body: Readonly<Record<typeof settled.kind, string>> = {
        window_length:
          'An arrival window must be exactly the length Fixora sets for this job, and that one was not.',
        window_past: 'The start you chose had already passed when Fixora checked it.',
        window_outside_homeowner:
          "The window must lie inside one of the homeowner's windows, and that one did not.",
        window_outside_availability:
          'The window must lie inside your availability as Fixora holds it, and that one did not.',
        window_invalid: 'Fixora did not accept that window. It does not say why here.',
      };
      return (
        <>
          <Result kind={settled.kind} title={title} focusRef={focusRef}>
            <p>
              {body[settled.kind]} {nothing}
            </p>
            <ChooseAgain reload={handlers.reload} />
            {settled.kind === 'window_outside_availability' ? <p>{TO_AVAILABILITY}</p> : null}
          </Result>
          {BACK}
        </>
      );
    }
    case 'overlap':
      return (
        <>
          <Result kind="overlap" title={title} focusRef={focusRef}>
            <p>That window overlaps another appointment of yours. {nothing}</p>
            <ChooseAgain reload={handlers.reload} />
            <p>
              <Link href={ROUTES.schedule} data-testid="visit-to-schedule">
                See your schedule
              </Link>
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'not_eligible':
      return (
        <>
          <Result kind="not_eligible" title={title} focusRef={focusRef}>
            <p>
              {nothing} Contact your company or Fixora about this job. Your profile page shows your
              status.
            </p>
            <p>
              <Link href={ROUTES.home} data-testid="visit-to-profile">
                Open my profile
              </Link>
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'eligibility_unconfirmed':
      return (
        <>
          <Result kind="eligibility_unconfirmed" title={title} focusRef={focusRef}>
            <p>
              Fixora could not confirm right now that you can take this visit. {nothing} Try again
              later, or contact Fixora.
            </p>
            <ChooseAgain reload={handlers.reload} />
          </Result>
          {BACK}
        </>
      );
    case 'policy_absent':
      return (
        <>
          <Result kind="policy_absent" title={title} focusRef={focusRef}>
            <p>
              Fixora has no scheduling rules that apply to this job at the moment, so no visit time
              can be set. {nothing} Contact Fixora.
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'changed':
      return (
        <>
          <Result kind="changed" title={title} focusRef={focusRef}>
            <p>
              Nothing you sent was applied.{' '}
              {visit.reread === undefined || visit.reread === null
                ? 'The job is no longer in your jobs.'
                : 'This is the job as Fixora lists it now.'}
            </p>
          </Result>
          {visit.reread === undefined || visit.reread === null ? null : (
            <JobCard job={visit.reread} />
          )}
          {BACK}
        </>
      );
    case 'forbidden':
      return (
        <>
          <Result kind="forbidden" title={title} focusRef={focusRef}>
            <p>The server did not allow this. {nothing}</p>
          </Result>
          {BACK}
        </>
      );
    case 'invalid':
      return (
        <>
          <Result kind="invalid" title={title} focusRef={focusRef}>
            <p>{nothing}</p>
            <ChooseAgain reload={handlers.reload} />
          </Result>
          {BACK}
        </>
      );
    case 'failed':
      return (
        <>
          <StateView
            state={settled.state as ClientState}
            reference={settled.reference}
            onRetry={handlers.reload}
            alwaysRetry
          />
          {BACK}
        </>
      );
    default:
      return null;
  }
}

const PROBLEM_TEXT: Readonly<Record<string, string>> = Object.freeze({
  range: 'Choose one of the times above.',
  start: 'Enter a real start date and time (UTC).',
  end: 'Enter a real end date and time (UTC).',
  order: 'The end must be after the start.',
  outside: 'The start and the end must both be inside the time you chose.',
});

function VisitForm({
  ranges,
  records,
  blocked,
  onSubmit,
}: {
  readonly ranges: readonly VisitRange[];
  readonly records: number;
  readonly blocked: boolean;
  readonly onSubmit: (payload: { starts_at: string; ends_at: string }) => void;
}) {
  const [chosen, setChosen] = useState<number | undefined>(undefined);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  if (ranges.length === 0) {
    return (
      <section className="state" data-state="visit_no_ranges" aria-labelledby="no-ranges">
        <h2 id="no-ranges">No time to offer</h2>
        <p>
          None of the homeowner's windows meets your availability as Fixora holds it, so this app
          has no time to offer. Update your availability, then come back to this job.
        </p>
        <p>{TO_AVAILABILITY}</p>
      </section>
    );
  }
  const range = chosen === undefined ? undefined : ranges[chosen];
  const described = problem === undefined ? undefined : 'visit-problem';
  return (
    <section aria-labelledby="visit-form-heading" data-testid="visit-form">
      <h2 id="visit-form-heading">Set the arrival window</h2>
      <p>
        Choose when the homeowner is available and you are too, then enter the arrival window's
        start and end in UTC. The window must be the length Fixora sets for this job; Fixora checks
        the window, your other appointments and your eligibility, and nothing is set until it
        confirms.
      </p>
      {records > 1 ? (
        <p className="notice" data-testid="visit-records-note">
          You work for more than one company. These times combine your availability for each of
          them; Fixora checks the availability of the company this job came through.
        </p>
      ) : null}
      {blocked ? (
        <p className="notice" data-testid="visit-blocked">
          Another visit time for this job has not been confirmed yet on this device. Reload the page
          to check it.
        </p>
      ) : null}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const proposal = proposeVisit(range, start, end);
          if (!proposal.ok) setProblem(PROBLEM_TEXT[proposal.problem]);
          else {
            setProblem(undefined);
            onSubmit(proposal.payload);
          }
        }}
      >
        <fieldset>
          <legend>When you and the homeowner are both available (UTC)</legend>
          {ranges.map((r, index) => (
            <p key={`${r.startsAt}|${r.endsAt}`}>
              <label>
                <input
                  type="radio"
                  name="visit-range"
                  value={String(index)}
                  checked={chosen === index}
                  data-testid="visit-range"
                  onChange={() => {
                    setChosen(index);
                    setStart(toUtcInput(r.startsAt));
                  }}
                />{' '}
                <JobWindowText window={r} />
              </label>
            </p>
          ))}
        </fieldset>
        <p>
          <label htmlFor="visit-start">Arrival window start (UTC)</label>
          <input
            id="visit-start"
            type="datetime-local"
            value={start}
            min={range === undefined ? undefined : toUtcInput(range.startsAt)}
            max={range === undefined ? undefined : toUtcInput(range.endsAt)}
            data-testid="visit-start"
            onChange={(e) => {
              setStart(e.target.value);
            }}
            aria-describedby={described}
          />
        </p>
        <p>
          <label htmlFor="visit-end">Arrival window end (UTC)</label>
          <input
            id="visit-end"
            type="datetime-local"
            value={end}
            min={range === undefined ? undefined : toUtcInput(range.startsAt)}
            max={range === undefined ? undefined : toUtcInput(range.endsAt)}
            data-testid="visit-end"
            onChange={(e) => {
              setEnd(e.target.value);
            }}
            aria-describedby={described}
          />
        </p>
        {problem === undefined ? null : (
          <p className="notice" id="visit-problem" role="alert" data-testid="visit-problem">
            {problem}
          </p>
        )}
        <p>
          <button type="submit" data-testid="send-visit-time">
            Send this visit time
          </button>
        </p>
      </form>
    </section>
  );
}

/** The presentational body (static-markup testable). */
export function VisitBody(props: {
  readonly visit: Visit;
  readonly handlers: VisitHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  // a live region mounted from the first render whose text changes; it reuses no app-wide selector
  return (
    <>
      <div aria-live="polite" aria-atomic="true" data-testid="visit-live" style={VISUALLY_HIDDEN}>
        {announcementOf(props.visit)}
      </div>
      <VisitContent {...props} />
    </>
  );
}

function SentText({ sent }: { readonly sent: SentWindow }) {
  return (
    <p data-testid="visit-sent-window">
      You sent <JobWindowText window={sent} />.
    </p>
  );
}

function VisitContent({
  visit,
  handlers,
  focusRef,
}: {
  readonly visit: Visit;
  readonly handlers: VisitHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  switch (visit.phase) {
    case 'loading':
      return <StateView state="loading" />;
    case 'error':
      return (
        <>
          <StateView
            state={visit.state}
            reference={visit.reference}
            onRetry={handlers.reload}
            alwaysRetry
          />
          {BACK}
        </>
      );
    case 'absent':
      return (
        <>
          <section className="state" data-state="visit_absent" aria-labelledby="visit-absent">
            <h2 id="visit-absent">This job is not in your jobs</h2>
            <p>Fixora does not list this job for you, so no visit time can be set here.</p>
          </section>
          {BACK}
        </>
      );
    case 'not_schedulable':
      return (
        <>
          <section
            className="state"
            data-state="visit_not_schedulable"
            aria-labelledby="visit-not-schedulable"
          >
            <h2 id="visit-not-schedulable">No visit time can be set here right now</h2>
            <p>Fixora does not offer a visit time for this job at the moment.</p>
          </section>
          <JobCard job={visit.job} onVisitPage />
          {BACK}
        </>
      );
    case 'no_profile':
      return (
        <>
          <section
            className="state"
            data-state="visit_no_profile"
            aria-labelledby="visit-no-profile"
          >
            <h2 id="visit-no-profile">Your availability could not be read</h2>
            <p>
              Fixora does not answer for a technician profile of yours, so this app cannot offer a
              time. Check your profile status or contact your company or Fixora.
            </p>
          </section>
          {BACK}
        </>
      );
    case 'form':
      return (
        <>
          {BACK}
          <JobCard job={visit.job} onVisitPage />
          <VisitForm
            ranges={visit.ranges}
            records={visit.records}
            blocked={visit.blocked === true}
            onSubmit={handlers.submit}
          />
        </>
      );
    case 'sending':
      return (
        <>
          <section className="state" data-state="visit_sending" tabIndex={-1} ref={focusRef}>
            <h2>Sending your visit time</h2>
            <SentText sent={visit.sent} />
            <p>It is not confirmed yet. Wait for Fixora to answer.</p>
          </section>
        </>
      );
    case 'unconfirmed':
      return (
        <>
          <section className="state" data-state="visit_unconfirmed" tabIndex={-1} ref={focusRef}>
            <h2>We could not confirm your visit time</h2>
            <SentText sent={visit.sent} />
            <p>
              It is not final. Fixora may or may not have received it. Check with Fixora to find
              out; this cannot set it twice.
            </p>
            <p>
              <button type="button" onClick={handlers.check} data-testid="visit-check">
                Check with Fixora
              </button>
            </p>
          </section>
          {BACK}
        </>
      );
    case 'settled':
      return <SettledView visit={visit} handlers={handlers} focusRef={focusRef} />;
    default:
      return null;
  }
}

const sentOf = (payload: Readonly<Record<string, unknown>>): SentWindow => ({
  startsAt: String(payload.starts_at),
  endsAt: String(payload.ends_at),
});

/** Set the visit time: read the job and the availability, send once, show the server's answer. */
export function VisitTimeScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  const [visit, setVisit] = useState<Visit>({ phase: 'loading' });
  const [store] = useState<ActionIntentStore>(() => deviceActionIntentStore());
  const [attempt, setAttempt] = useState(0);
  const live = useRef(true);
  const sendingRef = useRef(false);
  const jobRef = useRef<JobView | undefined>(undefined);
  const formRef = useRef<Extract<Visit, { phase: 'form' }> | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const route = '/jobs/[requestId]/visit-time';

  const show = useCallback((next: Visit) => {
    if (live.current) setVisit(next);
  }, []);

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (job: JobView) => {
      const intent = store.get(requestId);
      if (intent?.action !== 'schedule' || sendingRef.current) return;
      sendingRef.current = true;
      show({ phase: 'sending', job, sent: sentOf(intent.payload) });
      try {
        const settled = settleSchedule(await sendSchedule(api, session, requestId, intent));
        if (resolvesSchedule(settled)) store.resolve(requestId);
        if (settled.kind === 'unconfirmed') {
          show({ phase: 'unconfirmed', job, sent: sentOf(intent.payload) });
          return;
        }
        if (settled.kind === 'scheduled') {
          reporter.report({ kind: 'funnel', name: 'visit_time_confirmed', route });
        }
        if (settled.kind === 'changed') {
          // the server's list decides what is shown now, never a guess
          const again = await findMyJob(api, requestId, createCorrelation().correlationId);
          const reread = again.ok
            ? again.data.kind === 'found'
              ? again.data.job
              : null
            : undefined;
          show({ phase: 'settled', job, settled, reread });
          return;
        }
        show({ phase: 'settled', job, settled });
      } finally {
        sendingRef.current = false;
      }
    },
    [api, session, reporter, requestId, show, store],
  );

  // load: the job from the caller's own list, a stored intent first (never resent by itself), then availability
  useEffect(() => {
    live.current = true;
    // read through a function: `live` changes while a read is awaited, which narrowing cannot see
    const isLive = (): boolean => live.current;
    const { correlationId } = createCorrelation();
    void (async () => {
      const found = await session.withRenewal(
        () => findMyJob(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!live.current) return;
      if (!found.ok) {
        const state = classifyFailure(found.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference: found.failure.correlationId });
        return;
      }
      if (found.data.kind === 'absent') {
        show({ phase: 'absent' });
        return;
      }
      const job = found.data.job;
      jobRef.current = job;
      const stored = store.get(requestId);
      if (stored?.action === 'schedule') {
        show({ phase: 'unconfirmed', job, sent: sentOf(stored.payload), initial: true });
        return;
      }
      if (!job.canSchedule) {
        show({ phase: 'not_schedulable', job });
        return;
      }
      const own = await session.withRenewal(
        () => loadOwnAvailability(api, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      if (!own.ok) {
        const state = classifyFailure(own.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference: own.failure.correlationId });
        return;
      }
      if (own.data.kind === 'none') {
        show({ phase: 'no_profile', job });
        return;
      }
      const form: Extract<Visit, { phase: 'form' }> = {
        phase: 'form',
        job,
        ranges: candidateRanges(job.windows, own.data.windows, Date.now()),
        records: own.data.records,
      };
      formRef.current = form;
      reporter.report({ kind: 'funnel', name: 'visit_time_opened', route });
      show(form);
    })();
    return () => {
      live.current = false;
    };
  }, [api, session, reporter, requestId, attempt, show, store]);

  // the controls that had focus are gone once a state replaces them: focus moves to the new state
  const focusKey = takesFocus(visit)
    ? `${visit.phase}:${visit.phase === 'settled' ? visit.settled.kind : ''}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const handlers: VisitHandlers = {
    submit: (payload) => {
      const job = jobRef.current;
      if (job === undefined || sendingRef.current) return;
      const begun = store.begin(requestId, 'schedule', payload);
      if (begun.kind === 'blocked') {
        const form = formRef.current;
        if (form !== undefined) show({ ...form, blocked: true });
        return;
      }
      void run(job);
    },
    // "Check with Fixora": the same stored key and body, so the server returns the prior result
    check: () => {
      const job = jobRef.current;
      if (job !== undefined && store.get(requestId)?.action === 'schedule') void run(job);
      else setAttempt((n) => n + 1);
    },
    reload: () => {
      show({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return <VisitBody visit={visit} handlers={handlers} focusRef={focusRef} />;
}
