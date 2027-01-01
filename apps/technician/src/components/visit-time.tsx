'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import {
  type ActionIntent,
  type ActionIntentStore,
  deviceActionIntentStore,
} from '../lib/action-intents';
import { useMountBinding, useServices } from '../lib/app-context';
import { loadAppointments } from '../lib/appointments';
import { loadOwner, ownerAllows } from '../lib/owner';
import { type JobView, findMyJob } from '../lib/jobs';
import { ROUTES } from '../lib/routes';
import { accountRefusalOf } from '../lib/refusal';
import { isExpiredAnswer } from '../lib/use-load';
import {
  type Offer,
  type ScheduleSettled,
  busyWindows,
  isWindowRefusal,
  loadOwnAvailability,
  offerStarts,
  refusalIsForTheJob,
  resolvesSchedule,
  sentMinutesOf,
  sendSchedule,
  settleSchedule,
  startsByDay,
  windowFor,
} from '../lib/visit-time';
import { useAhead } from '../lib/use-ahead';
import { type Zone, UTC_ZONE, clockIn, dayIn, zoneOf } from '../lib/zoned-time';
import { JobCard, ZonedWindowText } from './my-jobs';
import { keptSend } from '../lib/kept-sends';
import { stillStored } from '../lib/shown-send';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { StateView } from './state-view';
import { TimeChoices } from './time-choices';
import { useSendNotice } from './send-notice';

export interface SentWindow {
  readonly startsAt: string;
  readonly endsAt: string;
}

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Visit =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The job is not among the caller's jobs (not theirs, ended or unknown: one answer). */
  | { readonly phase: 'absent' }
  /** The job was not found among the pages read, and more remain (review 5a): nothing is concluded. */
  | { readonly phase: 'not_reached' }
  /** The server says no visit time may be set now (`can_schedule` false). */
  | { readonly phase: 'not_schedulable'; readonly job: JobView }
  /** The server states no arrival length for the job: no time can be offered. */
  | { readonly phase: 'no_arrival'; readonly job: JobView }
  /** No technician record of the person answers for its availability. */
  | { readonly phase: 'no_profile'; readonly job: JobView }
  | {
      readonly phase: 'form';
      readonly job: JobView;
      readonly zone: Zone;
      readonly arrival: number;
      readonly offer: Offer;
      /** More than one technician record: the starts use the union of their availability (D-7). */
      readonly records: number;
      /** Records whose availability the server refused (review 5c: said, never silent). */
      readonly skipped: number;
      /** Another visit time for this job is still unresolved on this device. */
      readonly blocked?: boolean;
      /** The refusal that returned the person to the choice (review 4). */
      readonly notice?: ScheduleSettled;
    }
  | { readonly phase: 'sending'; readonly zone: Zone; readonly sent: SentWindow }
  | {
      readonly phase: 'unconfirmed';
      /** The key of the send this screen shows: Check means that one, never another stored since. */
      readonly sendKey: string;
      /** Absent when the job is no longer listed (review 5b). */
      readonly job: JobView | undefined;
      readonly zone: Zone;
      readonly sent: SentWindow;
      /** Shown from a stored intent on first load: it does not take focus. */
      readonly initial?: boolean;
      /** The server answered that it did not take it (review 5d): a definite "not set". */
      readonly notTaken?: boolean;
    }
  | {
      readonly phase: 'settled';
      readonly zone: Zone;
      readonly settled: ScheduleSettled;
      /** `changed`: the job as the server lists it now, or absent when it no longer does. */
      readonly reread?: JobView | null | undefined;
      /** Review M1: a window refusal no other start can cure (the rules refuse this job as it stands). */
      readonly forJob?: boolean;
    };

export interface VisitHandlers {
  readonly submit: (payload: { starts_at: string; ends_at: string }) => void;
  readonly check: () => void;
  readonly forget: () => void;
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
  window_rules_sooner:
    "The homeowner's times are sooner than Fixora now allows for booking this visit",
  window_rules_later:
    "The homeowner's times are later than Fixora now allows for booking this visit",
  window_invalid: 'Fixora did not accept that window',
  overlap: 'That window overlaps another appointment',
  not_eligible: 'Fixora does not allow you to take this visit now',
  eligibility_unconfirmed: 'Fixora could not confirm you can take this visit',
  policy_absent: 'Scheduling is not available for this job right now',
  changed: 'Fixora did not accept a visit time for this job as it stands',
  forbidden: 'This job is not available to you',
  invalid: 'Fixora did not accept that request',
  not_delivered: 'Fixora could not take your visit time right now',
  unconfirmed: 'We could not confirm your visit time',
  failed: 'Fixora could not answer. See the message on the page.',
});

