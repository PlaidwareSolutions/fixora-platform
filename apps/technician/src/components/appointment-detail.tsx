'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { instantOfLocal, localTimeProblem } from '@fixora/shared-types';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import {
  type ActionIntent,
  type ActionIntentStore,
  type ActionKind,
  type DroppedTap,
  type OwnerId,
  deviceActionIntentStore,
} from '../lib/action-intents';
import {
  CANCEL_REASONS,
  type Done,
  type Settled,
  type WindowProposal,
  cancelPayload,
  isProgressRefusal,
  proposeWindow,
  resolvesIntent,
  sendCancel,
  sendProgress,
  sendReschedule,
  settleArrived,
  settleCancel,
  settleEnRoute,
  settleReschedule,
} from '../lib/appointment-actions';
import { type AppointmentView, loadAppointment } from '../lib/appointments';
import { useMountBinding, useServices } from '../lib/app-context';
import { isOnline } from '../lib/connectivity';
import { mapsLinkFor } from '../lib/maps-link';
import { loadAssignment } from '../lib/offer-actions';
import { createOpenings } from '../lib/openings';
import { loadOwner, ownerAllows } from '../lib/owner';
import { routeAppointmentTap } from '../lib/offline-taps';
import { accountRefusalOf, isReadRefusal } from '../lib/refusal';
import { ROUTES, briefPath } from '../lib/routes';
import { useAhead } from '../lib/use-ahead';
import { type NewTime, loadNewTime, startsByDay, windowFor } from '../lib/visit-time';
import { tradeText } from '../lib/visits';
import { type Zone, dayIn, deviceZone, whenIn, zoneOf, zoneSentence } from '../lib/zoned-time';
import { isExpiredAnswer } from '../lib/use-load';
import { StateChip, WindowText } from './appointments';
import { keptSend } from '../lib/kept-sends';
import { stillStored } from '../lib/shown-send';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { ZonedWindowText } from './my-jobs';
import { Sheet } from './sheet';
import { StateView } from './state-view';
import { useSendNotice } from './send-notice';
import { TimeChoices } from './time-choices';
import { TypedTimeNote } from './typed-time-note';
import { NoOffer, START_PASSED, StartsPassed, windowRefusalText } from './visit-time';

type Action = 'reschedule' | 'cancel' | 'en_route' | 'arrived';
/** A stored intent of an appointment (the store also holds availability and profile intents). */
const isAppointmentAction = (action: ActionKind): action is Action =>
  action === 'reschedule' || action === 'cancel' || action === 'en_route' || action === 'arrived';
type FormAction = 'reschedule' | 'cancel';
type Form = 'none' | FormAction;

/** The two progress taps (FIX-TECH-005); they need a live connection (FIX-TECH-016 Part 2). */
type ProgressAction = 'en_route' | 'arrived';
const isProgress = (action: ActionKind): action is ProgressAction =>
  action === 'en_route' || action === 'arrived';

/** The detail screen's whole state: a function of what the server said, plus what is in flight. */
export type Detail =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | {
      readonly phase: 'ready';
      readonly appointment: AppointmentView;
      readonly form: Form;
      /** The times the visit can move to, once read; absent: the times are typed. */
      readonly newTime?: NewTime;
      /** Another response for this appointment is still unresolved on this device. */
      readonly blocked?: boolean;
      /**
       * FIX-TECH-016 Part 2: a tap the Wave 4 build queued offline for this appointment was found
       * on this device: never sent, and deleted unless the device refused the write.
       */
      readonly dropped?: DroppedTap;
    }
  | { readonly phase: 'sending'; readonly appointment: AppointmentView; readonly action: Action }
  | {
      readonly phase: 'unconfirmed';
      /** The key of the send this screen shows: Check means that one, never another stored since. */
      readonly sendKey: string;
      readonly appointment: AppointmentView;
      readonly action: Action;
      /** Shown from a stored intent on first load: it does not take focus. */
      readonly initial?: boolean;
      /** As on `ready` (review MINOR-3c: the notice is kept whichever state the load shows). */
      readonly dropped?: DroppedTap;
    }
  | {
      /**
       * FIX-TECH-016 Part 2 (G-TECH-016-3 option A): a progress tap made while the device said it
       * was offline. Nothing was sent and nothing is kept; the buttons stay for a tap once online.
       */
      readonly phase: 'refused_offline';
      readonly appointment: AppointmentView;
      readonly action: ProgressAction;
      /** The count of refusals on this screen: a repeated one moves focus and is announced again (review MINOR-2). */
      readonly seq: number;
    }
  | {
      readonly phase: 'settled';
      readonly appointment: AppointmentView | undefined;
      readonly settled: Settled;
    };

export interface DetailHandlers {
  readonly openForm: (form: FormAction) => void;
  readonly markEnRoute: () => void;
  readonly markArrived: () => void;
  readonly closeForm: () => void;
  readonly submitReschedule: (payload: { starts_at: string; ends_at: string }) => void;
  readonly submitCancel: (payload: { reason_code: string }) => void;
  readonly check: () => void;
  readonly reload: () => void;
}

const BACK = (
  <p>
    <Link href={ROUTES.schedule} data-testid="back-to-schedule">
      Back to the schedule
    </Link>
  </p>
);

/** The area is the postal code the server states with the assignment; absent is stated as absent. */
function AppointmentCard({
  appointment,
  area,
  trade,
}: {
  readonly appointment: AppointmentView;
  readonly area: string | null | undefined;
  /** The server's trade code from the assignment read, once it answered. */
  readonly trade?: string | undefined;
}) {
  const d = appointment.disclosure;
  const mapsHref = mapsLinkFor(d?.address);
  const zone = zoneOf(appointment.timeZone);
  return (
    <section className="profile" aria-labelledby="appointment-heading" data-testid="appointment">
      <h2 id="appointment-heading">
        <span data-testid="appointment-trade">
          {trade === undefined ? 'Visit' : tradeText(trade)}
        </span>
        {appointment.startsAt === null ? null : ` on ${dayIn(appointment.startsAt, zone)}`}
      </h2>
      <p className="job-status">
        <StateChip state={appointment.state} />
      </p>
      <dl className="facts">
        <div className="fact" data-icon="calendar">
          <dt>
            Arrival window (<span data-testid="appointment-zone">{zone.label}</span>)
          </dt>
          <dd>
            <WindowText appointment={appointment} zone={zone} />
          </dd>
        </div>
        <div className="fact" data-icon="pin">
          <dt>Area</dt>
          <dd data-testid="appointment-area">
            {area === undefined ? 'Loading' : (area ?? 'Area not stated')}
          </dd>
        </div>
        {d?.address === undefined ? null : (
          <div className="fact" data-icon="pin">
            <dt>Address</dt>
            <dd data-testid="appointment-address">{d.address}</dd>
          </div>
        )}
        {d?.contactName === undefined ? null : (
          <div className="fact" data-icon="person">
            <dt>Contact</dt>
            <dd data-testid="appointment-contact-name">{d.contactName}</dd>
          </div>
        )}
        {d?.contactPhone === undefined ? null : (
          <div className="fact" data-icon="phone">
            <dt>Phone</dt>
            <dd data-testid="appointment-contact-phone">{d.contactPhone}</dd>
          </div>
        )}
      </dl>
      {mapsHref === undefined ? null : (
        <p>
          <a href={mapsHref} target="_blank" rel="noopener noreferrer" data-testid="maps-link">
            Open this address in maps
          </a>
        </p>
      )}
      {mapsHref === undefined ? null : (
        <p className="notice" data-testid="maps-note">
          This opens a maps page with the address typed in. Fixora does not read or send your
          location.
        </p>
      )}
      {d === null ? (
        <p className="notice" data-testid="disclosure-note">
          {appointment.disclosureUnavailable === true
            ? 'The address cannot be shown now. Try again.'
            : 'No address or contact is shown here.'}
        </p>
      ) : null}
      {zone.local ? null : <p className="notice">{zoneSentence(zone)}</p>}
    </section>
  );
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
      data-state={kind}
      aria-labelledby="result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="result-heading">{title}</h2>
      {children}
    </section>
  );
}

const SETTLED_TITLES: Readonly<Record<string, string>> = Object.freeze({
  rescheduled: 'Rescheduled. Fixora confirmed it.',
  cancelled: 'Cancelled. Fixora confirmed it.',
  en_route: 'Marked en route. Fixora confirmed it.',
  arrived: 'Marked arrived. Fixora confirmed it.',
  not_allowed: 'Fixora does not allow that step now',
  precondition: 'A condition for that step is not met',
  limit: 'Fixora will not reschedule this again',
  overlap: 'That window overlaps another appointment',
  window_invalid: 'Fixora did not accept that window',
  invalid: 'Fixora did not accept that request',
  forbidden: 'This is not available to you',
  reread: 'Fixora did not accept that request',
  changed: 'Fixora did not accept that request',
  failed: 'Fixora could not answer. See the message on the page.',
});

const NOT_SHOWN =
  'Fixora is not showing you this visit any more, so nothing else about it is here. Contact your company or Fixora if you did not expect this.';