const NOTHING = 'Nothing was changed.';

/**
 * Why a window was refused, in words the code proves. The two booking-rule reasons are the policy's
 * answer about the homeowner's stored times (the command measures them from the request's time), so
 * the words speak of booking this visit at the homeowner's times.
 */
const WINDOW_BODY: Readonly<Record<string, string>> = Object.freeze({
  window_length:
    'An arrival window must be exactly the length Fixora sets for this job, and that one was not.',
  window_past: 'The start you chose had already passed when Fixora checked it.',
  window_outside_homeowner:
    "The window must lie inside one of the homeowner's windows, and that one did not.",
  window_outside_availability:
    'The window must lie inside your availability as Fixora holds it, and that one did not.',
  window_rules_sooner:
    "Fixora's current booking rules do not allow this visit at the homeowner's times: they are sooner than the rules allow.",
  window_rules_later:
    "Fixora's current booking rules do not allow this visit at the homeowner's times: they are later than the rules allow.",
  window_invalid: 'Fixora did not accept that window. It does not say why here.',
  overlap: 'That window overlaps another appointment of yours.',
});

/** The words for a refused window: the known cause, else that none is stated. */
export const windowRefusalText = (cause = 'window_invalid'): string => WINDOW_BODY[cause] ?? '';

const TWO_COMPANIES =
  'You work for more than one company. These times combine your availability for each of them; Fixora checks the availability of the company this job came through.';

/** What the persistent live region says for a state; empty while nothing has changed yet. */
export function announcementOf(visit: Visit): string {
  switch (visit.phase) {
    case 'sending':
      return 'Sending your visit time. It is not confirmed yet.';
    case 'unconfirmed':
      return visit.notTaken === true
        ? 'Fixora could not take your visit time right now. It was not set.'
        : 'We could not confirm your visit time. It is not final.';
    case 'settled':
      return TITLES[visit.settled.kind];
    case 'form':
      return visit.notice === undefined ? '' : TITLES[visit.notice.kind];
    default:
      return '';
  }
}

/** Whether a state replaced the controls and so should take focus. */
export function takesFocus(visit: Visit): boolean {
  if (visit.phase === 'unconfirmed') return visit.initial !== true;
  if (visit.phase === 'form') return visit.notice !== undefined;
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
  const { settled, zone } = visit;
  const title = TITLES[settled.kind];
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
                Arrive between{' '}
                <ZonedWindowText
                  window={{ startsAt: appointment.startsAt, endsAt: appointment.endsAt }}
                  zone={zone}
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
    case 'not_eligible':
      return (
        <>
          <Result kind="not_eligible" title={title} focusRef={focusRef}>
            <p>
              {NOTHING} Contact your company or Fixora about this job. Your profile page shows your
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
              Fixora could not confirm right now that you can take this visit. {NOTHING} Try again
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
              can be set. {NOTHING} Contact Fixora.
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
            <ChooseAgain reload={handlers.reload} />
          </Result>
          {visit.reread === undefined || visit.reread === null ? null : (
            <JobCard job={visit.reread} onVisitPage />
          )}
          {BACK}
        </>
      );
    case 'forbidden':
      return (
        <>
          <Result kind="forbidden" title={title} focusRef={focusRef}>
            <p>The server did not allow this. {NOTHING}</p>
          </Result>
          {BACK}
        </>
      );
    case 'invalid':
      return (
        <>
          <Result kind="invalid" title={title} focusRef={focusRef}>
            <p>{NOTHING}</p>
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
      if (visit.forJob === true) {
        // review M1: no other start would be accepted, so the person is not sent back to choose
        const rulesLength = settled.kind === 'window_length';
        return (
          <>
            <Result
              kind={rulesLength ? 'job_not_bookable' : settled.kind}
              title={rulesLength ? 'Fixora cannot set a visit time for this job right now' : title}
              focusRef={focusRef}
            >
              <p>
                {rulesLength
                  ? "Fixora's current booking rules do not allow a visit time for this job at the homeowner's times."
                  : (WINDOW_BODY[settled.kind] ?? '')}{' '}
                {NOTHING} Choosing another time would not change this. Contact Fixora about this
                job.
              </p>
            </Result>
            {BACK}
          </>
        );
      }
      // the other window refusals return the person to the choice (the form's notice)
      return (
        <>
          <Result kind={settled.kind} title={title} focusRef={focusRef}>
            <p>
              {WINDOW_BODY[settled.kind] ?? ''} {NOTHING}
            </p>
            <ChooseAgain reload={handlers.reload} />
          </Result>
          {BACK}
        </>
      );
  }
}