/** The settled states, each in its own words; a code never gets a reason it does not prove. */
function SettledView({
  settled,
  appointment,
  area,
  trade,
  handlers,
  focusRef,
}: {
  readonly settled: Settled;
  readonly appointment: AppointmentView | undefined;
  readonly area: string | null | undefined;
  /** The server's trade code from the assignment read, once it answered. */
  readonly trade?: string | undefined;
  readonly handlers: DetailHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const { reload } = handlers;
  const title = Object.hasOwn(SETTLED_TITLES, settled.kind)
    ? (SETTLED_TITLES[settled.kind] ?? '')
    : '';
  switch (settled.kind) {
    case 'done_not_shown':
      return (
        <>
          <Result
            kind={settled.kind}
            title={SETTLED_TITLES[settled.done] ?? ''}
            focusRef={focusRef}
          >
            <p>{NOT_SHOWN}</p>
          </Result>
          {BACK}
        </>
      );
    case 'en_route':
    case 'arrived':
      return (
        <>
          <Result kind={settled.kind} title={title} focusRef={focusRef}>
            <p>This is the appointment as Fixora now holds it.</p>
          </Result>
          <AppointmentCard appointment={settled.appointment} area={area} trade={trade} />
          <ActionButtons appointment={settled.appointment} handlers={handlers} />
          {BACK}
        </>
      );
    case 'not_allowed':
    case 'precondition': {
      const shown = settled.appointment ?? appointment;
      return (
        <>
          <Result kind={settled.kind} title={title} focusRef={focusRef}>
            <p>
              {settled.kind === 'not_allowed'
                ? 'Fixora does not allow that step for this appointment in the state it holds.'
                : 'Fixora says a condition that step depends on is not met. It does not say which here.'}{' '}
              Nothing was changed.{' '}
              {shown === undefined
                ? 'Reload to see its current state.'
                : 'Its current state is below.'}
            </p>
            <p>
              <button type="button" onClick={reload}>
                Reload this appointment
              </button>
            </p>
          </Result>
          {shown === undefined ? null : (
            <AppointmentCard appointment={shown} area={area} trade={trade} />
          )}
          {BACK}
        </>
      );
    }
    case 'rescheduled':
    case 'cancelled':
      return (
        <>
          <Result kind={settled.kind} title={title} focusRef={focusRef}>
            <p>
              {settled.kind === 'rescheduled'
                ? 'This is the appointment as Fixora now holds it.'
                : 'Fixora has recorded the cancellation. This is the appointment as Fixora now holds it.'}
            </p>
          </Result>
          <AppointmentCard appointment={settled.appointment} area={area} trade={trade} />
          {BACK}
        </>
      );
    case 'limit':
      return (
        <>
          <Result kind="limit" title={title} focusRef={focusRef}>
            <p>
              The reschedule allowance is used up, so nothing was changed. A person at Fixora can
              help from here.
            </p>
          </Result>
          {BACK}
        </>
      );
    case 'overlap':
      return (
        <>
          <Result kind="overlap" title={title} focusRef={focusRef}>
            <p>That window overlaps another appointment of yours, so nothing was changed.</p>
          </Result>
          {BACK}
        </>
      );
    case 'window_invalid':
      return (
        <>
          <Result kind="window_invalid" title={title} focusRef={focusRef}>
            <p>{windowRefusalText(settled.cause)} Nothing was changed.</p>
          </Result>
          {BACK}
        </>
      );
    case 'invalid':
      return (
        <>
          <Result kind="invalid" title={title} focusRef={focusRef}>
            <p>Nothing was changed.</p>
          </Result>
          {BACK}
        </>
      );
    case 'forbidden':
      return (
        <>
          <Result kind="forbidden" title={title} focusRef={focusRef}>
            <p>The server did not allow this. Nothing was changed.</p>
          </Result>
          {BACK}
        </>
      );
    case 'reread':
    case 'changed': {
      // the re-read state the server returned wins over the one held before the refusal
      const shown = settled.kind === 'changed' ? settled.appointment : appointment;
      return (
        <>
          <Result kind="changed" title={title} focusRef={focusRef}>
            <p>
              The server did not accept your request for this appointment as it stands. Nothing you
              sent was applied.{' '}
              {shown === undefined
                ? 'Reload to see its current state.'
                : 'Its current state is below.'}
            </p>
            <p>
              <button type="button" onClick={reload}>
                Reload this appointment
              </button>
            </p>
          </Result>
          {shown === undefined ? null : (
            <AppointmentCard appointment={shown} area={area} trade={trade} />
          )}
          {BACK}
        </>
      );
    }
    case 'failed':
      return (
        <>
          <StateView
            state={settled.state as ClientState}
            reference={settled.reference}
            onRetry={reload}
            alwaysRetry
          />
          {BACK}
        </>
      );
    default:
      return null;
  }
}

const VERBS: Readonly<Record<Action, string>> = Object.freeze({
  reschedule: 'reschedule',
  cancel: 'cancellation',
  en_route: 'en-route mark',
  arrived: 'arrival mark',
});
const verb = (action: Action): string => VERBS[action];

/** FIX-TECH-016 Part 2: the refusal of a progress tap made offline (the Part 1 "Accept" wording family). */
const OFFLINE_TITLES: Readonly<Record<ProgressAction, string>> = Object.freeze({
  en_route: 'This device is offline, so you were not marked on your way',
  arrived: 'This device is offline, so you were not marked as arrived',
});
const OFFLINE_BODY =
  'Nothing was sent and nothing is kept on this device. This needs a connection to Fixora: tap it again when you are back online.';
const TAP_WORDS: Readonly<Record<ProgressAction, string>> = Object.freeze({
  en_route: '"I\'m on my way"',
  arrived: '"I\'ve arrived"',
});

/** What the reads of the times came to, said aloud when it changes. */
const READING: Readonly<Record<NewTime['kind'], string>> = Object.freeze({
  loading: 'Reading the times you can choose.',
  choices: 'The times you can choose are on the page.',
  none: 'There is no other time to choose right now.',
  unknown: 'Type the new time, in the time zone of this device.',
  // never drawn: a refusal takes the whole visit off the page
  refused: '',
});

/** What the persistent live region says for a state; empty while nothing has changed yet. */
export function announcementOf(detail: Detail): string {
  switch (detail.phase) {
    case 'sending':
      return `Sending your ${verb(detail.action)}. It is not confirmed yet.`;
    case 'unconfirmed':
      return `We could not confirm your ${verb(detail.action)}. It is not final.`;
    case 'refused_offline':
      // the same words twice are not announced again: every other refusal ends in a no-break space
      return `${OFFLINE_TITLES[detail.action]}. Nothing was sent.${detail.seq % 2 === 0 ? '\u00a0' : ''}`;
    case 'settled':
      if (detail.settled.kind === 'done_not_shown') {
        return `${SETTLED_TITLES[detail.settled.done] ?? ''} Fixora is not showing you this visit any more.`;
      }
      return Object.hasOwn(SETTLED_TITLES, detail.settled.kind)
        ? (SETTLED_TITLES[detail.settled.kind] ?? '')
        : '';
    case 'ready':
      return detail.form === 'cancel'
        ? 'Cancel this appointment? Choose a reason.'
        : detail.form === 'reschedule'
          ? `Propose a new arrival window. ${READING[detail.newTime?.kind ?? 'unknown']}`
          : '';
    default:
      return '';
  }
}

/** The key whose change moves focus to the new state; empty when the state takes none. */
export function focusKeyOf(detail: Detail): string {
  if (!takesFocus(detail)) return '';
  return `${detail.phase}:${detail.phase === 'settled' ? detail.settled.kind : ''}:${
    detail.phase === 'ready' ? detail.form : ''
  }:${detail.phase === 'refused_offline' ? String(detail.seq) : ''}`;
}

/**
 * FIX-TECH-016 Part 2: what the screen shows once the appointment is read. A tap the Wave 4 build
 * queued offline is deleted first (never sent) and named on whichever state follows; a stored
 * unresolved send is "not confirmed", checked only by the person's tap. Nothing here sends.
 * FIX-TECH-OWNER-BIND: only the signed-in person's stored send is shown; anyone else's (or one with
 * no owner) is never shown and is deleted.
 */
export function loadedDetail(
  appointment: AppointmentView,
  store: ActionIntentStore,
  ownerId: OwnerId,
): Detail {
  const dropped = store.dropQueuedTap(appointment.id);
  const extra = dropped === undefined ? {} : { dropped };
  const stored = store.get(appointment.id, ownerId);
  if (stored !== undefined && isAppointmentAction(stored.action)) {
    return {
      phase: 'unconfirmed',
      sendKey: stored.idempotencyKey,
      appointment,
      action: stored.action,
      initial: true,
      ...extra,
    };
  }
  return { phase: 'ready', appointment, form: 'none', ...extra };
}

/**
 * FIX-TECH-016 Part 2: a tap. Refused offline for the two progress taps BEFORE anything is stored;
 * otherwise its intent is written (or the unresolved one reused) and it is sent by the caller.
 */
export function startTap(
  store: ActionIntentStore,
  subjectId: string,
  ownerId: OwnerId,
  action: Action,
  payload: Readonly<Record<string, unknown>>,
  online: boolean,
): 'refused_offline' | 'blocked' | 'unreadable' | 'send' {
  if (routeAppointmentTap(action, online) === 'refuse_offline') return 'refused_offline';
  const begun = store.begin(subjectId, ownerId, action, payload);
  return begun.kind === 'intent' ? 'send' : begun.kind;
}

/** Whether a state replaced the controls and so should take focus. */
export function takesFocus(detail: Detail): boolean {
  if (detail.phase === 'unconfirmed') return detail.initial !== true;
  return (
    detail.phase === 'sending' ||
    detail.phase === 'refused_offline' ||
    detail.phase === 'settled' ||
    (detail.phase === 'ready' && detail.form !== 'none')
  );
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const PROBLEM_TEXT: Readonly<Record<string, string>> = Object.freeze({
  start: 'Enter a real start date and time.',
  end: 'Enter a real end date and time.',
  order: 'The end must be after the start.',
});

interface NewWindow {
  readonly starts_at: string;
  readonly ends_at: string;
}

function KeepButton({ onKeep }: { readonly onKeep: () => void }) {
  return (
    <button type="button" className="quiet" onClick={onKeep}>
      Keep the appointment as it is
    </button>
  );
}

/** The new time chosen from what the server's lists allow, shown beside the time held now. */
function ChosenTime({
  appointment,
  choices,
  onSubmit,
  onCancel,
  onReadAgain,
}: {
  readonly appointment: AppointmentView;
  readonly choices: Extract<NewTime, { kind: 'choices' }>;
  readonly onSubmit: (payload: NewWindow) => void;
  readonly onCancel: () => void;
  readonly onReadAgain: () => void;
}) {
  const { arrival, zone } = choices;
  const { ahead: starts, passed } = useAhead(choices.starts);
  const days = startsByDay(starts, zone);
  const [day, setDay] = useState(() => [...days.keys()][0] ?? '');
  const [start, setStart] = useState('');
  const [missing, setMissing] = useState(false);
  const chosen = (days.get(day) ?? []).find((at) => new Date(at).toISOString() === start);
  const window = chosen === undefined ? undefined : windowFor(chosen, arrival);
  // a start that was chosen and is no longer offered has gone by while the page was open
  const lapsed = start !== '' && chosen === undefined;
  if (starts.length === 0) {
    return (
      <>
        <StartsPassed onReadAgain={onReadAgain} />
        <div className="stacked">
          <KeepButton onKeep={onCancel} />
        </div>
      </>
    );
  }
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen === undefined || window === undefined || passed(chosen)) setMissing(true);
        else onSubmit(window);
      }}
    >
      <p>
        These are the homeowner's times that fit your availability, in {zone.label}. Fixora checks
        the one you send; nothing changes until it confirms.
      </p>
      <TimeChoices
        starts={starts}
        zone={zone}
        day={day}
        start={start}
        onDay={(next) => {
          setDay(next);
          setStart('');
          setMissing(false);
        }}
        onStart={(next) => {
          setStart(next);
          setMissing(false);
        }}
      />
      <dl className="facts" data-testid="reschedule-preview" aria-live="polite">
        <div className="fact" data-icon="calendar">
          <dt>Now</dt>
          <dd>
            <WindowText appointment={appointment} zone={zone} />
          </dd>
        </div>
        <div className="fact" data-icon="clock">
          <dt>New time</dt>
          <dd data-testid="new-window">
            {window === undefined ? (
              'Not chosen yet'
            ) : (
              <ZonedWindowText
                window={{ startsAt: window.starts_at, endsAt: window.ends_at }}
                zone={zone}
              />
            )}
          </dd>
        </div>
      </dl>
      {missing || lapsed ? (
        <p className="notice" role="alert" data-testid="reschedule-problem">
          {lapsed ? START_PASSED : 'Choose a start time.'}
        </p>
      ) : null}
      <div className="stacked">
        <button type="submit" data-testid="send-reschedule">
          Send this new time
        </button>
        <KeepButton onKeep={onCancel} />
      </div>
    </form>
  );
}

const ZONE_MOVED_AT_SEND =
  'The time zone of this device has changed, so nothing was sent. Check the times below, then send.';

/** Whether a moment reads the same in both zones, which may well have different names. */
const readsTheSame = (iso: string, one: Zone, other: Zone): boolean =>
  whenIn(iso, one) === whenIn(iso, other);

/**
 * The typed window in the zone of the job's area, when that is not the zone it is typed in: the window
 * above the form is in the area's zone, and the two must not be mixed up.
 */
export function AreaWindow({
  start,
  end,
  zone,
}: {
  readonly start: string;
  readonly end: string;
  readonly zone: Zone;
}) {
  const proposal = proposeWindow(start, end);
  if (!proposal.ok || !zone.local) return null;
  const { starts_at: from, ends_at: to } = proposal.payload;
  const here = deviceZone();
  if (readsTheSame(from, zone, here) && readsTheSame(to, zone, here)) return null;
  return (
    <p className="notice" data-testid="reschedule-area">
      At the job, in {zone.label}, this is {whenIn(from, zone)} to {whenIn(to, zone)}.
    </p>
  );
}

/** The times typed, in the zone of this device: only when the times to choose from could not be read. */
function TypedTime({
  zone,
  current,
  onSubmit,
  onCancel,
}: {
  /** The zone of the job's area, as the server states it. */
  readonly zone: Zone;
  /** The window the appointment has now, shown to compare the clocks until another one is typed. */
  readonly current: { readonly startsAt: string | null; readonly endsAt: string | null };
  readonly onSubmit: (payload: NewWindow) => void;
  readonly onCancel: () => void;
}) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  /** The zone the form names; `followZone` moves it. */
  const [here, setHere] = useState<Zone>(() => deviceZone());
  const [zoneMoved, setZoneMoved] = useState(false);
  /** The device may change its zone while the form is open: the form names the new one. True when it had changed. */
  const followZone = useCallback((): boolean => {
    const now = deviceZone();
    if (now.id === here.id) return false;
    setHere(now);
    setZoneMoved(true);
    return true;
  }, [here]);
  useEffect(() => {
    const back = (): void => {
      followZone();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [followZone]);
  // both ends: one of the two clocks may change between them
  const jobReadsOtherwise = [
    instantOfLocal(start) ?? current.startsAt,
    instantOfLocal(end) ?? current.endsAt,
  ].some((moment) => moment !== null && !readsTheSame(moment, zone, here));
  /** The person changes the times, so they have seen the notice; a new change of the zone says it again. */
  const edited = (): void => {
    if (followZone()) return;
    setZoneMoved(false);
    setProblem((said) => (said === ZONE_MOVED_AT_SEND ? undefined : said));
  };
  return (
    <>
      <p>
        Enter the times in <span data-testid="reschedule-zone">{here.label}</span>, the time zone of
        this device.
        {zone.local && jobReadsOtherwise
          ? ` The job is in ${zone.label}; the form says what your window is there.`
          : ''}{' '}
        Fixora decides whether the window is acceptable; nothing changes until it confirms.
      </p>
      <p role="status" data-testid="reschedule-zone-moved">
        {zoneMoved
          ? `The time zone of this device has changed. The times below are now in ${here.label}. Check them.`
          : ''}
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          // never sends a window in another zone than the one the form names
          if (followZone()) {
            setProblem(ZONE_MOVED_AT_SEND);
            return;
          }
          const proposal: WindowProposal = proposeWindow(start, end);
          if (proposal.ok) onSubmit(proposal.payload);
          else {
            const typed = proposal.problem === 'start' ? start : end;
            setProblem(localTimeProblem(typed, PROBLEM_TEXT[proposal.problem] ?? ''));
          }
        }}
      >
        <p>
          <label htmlFor="new-start">New start</label>
          <input
            id="new-start"
            type="datetime-local"
            value={start}
            onChange={(e) => {
              edited();
              setStart(e.target.value);
            }}
            aria-describedby={
              problem === undefined ? 'new-start-note' : 'new-start-note reschedule-problem'
            }
          />
        </p>
        <TypedTimeNote id="new-start-note" text={start} iso={instantOfLocal(start)} />
        <p>
          <label htmlFor="new-end">New end</label>
          <input
            id="new-end"
            type="datetime-local"
            value={end}
            onChange={(e) => {
              edited();
              setEnd(e.target.value);
            }}
            aria-describedby={
              problem === undefined ? 'new-end-note' : 'new-end-note reschedule-problem'
            }
          />
        </p>
        <TypedTimeNote id="new-end-note" text={end} iso={instantOfLocal(end)} />
        <AreaWindow start={start} end={end} zone={zone} />
        {problem === undefined ? null : (
          <p
            className="notice"
            id="reschedule-problem"
            role="alert"
            data-testid="reschedule-problem"
          >
            {problem}
          </p>
        )}
        <div className="stacked">
          <button type="submit" data-testid="send-reschedule">
            Send this window
          </button>
          <KeepButton onKeep={onCancel} />
        </div>
      </form>
    </>
  );
}