/** The refusal that returned the person to the choice, said in the code's own words. */
function Notice({
  notice,
  records,
  focusRef,
}: {
  readonly notice: ScheduleSettled;
  readonly records: number;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const availability = notice.kind === 'window_outside_availability';
  return (
    <section
      className="notice"
      data-testid="visit-notice"
      data-notice={notice.kind}
      aria-labelledby="visit-notice-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="visit-notice-heading">{TITLES[notice.kind]}</h2>
      <p>
        {WINDOW_BODY[notice.kind] ?? ''} {NOTHING} The times below are read again from Fixora.
      </p>
      {availability && records > 1 ? (
        <p data-testid="visit-notice-companies">{TWO_COMPANIES}</p>
      ) : null}
      {availability && records <= 1 ? <p>{TO_AVAILABILITY}</p> : null}
    </section>
  );
}

/** Why no start can be offered, naming the empty side in neutral words (no number restated). */
export function NoOffer({
  offer,
}: {
  readonly offer: Exclude<Offer, { kind: 'starts' }> | { readonly kind: 'only_current' };
}) {
  const body =
    offer.kind === 'only_current'
      ? 'The time this visit already has is the only one that fits.'
      : offer.kind === 'no_homeowner_time'
        ? "None of the homeowner's times for this job is still ahead, so there is no time to offer."
        : offer.kind === 'no_overlap'
          ? "Your availability does not overlap the homeowner's times for this job."
          : offer.kind === 'all_busy'
            ? 'Every time that fits overlaps another appointment of yours.'
            : "Your availability and the homeowner's times overlap, but not for long enough to fit an arrival window.";
  return (
    <section className="state" data-state={`visit_${offer.kind}`} aria-labelledby="no-offer">
      <h2 id="no-offer">No time to offer</h2>
      <p>{body}</p>
      {offer.kind === 'no_homeowner_time' ? (
        <p>Contact Fixora about this job.</p>
      ) : offer.kind === 'all_busy' ? (
        <p>
          <Link href={ROUTES.schedule} data-testid="visit-to-schedule">
            See your schedule
          </Link>
        </p>
      ) : offer.kind === 'only_current' ? null : (
        <p>{TO_AVAILABILITY}</p>
      )}
    </section>
  );
}

export const START_PASSED = 'The start you chose has passed. Choose a later one.';

/** Every start offered has gone by while the page was open: nothing is claimed until a new read. */
export function StartsPassed({ onReadAgain }: { readonly onReadAgain: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // the control that had focus went away with the choices: the reason takes it, and only then
  useEffect(() => {
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, []);
  return (
    <section className="state" data-state="starts_passed" aria-labelledby="starts-passed">
      <h2 id="starts-passed" tabIndex={-1} ref={headingRef}>
        The start times shown have passed
      </h2>
      <p>Nothing was sent. Read the times again to see what can still be chosen.</p>
      <p>
        <button type="button" onClick={onReadAgain} data-testid="read-starts-again">
          Read the times again
        </button>
      </p>
    </section>
  );
}

const NO_STARTS: readonly number[] = [];

/**
 * FIX-TECH-019 Part 2 D-4: what the visit-time screen holds unsent: a day or a start chosen in the
 * form (the form is the screen's choice state; it is gone while a time is sent or answered).
 */
export function unsentStage(date: string, start: string): AbandonStage | undefined {
  return date !== '' || start !== '' ? 'entry_unsent' : undefined;
}

function VisitForm({
  visit,
  onSubmit,
  onReadAgain,
  focusRef,
}: {
  readonly visit: Extract<Visit, { phase: 'form' }>;
  readonly onSubmit: (payload: { starts_at: string; ends_at: string }) => void;
  readonly onReadAgain: () => void;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const { offer, zone, arrival } = visit;
  const [date, setDate] = useState('');
  const [start, setStart] = useState('');
  const [problem, setProblem] = useState<'date' | 'time' | undefined>(undefined);
  const { ahead, passed } = useAhead(offer.kind === 'starts' ? offer.starts : NO_STARTS);
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal (the choice lives in this form)
  useHoldsUnsent('/jobs/[requestId]/visit-time', unsentStage(date, start));
  const dateRef = useRef<HTMLSelectElement>(null);
  const timeRef = useRef<HTMLSelectElement>(null);
  const zoneNote = zone.local ? (
    <p className="notice" data-testid="visit-zone">
      Times are in {zone.label}, the time zone of this job's area.
    </p>
  ) : (
    <p className="notice" data-testid="visit-zone">
      Times are in UTC: Fixora did not state this area's time zone.
    </p>
  );
  const notes = (
    <>
      {visit.records > 1 ? (
        <p className="notice" data-testid="visit-records-note">
          {TWO_COMPANIES}
        </p>
      ) : null}
      {visit.skipped > 0 ? (
        <p className="notice" data-testid="visit-skipped-note">
          Fixora did not return the availability of one or more of your technician profiles, so it
          is not used here.
        </p>
      ) : null}
      {visit.blocked === true ? (
        <p className="notice" data-testid="visit-blocked">
          Another visit time for this job has not been confirmed yet on this device. Reload the page
          to check it.
        </p>
      ) : null}
    </>
  );
  const notice =
    visit.notice === undefined ? null : (
      <Notice notice={visit.notice} records={visit.records} focusRef={focusRef} />
    );
  if (offer.kind !== 'starts') {
    return (
      <>
        {notice}
        {zoneNote}
        {notes}
        <NoOffer offer={offer} />
      </>
    );
  }
  if (ahead.length === 0) {
    return (
      <>
        {notice}
        {zoneNote}
        {notes}
        <StartsPassed onReadAgain={onReadAgain} />
      </>
    );
  }
  const groups = startsByDay(ahead, zone);
  const dayStarts = groups.get(date) ?? [];
  const chosen = dayStarts.find((at) => new Date(at).toISOString() === start);
  const window = chosen === undefined ? undefined : windowFor(chosen, arrival);
  // a start that was chosen and is no longer offered has gone by while the page was open
  const lapsed = start !== '' && chosen === undefined;
  const wrong = problem ?? (lapsed ? 'time' : undefined);
  // a new day clears the time chosen for the old one (review 5e)
  const chooseDay = (next: string): void => {
    setDate(next);
    setStart('');
    setProblem(undefined);
  };
  const chooseStart = (next: string): void => {
    setStart(next);
    setProblem(undefined);
  };
  return (
    <>
      {notice}
      <section className="card" aria-labelledby="visit-form-heading" data-testid="visit-form">
        <h2 id="visit-form-heading">Choose when you will arrive</h2>
        <p>
          Choose a day and a start time. The arrival window then runs for the length Fixora sets for
          this job. Fixora checks the window, your other appointments and your eligibility, and
          nothing is set until it confirms.
        </p>
        {zoneNote}
        {notes}
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!groups.has(date)) {
              setProblem('date');
              dateRef.current?.focus();
              return;
            }
            if (chosen === undefined || window === undefined || passed(chosen)) {
              setProblem('time');
              timeRef.current?.focus();
              return;
            }
            setProblem(undefined);
            onSubmit(window);
          }}
        >
          <TimeChoices
            starts={ahead}
            zone={zone}
            day={date}
            start={start}
            onDay={chooseDay}
            onStart={chooseStart}
          />
          <div className="fields">
            <p>
              <label htmlFor="visit-date">Day</label>
              <select
                id="visit-date"
                ref={dateRef}
                value={date}
                data-testid="visit-date"
                aria-invalid={wrong === 'date' ? true : undefined}
                aria-describedby={wrong === 'date' ? 'visit-problem' : undefined}
                onChange={(e) => {
                  chooseDay(e.target.value);
                }}
              >
                <option value="">Choose a day</option>
                {[...groups.entries()].map(([key, starts]) => (
                  <option key={key} value={key}>
                    {dayIn(new Date(starts[0] ?? 0).toISOString(), zone)}
                  </option>
                ))}
              </select>
            </p>
            <p>
              <label htmlFor="visit-start">Start of the arrival window</label>
              <select
                id="visit-start"
                ref={timeRef}
                value={start}
                data-testid="visit-start"
                disabled={dayStarts.length === 0}
                aria-invalid={wrong === 'time' ? true : undefined}
                aria-describedby={wrong === 'time' ? 'visit-problem' : undefined}
                onChange={(e) => {
                  chooseStart(e.target.value);
                }}
              >
                <option value="">
                  {dayStarts.length === 0 ? 'Choose a day first' : 'Choose a time'}
                </option>
                {dayStarts.map((at) => {
                  const iso = new Date(at).toISOString();
                  return (
                    <option key={iso} value={iso}>
                      {clockIn(iso, zone)}
                    </option>
                  );
                })}
              </select>
            </p>
          </div>
          <p data-testid="visit-preview" aria-live="polite">
            {window === undefined ? (
              'Choose a day and a time to see the arrival window.'
            ) : (
              <>
                Arrive between{' '}
                <ZonedWindowText
                  window={{ startsAt: window.starts_at, endsAt: window.ends_at }}
                  zone={zone}
                />
                .
              </>
            )}
          </p>
          {wrong === undefined ? null : (
            <p className="notice" id="visit-problem" role="alert" data-testid="visit-problem">
              {lapsed ? START_PASSED : wrong === 'date' ? 'Choose a day.' : 'Choose a start time.'}
            </p>
          )}
          <div className="stacked">
            <button type="submit" data-testid="send-visit-time">
              Send this visit time
            </button>
          </div>
        </form>
      </section>
    </>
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

function SentText({ sent, zone }: { readonly sent: SentWindow; readonly zone: Zone }) {
  return (
    <p data-testid="visit-sent-window">
      You sent <ZonedWindowText window={sent} zone={zone} />.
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
    case 'not_reached':
      return (
        <>
          <section
            className="state"
            data-state="visit_not_reached"
            aria-labelledby="visit-not-reached"
          >
            <h2 id="visit-not-reached">This job was not found among the jobs read</h2>
            <p>
              You have more jobs than this page reads, and this one was not among them. Open it from
              My jobs, or contact Fixora.
            </p>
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
    case 'no_arrival':
      return (
        <>
          <section
            className="state"
            data-state="visit_no_arrival"
            aria-labelledby="visit-no-arrival"
          >
            <h2 id="visit-no-arrival">Visit times cannot be offered right now</h2>
            <p>
              This app cannot offer times for this job right now. Try again later, or contact
              Fixora.
            </p>
            <ChooseAgain reload={handlers.reload} />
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
          <div className="split facts-first">
            <JobCard job={visit.job} onVisitPage />
            <div>
              <VisitForm
                visit={visit}
                onSubmit={handlers.submit}
                onReadAgain={handlers.reload}
                focusRef={focusRef}
              />
            </div>
          </div>
        </>
      );
    case 'sending':
      return (
        <section className="state" data-state="visit_sending" tabIndex={-1} ref={focusRef}>
          <h2>Sending your visit time</h2>
          <SentText sent={visit.sent} zone={visit.zone} />
          <p>It is not confirmed yet. Wait for Fixora to answer.</p>
        </section>
      );
    case 'unconfirmed':
      return (
        <>
          <section className="state" data-state="visit_unconfirmed" tabIndex={-1} ref={focusRef}>
            <h2>
              {visit.notTaken === true
                ? 'Fixora could not take your visit time right now'
                : 'We could not confirm your visit time'}
            </h2>
            <SentText sent={visit.sent} zone={visit.zone} />
            {visit.notTaken === true ? (
              <p data-testid="visit-not-taken">
                Fixora answered that it could not take it right now, so it was not set. Try again:
                this sends the same request and cannot set it twice.
              </p>
            ) : (
              <p>
                It is not final. Fixora may or may not have received it. Check with Fixora to find
                out; this cannot set it twice.
              </p>
            )}
            {visit.job === undefined ? (
              <p data-testid="visit-orphan-note">
                This job is no longer in your jobs. You can still check what Fixora did with this
                send, or forget it on this device (forgetting does not undo anything Fixora may have
                received).
              </p>
            ) : null}
            <p>
              <button type="button" onClick={handlers.check} data-testid="visit-check">
                {visit.notTaken === true ? 'Try again' : 'Check with Fixora'}
              </button>
              {visit.job === undefined ? (
                <>
                  {' '}
                  <button type="button" onClick={handlers.forget} data-testid="visit-forget">
                    Forget it on this device
                  </button>
                </>
              ) : null}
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
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const [visit, setVisit] = useState<Visit>({ phase: 'loading' });
  const [store] = useState<ActionIntentStore>(() => deviceActionIntentStore());
  const [attempt, setAttempt] = useState(0);
  const live = useRef(true);
  const sendingRef = useRef(false);
  const jobRef = useRef<JobView | undefined>(undefined);
  /** FIX-TECH-OWNER-BIND: the signed-in person as the server names them; the owner of the stored send. */
  const ownerRef = useRef<string | undefined>(undefined);
  const zoneRef = useRef<Zone>(UTC_ZONE);
  const formRef = useRef<Extract<Visit, { phase: 'form' }> | undefined>(undefined);
  /** A refusal that returns the person to the choice: shown as the form's notice on the next load. */
  const noticeRef = useRef<ScheduleSettled | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  const route = '/jobs/[requestId]/visit-time';

  const show = useCallback((next: Visit) => {
    if (live.current) setVisit(next);
  }, []);

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (intent: ActionIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      const zone = zoneRef.current;
      const sent = sentOf(intent.payload);
      try {
        // review MINOR-1: the person signed in is read again right before the stored key goes out;
        // anyone else (or no answer) and nothing is sent
        const gate = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          {
            failed: (failure) => {
              show({
                phase: 'error',
                state: classifyFailure(failure),
                reference: failure.correlationId,
              });
            },
            other: (ownerId) => {
              ownerRef.current = ownerId;
              show({ phase: 'loading' });
              setAttempt((n) => n + 1);
            },
          },
          keptSend(
            () => store.standing(intent.ownerId, intent.idempotencyKey),
            (why) => {
              say(why);
              show({ phase: 'loading' });
              setAttempt((n) => n + 1);
            },
          ),
        );
        if (gate === undefined) return;
        clearNotice();
        show({ phase: 'sending', zone, sent });
        const settled = settleSchedule(await sendSchedule(api, gate.session, requestId, intent));
        // G-OWNER-BIND-1: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        if (resolvesSchedule(settled))
          store.resolve(requestId, ownerRef.current, intent.idempotencyKey);
        if (settled.kind === 'unconfirmed' || settled.kind === 'not_delivered') {
          show({
            phase: 'unconfirmed',
            sendKey: intent.idempotencyKey,
            job: jobRef.current,
            zone,
            sent,
            ...(settled.kind === 'not_delivered' ? { notTaken: true } : {}),
          });
          return;
        }
        if (settled.kind === 'scheduled') {
          reporter.report({ kind: 'funnel', name: 'visit_time_confirmed', route });
        }
        if (
          refusalIsForTheJob(
            settled,
            sentMinutesOf(intent.payload),
            jobRef.current?.arrivalMinutes ?? null,
          )
        ) {
          // review M1: no other start can cure it: say so, never loop back to the same choice
          show({ phase: 'settled', zone, settled, forJob: true });
          return;
        }
        if (isWindowRefusal(settled)) {
          // review 4: the job and the server's lists are read again and the person chooses again
          noticeRef.current = settled;
          setAttempt((n) => n + 1);
          return;
        }
        if (settled.kind === 'changed') {
          // the server's list decides what is shown now, never a guess
          const again = await findMyJob(api, requestId, createCorrelation().correlationId);
          // G-CMD-RETRY-PERSON-1: the person may have changed during the re-read: nothing is applied
          if (!gate.current()) return;
          const reread = again.ok
            ? again.data.kind === 'found'
              ? again.data.job
              : null
            : undefined;
          show({ phase: 'settled', zone, settled, reread });
          return;
        }
        show({ phase: 'settled', zone, settled });
      } finally {
        sendingRef.current = false;
      }
    },
    [api, bound, reporter, requestId, show, store, say, clearNotice],
  );

  // load: the job from the caller's own list, a stored intent first (never resent by itself), then availability
  useEffect(() => {
    live.current = true;
    // read through a function: `live` changes while a read is awaited, which narrowing cannot see
    // and `live` is shared by every attempt: an earlier attempt's late answer is not this one's
    let mine = true;
    const isLive = (): boolean => mine && live.current;
    const { correlationId } = createCorrelation();
    const notice = noticeRef.current;
    noticeRef.current = undefined;
    void (async () => {
      const found = await session.withRenewal(
        () => findMyJob(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      if (!found.ok) {
        const state = classifyFailure(found.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference: found.failure.correlationId });
        return;
      }
      // FIX-TECH-OWNER-BIND: only the signed-in person's stored send is shown or sent; without the
      // server's word on who that is, the screen shows the error and nothing stored
      const owner = await session.withRenewal(() => loadOwner(api, correlationId), isExpiredAnswer);
      if (!isLive()) return;
      if (!owner.ok) {
        const state = classifyFailure(owner.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference: owner.failure.correlationId });
        return;
      }
      ownerRef.current = owner.data;
      const job = found.data.kind === 'found' ? found.data.job : undefined;
      jobRef.current = job;
      const zone = zoneOf(job?.timeZone);
      zoneRef.current = zone;
      // a stored send is shown first, even when the job is no longer listed (review 5b)
      const stored = store.get(requestId, owner.data);
      if (stored?.action === 'schedule') {
        show({
          phase: 'unconfirmed',
          sendKey: stored.idempotencyKey,
          job,
          zone,
          sent: sentOf(stored.payload),
          initial: true,
        });
        return;
      }
      if (found.data.kind === 'not_reached') {
        show({ phase: 'not_reached' });
        return;
      }
      if (job === undefined) {
        show({ phase: 'absent' });
        return;
      }
      if (!job.canSchedule) {
        show({ phase: 'not_schedulable', job });
        return;
      }
      if (job.arrivalMinutes === null) {
        show({ phase: 'no_arrival', job });
        return;
      }
      const arrival = job.arrivalMinutes;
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
      // review m5: the technician's own live appointments hide clashing starts (a display hint only:
      // the server judges the overlap; a failed read hides nothing)
      const booked = await loadAppointments(api, correlationId);
      if (!isLive()) return;
      const refusal = accountRefusalOf(booked);
      if (refusal !== undefined) {
        const { state, reference } = refusal;
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference });
        return;
      }
      const busy =
        booked.ok && booked.data.kind === 'appointments'
          ? busyWindows(booked.data.appointments)
          : [];
      const form: Extract<Visit, { phase: 'form' }> = {
        phase: 'form',
        job,
        zone,
        arrival,
        offer: offerStarts(job.windows, own.data.windows, arrival, Date.now(), busy),
        records: own.data.records,
        skipped: own.data.skipped,
        ...(notice === undefined ? {} : { notice }),
      };
      formRef.current = form;
      reporter.report({ kind: 'funnel', name: 'visit_time_opened', route });
      show(form);
    })();
    return () => {
      mine = false;
      live.current = false;
    };
  }, [api, session, reporter, requestId, attempt, show, store]);

  // the controls that had focus are gone once a state replaces them: focus moves to the new state
  const focusKey = takesFocus(visit)
    ? `${visit.phase}:${visit.phase === 'settled' ? visit.settled.kind : ''}:${String(attempt)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  /** The send the page shows: its buttons mean that one, never another stored since. */
  const shownKey = visit.phase === 'unconfirmed' ? visit.sendKey : undefined;

  const handlers: VisitHandlers = {
    submit: (payload) => {
      if (jobRef.current === undefined || sendingRef.current) return;
      const begun = store.begin(requestId, ownerRef.current, 'schedule', payload);
      if (begun.kind === 'unreadable') {
        say('unchecked');
        return;
      }
      if (begun.kind === 'blocked') {
        const form = formRef.current;
        if (form !== undefined) show({ ...form, blocked: true });
        return;
      }
      void run(begun.intent);
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      const stored = stillStored(store.peek(requestId, ownerRef.current), shownKey);
      if (stored?.action === 'schedule') void run(stored);
      else {
        if (shownKey !== undefined) say('elsewhere');
        show({ phase: 'loading' });
        setAttempt((n) => n + 1);
      }
    },
    // review 5b: the person may drop a send whose job is gone; it undoes nothing on the server
    forget: () => {
      if (shownKey !== undefined) {
        if (stillStored(store.peek(requestId, ownerRef.current), shownKey) === undefined)
          say('elsewhere');
        else {
          // whatever was said before is over once the device let it go
          if (store.forget(requestId, ownerRef.current, shownKey)) clearNotice();
          else say(store.canRead() ? 'kept' : 'unchecked');
        }
      }
      show({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
    reload: () => {
      show({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <>
      {sendNotice}
      <VisitBody visit={visit} handlers={handlers} focusRef={focusRef} />
    </>
  );
}