/** One step whose content follows the reads, so the focus given to it on opening stays. */
function RescheduleForm({
  appointment,
  newTime,
  onSubmit,
  onCancel,
  onReadAgain,
  focusRef,
}: {
  readonly appointment: AppointmentView;
  readonly newTime: NewTime | undefined;
  readonly onSubmit: (payload: NewWindow) => void;
  readonly onCancel: () => void;
  readonly onReadAgain: () => void;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  return (
    <section
      className="state"
      data-state="reschedule_form"
      role="group"
      aria-labelledby="reschedule-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="reschedule-heading">Propose a new arrival window</h2>
      {newTime?.kind === 'loading' ? (
        <>
          <p data-testid="reading-times">Reading the times you can choose.</p>
          <div className="stacked">
            <KeepButton onKeep={onCancel} />
          </div>
        </>
      ) : newTime?.kind === 'choices' ? (
        <ChosenTime
          appointment={appointment}
          choices={newTime}
          onSubmit={onSubmit}
          onCancel={onCancel}
          onReadAgain={onReadAgain}
        />
      ) : newTime?.kind === 'none' ? (
        <>
          <NoOffer offer={{ kind: newTime.reason }} />
          <div className="stacked">
            <KeepButton onKeep={onCancel} />
          </div>
        </>
      ) : (
        <TypedTime
          zone={zoneOf(appointment.timeZone)}
          current={appointment}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      )}
    </section>
  );
}

function CancelForm({
  onSubmit,
  onCancel,
  focusRef,
}: {
  readonly onSubmit: (payload: { reason_code: string }) => void;
  readonly onCancel: () => void;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  return (
    <Sheet
      state="cancel_form"
      titleId="cancel-heading"
      title="Cancel this appointment?"
      onDismiss={onCancel}
      focusRef={focusRef}
    >
      <p>Fixora decides whether the cancellation is accepted; nothing changes until it confirms.</p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const payload = cancelPayload(reason);
          if (payload === undefined) setMissing(true);
          else onSubmit(payload);
        }}
      >
        <fieldset>
          <legend>Reason</legend>
          {Object.entries(CANCEL_REASONS).map(([code, label]) => (
            <p key={code}>
              <label>
                <input
                  type="radio"
                  name="reason"
                  value={code}
                  checked={reason === code}
                  onChange={() => {
                    setReason(code);
                  }}
                />{' '}
                {label}
              </label>
            </p>
          ))}
        </fieldset>
        {missing && reason === '' ? (
          <p className="notice" role="alert" data-testid="cancel-problem">
            Choose a reason.
          </p>
        ) : null}
        <div className="stacked">
          <button type="submit" data-testid="send-cancel">
            Cancel the appointment
          </button>
          <button type="button" className="quiet" onClick={onCancel}>
            Keep the appointment
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** The presentational body of the detail screen (static-markup testable). */
export function DetailBody(props: {
  readonly detail: Detail;
  readonly area: string | null | undefined;
  /** The server's trade code from the assignment read, once it answered. */
  readonly trade?: string | undefined;
  readonly handlers: DetailHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  // the live region is mounted from the first render and only its text changes, so it is announced
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-region"
        style={VISUALLY_HIDDEN}
      >
        {announcementOf(props.detail)}
      </div>
      <DetailContent {...props} />
    </>
  );
}

function DetailContent({
  detail,
  area,
  trade,
  handlers,
  focusRef,
}: {
  readonly detail: Detail;
  readonly area: string | null | undefined;
  /** The server's trade code from the assignment read, once it answered. */
  readonly trade?: string | undefined;
  readonly handlers: DetailHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (detail.phase === 'loading') return <StateView state="loading" />;
  if (detail.phase === 'error') {
    return (
      <>
        <StateView
          state={detail.state}
          reference={detail.reference}
          onRetry={handlers.reload}
          alwaysRetry
        />
        {BACK}
      </>
    );
  }
  if (detail.phase === 'settled') {
    return (
      <SettledView
        settled={detail.settled}
        appointment={detail.appointment}
        area={area}
        trade={trade}
        handlers={handlers}
        focusRef={focusRef}
      />
    );
  }
  const { appointment } = detail;
  const briefHref = briefPath(appointment.requestId);
  return (
    <>
      {BACK}
      <div className="split">
        <AppointmentCard appointment={appointment} area={area} trade={trade} />
        <div>
          {detail.phase === 'sending' ? (
            <section className="state" data-state="sending" tabIndex={-1} ref={focusRef}>
              <h2>Sending your {verb(detail.action)}</h2>
              <p>It is not confirmed yet. Wait for Fixora to answer.</p>
            </section>
          ) : null}
          {detail.phase === 'refused_offline' ? (
            <>
              <section
                className="state"
                data-state="refused_offline"
                tabIndex={-1}
                ref={focusRef}
                data-testid="offline-refusal"
              >
                <h2>{OFFLINE_TITLES[detail.action]}</h2>
                <p>{OFFLINE_BODY}</p>
              </section>
              <ActionButtons appointment={appointment} handlers={handlers} />
            </>
          ) : null}
          {(detail.phase === 'ready' || detail.phase === 'unconfirmed') &&
          detail.dropped !== undefined ? (
            <p className="notice" data-testid="queued-tap-dropped">
              An earlier version of this app kept your {TAP_WORDS[detail.dropped.action]} tap on
              this device while it was offline. It was not sent to Fixora
              {detail.dropped.removed
                ? ' and is no longer kept.'
                : '. This device would not let the app remove it, but the app will never send it.'}{' '}
              If it still applies, tap it again.
            </p>
          ) : null}
          {detail.phase === 'unconfirmed' ? (
            <section className="state" data-state="unconfirmed" tabIndex={-1} ref={focusRef}>
              <h2>We could not confirm your {verb(detail.action)}</h2>
              <p>
                It is not final. Fixora may or may not have received it. Check with Fixora to find
                out; this cannot make the change twice.
              </p>
              <p>
                <button type="button" onClick={handlers.check} data-testid="check">
                  Check with Fixora
                </button>
              </p>
            </section>
          ) : null}
          {detail.phase === 'ready' && detail.blocked === true ? (
            <p className="notice" data-testid="intent-blocked">
              Another request for this appointment has not been confirmed yet on this device. Reload
              the page to check it.
            </p>
          ) : null}
          {detail.phase === 'ready' && detail.form === 'reschedule' ? (
            <RescheduleForm
              appointment={appointment}
              newTime={detail.newTime}
              onSubmit={handlers.submitReschedule}
              onCancel={handlers.closeForm}
              onReadAgain={() => {
                handlers.openForm('reschedule');
              }}
              focusRef={focusRef}
            />
          ) : null}
          {detail.phase === 'ready' && detail.form === 'cancel' ? (
            <CancelForm
              onSubmit={handlers.submitCancel}
              onCancel={handlers.closeForm}
              focusRef={focusRef}
            />
          ) : null}
          {detail.phase === 'ready' && detail.form === 'none' ? (
            <ActionButtons appointment={appointment} handlers={handlers} />
          ) : null}
          <p className="stacked">
            {briefHref === undefined ? null : (
              <Link className="pill" href={briefHref} data-testid="open-brief">
                Open the diagnostic brief
              </Link>
            )}
            <Link className="pill" href={ROUTES.calendar} data-testid="to-calendar">
              Open your calendar
            </Link>
          </p>
        </div>
      </div>
    </>
  );
}

/** The step an answer says was done, if it says so. */
export const doneOf = (settled: Settled): Done | undefined =>
  settled.kind === 'rescheduled' ||
  settled.kind === 'cancelled' ||
  settled.kind === 'en_route' ||
  settled.kind === 'arrived'
    ? settled.kind
    : undefined;

/** Buttons for exactly the actions the server's response allows; none when it states none. */
export function ActionButtons({
  appointment,
  handlers,
}: {
  readonly appointment: AppointmentView;
  readonly handlers: Pick<DetailHandlers, 'openForm' | 'markEnRoute' | 'markArrived'>;
}) {
  if (appointment.allowed.length === 0) {
    return (
      <p className="notice" data-testid="no-actions">
        No change can be made from here.
      </p>
    );
  }
  return (
    <div className="stacked" data-testid="appointment-actions">
      {appointment.allowed.includes('MARK_EN_ROUTE') ? (
        <button type="button" onClick={handlers.markEnRoute} data-testid="en-route">
          I'm on my way
        </button>
      ) : null}
      {appointment.allowed.includes('MARK_ARRIVED') ? (
        <button type="button" onClick={handlers.markArrived} data-testid="arrived">
          I've arrived
        </button>
      ) : null}
      {appointment.allowed.includes('RESCHEDULE') ? (
        <button
          type="button"
          className="quiet"
          onClick={() => {
            handlers.openForm('reschedule');
          }}
          data-testid="reschedule"
        >
          Reschedule
        </button>
      ) : null}
      {appointment.allowed.includes('CANCEL') ? (
        <button
          type="button"
          className="quiet"
          onClick={() => {
            handlers.openForm('cancel');
          }}
          data-testid="cancel"
        >
          Cancel the appointment
        </button>
      ) : null}
    </div>
  );
}

/**
 * FIX-TECH-019 Part 2 D-4: what the appointment screen holds unsent: the reschedule or cancel step
 * open (nothing is sent until it is submitted).
 */
export function unsentStage(detail: Detail): AbandonStage | undefined {
  return detail.phase === 'ready' && detail.form !== 'none' ? 'confirm_open' : undefined;
}

/** The appointment detail: read on load, act only as the server allows, answer through the server. */
export function AppointmentDetailScreen({ appointmentId }: { readonly appointmentId: string }) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const [detail, setDetail] = useState<Detail>({ phase: 'loading' });
  const [area, setArea] = useState<string | null | undefined>(undefined);
  const [trade, setTrade] = useState<string | undefined>(undefined);
  const [store] = useState<ActionIntentStore>(() => deviceActionIntentStore());
  const live = useRef(true);
  const sendingRef = useRef(false);
  const appointmentRef = useRef<AppointmentView | undefined>(undefined);
  /** FIX-TECH-OWNER-BIND: the signed-in person as the server names them; the owner of the stored send. */
  const ownerRef = useRef<string | undefined>(undefined);
  /** FIX-TECH-016 review MINOR-2: refusals counted, so a repeated one is announced and focused again. */
  const refusalsRef = useRef(0);
  /** A read beside the visit heard that the account is refused: a later answer brings nothing back. */
  const refusedRef = useRef<
    { readonly state: ClientState; readonly reference: string } | undefined
  >(undefined);
  /**
   * Which reading of the visit holds. Every attempt starts a new one and an account refusal ends it: a
   * step or a read begun under an earlier one never puts the visit back on the page.
   */
  const readingRef = useRef(0);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  const [attempt, setAttempt] = useState(0);
  /** Each opening of the reschedule step; an older opening's times never fill a newer one. */
  const [openings] = useState(createOpenings);
  const route = '/schedule/[appointmentId]';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  useHoldsUnsent(route, unsentStage(detail));

  const show = useCallback((next: Detail) => {
    if (live.current) setDetail(next);
  }, []);

  /** The account is refused: nothing of the visit stays, on the page or for a later answer. */
  const refuse = useCallback(
    (refusal: { readonly state: ClientState; readonly reference: string }) => {
      refusedRef.current = refusal;
      readingRef.current += 1;
      appointmentRef.current = undefined;
      if (!live.current) return;
      setArea(undefined);
      setTrade(undefined);
      setDetail((held) => {
        // a step already confirmed stays said, without the visit
        const done = held.phase === 'settled' ? doneOf(held.settled) : undefined;
        if (held.phase === 'settled' && held.settled.kind === 'done_not_shown') return held;
        return done === undefined
          ? { phase: 'error', ...refusal }
          : {
              phase: 'settled',
              appointment: undefined,
              settled: { kind: 'done_not_shown', done },
            };
      });
    },
    [],
  );

  /** Reads the visit again from the start: what an earlier read said of the job is not kept. */
  const startOver = useCallback(() => {
    setArea(undefined);
    setTrade(undefined);
    setAttempt((n) => n + 1);
  }, []);

  /** Sends one stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (appointment: AppointmentView, action: Action, intent: ActionIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      const reading = readingRef.current;
      /** The account was refused, or the visit is being read again, since this step was begun. */
      const overtaken = (): boolean => readingRef.current !== reading;
      /** The visit read again after the step's answer, and the reading that held when it was asked. */
      const readAgain = async (id: string) => {
        const asked = readingRef.current;
        return { asked, again: await loadAppointment(api, id, createCorrelation().correlationId) };
      };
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
              if (overtaken()) return;
              const refusal = accountRefusalOf({ ok: false, failure });
              if (refusal !== undefined) {
                refuse(refusal);
                return;
              }
              show({
                phase: 'error',
                state: classifyFailure(failure),
                reference: failure.correlationId,
              });
            },
            other: (ownerId) => {
              ownerRef.current = ownerId;
              show({ phase: 'loading' });
              startOver();
            },
          },
          keptSend(
            () => store.standing(intent.ownerId, intent.idempotencyKey),
            (why) => {
              // overtaken: the read under way shows what is kept
              if (overtaken()) return;
              say(why);
              show({ phase: 'loading' });
              startOver();
            },
          ),
        );
        if (gate === undefined) return;
        // overtaken before anything went out: nothing is sent; the step is still kept, and the next
        // read of the visit offers to check it
        if (overtaken()) return;
        clearNotice();
        show({ phase: 'sending', appointment, action });
        let settled: Settled;
        let refusal: ReturnType<typeof accountRefusalOf>;
        /**
         * The reading that held when the answer that refused was asked for. A refusal counts unless
         * the visit was read again after that; the step itself was asked when it was begun.
         */
        let heardIn = reading;
        if (action === 'reschedule') {
          const outcome = await sendReschedule(api, gate.session, appointment.id, intent);
          refusal = accountRefusalOf(outcome);
          settled = settleReschedule(outcome);
        } else if (action === 'cancel') {
          const outcome = await sendCancel(api, gate.session, appointment.id, intent);
          refusal = accountRefusalOf(outcome);
          settled = settleCancel(outcome);
        } else {
          const outcome = await sendProgress(api, gate.session, appointment.id, intent);
          refusal = accountRefusalOf(outcome);
          settled = action === 'en_route' ? settleEnRoute(outcome) : settleArrived(outcome);
        }
        // G-OWNER-BIND-1: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        let current: AppointmentView | undefined = appointment;
        /** The server refused to show the visit after the step: only that the step was done is said. */
        let hidden = false;
        if (settled.kind === 'reread' || (refusal === undefined && isProgressRefusal(settled))) {
          // a refusal or conflict: the server's state of the appointment decides what is shown, never a guess
          const { asked, again } = await readAgain(appointment.id);
          refusal = accountRefusalOf(again);
          heardIn = asked;
          current = again.ok ? again.data : undefined;
          if (current !== undefined && !overtaken()) appointmentRef.current = current;
          settled =
            settled.kind === 'reread'
              ? { kind: 'changed', appointment: current }
              : { kind: settled.kind as 'not_allowed' | 'precondition', appointment: current };
        }
        if (
          settled.kind === 'rescheduled' ||
          settled.kind === 'cancelled' ||
          settled.kind === 'en_route' ||
          settled.kind === 'arrived'
        ) {
          // FIX-FUL-007: a command's answer names the state it produced but carries no allowance; the
          // technician's own read states what may be done next (a failed read keeps the answer)
          const { asked, again } = await readAgain(settled.appointment.id);
          heardIn = asked;
          if (again.ok) settled = { kind: settled.kind, appointment: again.data };
          else {
            hidden = isReadRefusal(classifyFailure(again.failure));
            refusal = accountRefusalOf(again);
          }
        }
        // G-CMD-RETRY-PERSON-1: the person may have changed during the re-read: nothing is applied
        if (!gate.current()) return;
        if (resolvesIntent(settled))
          store.resolve(appointment.id, ownerRef.current, intent.idempotencyKey);
        const done = doneOf(settled);
        if (done === 'rescheduled') {
          reporter.report({ kind: 'funnel', name: 'appointment_reschedule_confirmed', route });
        } else if (done === 'cancelled') {
          reporter.report({ kind: 'funnel', name: 'appointment_cancel_confirmed', route });
        } else if (done !== undefined) {
          reporter.report({ kind: 'funnel', name: `appointment_${done}_confirmed`, route });
        }
        // the refusal this step heard itself counts like one a read beside it heard, unless the
        // visit was read again after it was asked for
        const newest = readingRef.current === heardIn;
        if (refusal !== undefined && newest) refuse(refusal);
        if (refusedRef.current !== undefined || (hidden && newest)) {
          if (done === undefined) return; // the refusal is on the page and stays
          // a read of the visit still out was asked before this answer: it brings nothing back
          readingRef.current += 1;
          appointmentRef.current = undefined;
          setArea(undefined);
          setTrade(undefined);
          show({
            phase: 'settled',
            appointment: undefined,
            settled: { kind: 'done_not_shown', done },
          });
        } else if (overtaken()) {
          // the visit was read again while the step ran: only a read asked after it says how it
          // stands, and until it answers nothing an earlier one said stays on the page
          if (!live.current) return;
          appointmentRef.current = undefined;
          show({ phase: 'loading' });
          startOver();
        } else if (settled.kind === 'unconfirmed') {
          show({ phase: 'unconfirmed', sendKey: intent.idempotencyKey, appointment, action });
        } else {
          if (
            settled.kind === 'rescheduled' ||
            settled.kind === 'cancelled' ||
            settled.kind === 'en_route' ||
            settled.kind === 'arrived'
          ) {
            appointmentRef.current = settled.appointment;
          }
          show({ phase: 'settled', appointment: current, settled });
        }
      } finally {
        sendingRef.current = false;
      }
    },
    [api, bound, reporter, refuse, show, startOver, store, say, clearNotice],
  );

  // first load: read the appointment; a stored unresolved intent is shown as "not confirmed" and never resent by itself (D7)
  useEffect(() => {
    live.current = true;
    // `live` is shared by every attempt: an earlier attempt's late answer is not this one's
    let mine = true;
    refusedRef.current = undefined;
    readingRef.current += 1;
    const reading = readingRef.current;
    // a refusal heard while this one is out ends it: what it answers later is not shown
    const isLive = (): boolean => mine && live.current && readingRef.current === reading;
    const { correlationId } = createCorrelation();
    void (async () => {
      const answer = await session.withRenewal(
        () => loadAppointment(api, appointmentId, correlationId),
        isExpiredAnswer,
      );
      if (!isLive()) return;
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        const refusal = accountRefusalOf(answer);
        if (refusal !== undefined) {
          refuse(refusal);
          return;
        }
        show(
          state === 'forbidden'
            ? { phase: 'settled', appointment: undefined, settled: { kind: 'forbidden' } }
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      // FIX-TECH-OWNER-BIND: only the signed-in person's stored send is shown or sent; without the
      // server's word on who that is, the screen shows the error and nothing stored
      const owner = await session.withRenewal(() => loadOwner(api, correlationId), isExpiredAnswer);
      if (!isLive()) return;
      if (!owner.ok) {
        const state = classifyFailure(owner.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        const refusal = accountRefusalOf(owner);
        if (refusal !== undefined) refuse(refusal);
        else show({ phase: 'error', state, reference: owner.failure.correlationId });
        return;
      }
      ownerRef.current = owner.data;
      const appointment = answer.data;
      appointmentRef.current = appointment;
      reporter.report({ kind: 'funnel', name: 'appointment_opened', route });
      // FIX-TECH-016 Part 2: a Wave 4 queued tap is deleted here, never sent; nothing is sent on load
      show(loadedDetail(appointment, store, owner.data));
      // the area is the one thing the appointment does not carry: the assignment read states it
      const assignment = await loadAssignment(api, appointment.requestId, correlationId);
      // read through a function: `live` changes while the read is awaited
      if (!isLive()) return;
      const refusal = accountRefusalOf(assignment);
      if (refusal !== undefined) {
        reporter.report({
          kind: 'error',
          name: 'load_failed',
          route,
          state: refusal.state,
          correlationId,
        });
        refuse(refusal);
        return;
      }
      setArea(assignment.ok ? assignment.data.postalCode : null);
      setTrade(assignment.ok ? assignment.data.tradeCode : undefined);
    })();
    return () => {
      mine = false;
      live.current = false;
    };
  }, [api, session, reporter, appointmentId, attempt, show, refuse, store]);

  // the controls that had focus are gone once a state replaces them: focus moves to the new state
  const focusKey = focusKeyOf(detail);
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  // a step closed without sending gives the focus back to the button that opened it
  const openForm = detail.phase === 'ready' ? detail.form : undefined;
  const lastForm = useRef<Form>('none');
  useEffect(() => {
    if (openForm === 'none' && lastForm.current !== 'none') {
      document.querySelector<HTMLElement>(`[data-testid="${lastForm.current}"]`)?.focus();
    }
    lastForm.current = openForm ?? 'none';
  }, [openForm]);

  const begin = useCallback(
    (action: Action, payload: Readonly<Record<string, unknown>>) => {
      const appointment = appointmentRef.current;
      if (appointment === undefined || sendingRef.current) return;
      // FIX-TECH-016 Part 2: a progress tap made while the device says it is offline is refused in
      // place, before anything is stored or sent; nothing is queued (the device's word is a hint)
      const step = startTap(store, appointment.id, ownerRef.current, action, payload, isOnline());
      if (step === 'refused_offline' && isProgress(action)) {
        refusalsRef.current += 1;
        show({ phase: 'refused_offline', appointment, action, seq: refusalsRef.current });
        return;
      }
      if (step === 'unreadable') {
        // the device cannot say whether a step is kept: nothing is begun, and what was entered stays
        say('unchecked');
        return;
      }
      if (step === 'blocked') {
        show({ phase: 'ready', appointment, form: 'none', blocked: true });
        return;
      }
      const intent = store.peek(appointment.id, ownerRef.current);
      if (intent !== undefined) void run(appointment, action, intent);
    },
    [run, say, show, store],
  );

  const handlers: DetailHandlers = {
    openForm: (form) => {
      const appointment = appointmentRef.current;
      // only an appointment whose response allows the action opens its form
      if (appointment === undefined) return;
      if (!appointment.allowed.includes(form === 'reschedule' ? 'RESCHEDULE' : 'CANCEL')) return;
      if (form === 'cancel') {
        openings.close();
        show({ phase: 'ready', appointment, form });
        return;
      }
      const isOpen = openings.open();
      const reading = readingRef.current;
      show({ phase: 'ready', appointment, form, newTime: { kind: 'loading' } });
      void loadNewTime(
        api,
        (read) => session.withRenewal(read, isExpiredAnswer),
        appointment,
        createCorrelation().correlationId,
      ).then((newTime) => {
        if (!live.current) return;
        // an account refusal holds for the visit even when the step that asked was closed meanwhile
        if (newTime.kind === 'refused') {
          if (readingRef.current !== reading) return;
          openings.close();
          refuse({ state: newTime.state, reference: newTime.reference });
          return;
        }
        // only the opening that asked takes the times, never one opened after it
        if (!isOpen()) return;
        setDetail((held) =>
          held.phase === 'ready' &&
          held.form === 'reschedule' &&
          held.newTime?.kind === 'loading' &&
          held.appointment.id === appointment.id
            ? { ...held, newTime }
            : held,
        );
      });
    },
    // a progress tap goes out only when the server's response offers it
    markEnRoute: () => {
      const appointment = appointmentRef.current;
      if (appointment?.allowed.includes('MARK_EN_ROUTE') === true) begin('en_route', {});
    },
    markArrived: () => {
      const appointment = appointmentRef.current;
      if (appointment?.allowed.includes('MARK_ARRIVED') === true) begin('arrived', {});
    },
    closeForm: () => {
      openings.close();
      const appointment = appointmentRef.current;
      if (appointment !== undefined) show({ phase: 'ready', appointment, form: 'none' });
    },
    submitReschedule: (payload) => {
      begin('reschedule', payload);
    },
    submitCancel: (payload) => {
      begin('cancel', payload);
    },
    // "Check with Fixora": the same stored key and body, so the server returns the prior result
    check: () => {
      const appointment = appointmentRef.current;
      const shownKey = detail.phase === 'unconfirmed' ? detail.sendKey : undefined;
      const stored =
        appointment === undefined
          ? undefined
          : stillStored(store.peek(appointment.id, ownerRef.current), shownKey);
      if (appointment !== undefined && stored !== undefined && isAppointmentAction(stored.action)) {
        store.takeBack(stored.ownerId, stored.idempotencyKey);
        void run(appointment, stored.action, stored);
      } else {
        if (appointment !== undefined && shownKey !== undefined && stored === undefined)
          say('elsewhere');
        startOver();
      }
    },
    reload: () => {
      openings.close();
      show({ phase: 'loading' });
      startOver();
    },
  };

  return (
    <>
      {sendNotice}
      <DetailBody
        detail={detail}
        area={area}
        trade={trade}
        handlers={handlers}
        focusRef={focusRef}
      />
    </>
  );
}
