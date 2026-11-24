'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import {
  type ActionIntentStore,
  type ActionKind,
  deviceActionIntentStore,
} from '../lib/action-intents';
import {
  CANCEL_REASONS,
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
import { type AppointmentView, loadAppointment, stateCopy } from '../lib/appointments';
import { useServices } from '../lib/app-context';
import { isOnline } from '../lib/connectivity';
import { mapsLinkFor } from '../lib/maps-link';
import { loadAssignment } from '../lib/offer-actions';
import { ROUTES, briefPath } from '../lib/routes';
import { whenUtc } from '../lib/time';
import { zoneOf } from '../lib/zoned-time';
import { isExpiredAnswer } from '../lib/use-load';
import { WindowText } from './appointments';
import { StateView } from './state-view';

type Action = 'reschedule' | 'cancel' | 'en_route' | 'arrived';
/** A stored intent of an appointment (the store also holds availability and profile intents). */
const isAppointmentAction = (action: ActionKind): action is Action =>
  action === 'reschedule' || action === 'cancel' || action === 'en_route' || action === 'arrived';
type FormAction = 'reschedule' | 'cancel';
type Form = 'none' | FormAction;

/** The two progress taps (FIX-TECH-005): the only actions that queue offline. */
const isProgress = (action: ActionKind): action is 'en_route' | 'arrived' =>
  action === 'en_route' || action === 'arrived';

/** The detail screen's whole state: a function of what the server said, plus what is in flight. */
export type Detail =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | {
      readonly phase: 'ready';
      readonly appointment: AppointmentView;
      readonly form: Form;
      /** Another response for this appointment is still unresolved on this device. */
      readonly blocked?: boolean;
    }
  | {
      readonly phase: 'sending';
      readonly appointment: AppointmentView;
      readonly action: Action;
      /** A stored unsent tap sent by itself on load: no one acted, so it does not take focus. */
      readonly initial?: boolean;
    }
  | {
      readonly phase: 'unconfirmed';
      readonly appointment: AppointmentView;
      readonly action: Action;
      /** Shown from a stored intent on first load: it does not take focus. */
      readonly initial?: boolean;
      /** The device-clock time of a tap made offline, when this one was. */
      readonly queuedAt?: number;
    }
  | {
      /** An offline tap held on this device: NOT sent, NOT confirmed (journey 7). */
      readonly phase: 'queued';
      readonly appointment: AppointmentView;
      readonly action: Action;
      readonly queuedAt: number;
      readonly initial?: boolean;
    }
  | {
      readonly phase: 'settled';
      readonly appointment: AppointmentView | undefined;
      readonly settled: Settled;
      /** Set when the answer is for a tap that was made offline. */
      readonly queuedAt?: number;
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
}: {
  readonly appointment: AppointmentView;
  readonly area: string | null | undefined;
}) {
  const d = appointment.disclosure;
  const mapsHref = mapsLinkFor(d?.address);
  const zone = zoneOf(appointment.timeZone);
  return (
    <section className="profile" aria-labelledby="appointment-heading" data-testid="appointment">
      <h2 id="appointment-heading">Appointment</h2>
      <dl>
        <dt>
          Arrival window (<span data-testid="appointment-zone">{zone.label}</span>)
        </dt>
        <dd>
          <WindowText appointment={appointment} zone={zone} />
        </dd>
        <dt>Status</dt>
        <dd data-testid="appointment-state">{stateCopy(appointment.state)}</dd>
        <dt>Area</dt>
        <dd data-testid="appointment-area">
          {area === undefined ? 'Loading' : (area ?? 'Area not stated')}
        </dd>
        {d?.address === undefined ? null : (
          <>
            <dt>Address</dt>
            <dd data-testid="appointment-address">{d.address}</dd>
          </>
        )}
        {d?.contactName === undefined ? null : (
          <>
            <dt>Contact</dt>
            <dd data-testid="appointment-contact-name">{d.contactName}</dd>
          </>
        )}
        {d?.contactPhone === undefined ? null : (
          <>
            <dt>Phone</dt>
            <dd data-testid="appointment-contact-phone">{d.contactPhone}</dd>
          </>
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
          No address or contact is shown here.
        </p>
      ) : null}
      {zone.local ? null : (
        <p className="notice">Times are in UTC: Fixora did not state this area's time zone.</p>
      )}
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

/** The settled states, each in its own words; a code never gets a reason it does not prove. */
function SettledView({
  settled,
  appointment,
  area,
  handlers,
  queuedAt,
  focusRef,
}: {
  readonly settled: Settled;
  readonly appointment: AppointmentView | undefined;
  readonly area: string | null | undefined;
  readonly handlers: DetailHandlers;
  readonly queuedAt?: number | undefined;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const { reload } = handlers;
  const title = Object.hasOwn(SETTLED_TITLES, settled.kind)
    ? (SETTLED_TITLES[settled.kind] ?? '')
    : '';
  // a tap made offline that the server did not accept: shown for review, for every refusal kind
  const refusedNote =
    queuedAt === undefined ? null : (
      <p data-testid="queued-refused-note">
        This was your tap from {whenUtc(new Date(queuedAt).toISOString())} (this device's clock),
        made while you were offline. It was not merged. Review the appointment below.
      </p>
    );
  switch (settled.kind) {
    case 'en_route':
    case 'arrived':
      return (
        <>
          <Result kind={settled.kind} title={title} focusRef={focusRef}>
            <p>This is the appointment as Fixora now holds it.</p>
            {queuedAt === undefined ? null : (
              <p data-testid="queued-confirmed-note">
                You tapped this while offline, at {whenUtc(new Date(queuedAt).toISOString())} by
                this device's clock. Fixora recorded it when it received it, which may be later.
              </p>
            )}
          </Result>
          <AppointmentCard appointment={settled.appointment} area={area} />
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
            {refusedNote}
            <p>
              <button type="button" onClick={reload}>
                Reload this appointment
              </button>
            </p>
          </Result>
          {shown === undefined ? null : <AppointmentCard appointment={shown} area={area} />}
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
          <AppointmentCard appointment={settled.appointment} area={area} />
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
            {refusedNote}
          </Result>
          {BACK}
        </>
      );
    case 'overlap':
      return (
        <>
          <Result kind="overlap" title={title} focusRef={focusRef}>
            <p>That window overlaps another appointment of yours, so nothing was changed.</p>
            {refusedNote}
          </Result>
          {BACK}
        </>
      );
    case 'window_invalid':
      return (
        <>
          <Result kind="window_invalid" title={title} focusRef={focusRef}>
            <p>
              The server did not accept that window, so nothing was changed. It does not say why
              here.
            </p>
            {refusedNote}
          </Result>
          {BACK}
        </>
      );
    case 'invalid':
      return (
        <>
          <Result kind="invalid" title={title} focusRef={focusRef}>
            <p>Nothing was changed.</p>
            {refusedNote}
          </Result>
          {BACK}
        </>
      );
    case 'forbidden':
      return (
        <>
          <Result kind="forbidden" title={title} focusRef={focusRef}>
            <p>The server did not allow this. Nothing was changed.</p>
            {refusedNote}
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
            {refusedNote}
            <p>
              <button type="button" onClick={reload}>
                Reload this appointment
              </button>
            </p>
          </Result>
          {shown === undefined ? null : <AppointmentCard appointment={shown} area={area} />}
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

/** What the persistent live region says for a state; empty while nothing has changed yet. */
export function announcementOf(detail: Detail): string {
  switch (detail.phase) {
    case 'sending':
      return `Sending your ${verb(detail.action)}. It is not confirmed yet.`;
    case 'unconfirmed':
      return `We could not confirm your ${verb(detail.action)}. It is not final.`;
    case 'queued':
      return `Your ${verb(detail.action)} is queued on this device. It is not sent and not confirmed.`;
    case 'settled':
      return Object.hasOwn(SETTLED_TITLES, detail.settled.kind)
        ? (SETTLED_TITLES[detail.settled.kind] ?? '')
        : '';
    case 'ready':
      return detail.form === 'cancel'
        ? 'Cancel this appointment? Choose a reason.'
        : detail.form === 'reschedule'
          ? 'Propose a new arrival window.'
          : '';
    default:
      return '';
  }
}

/** Whether a state replaced the controls and so should take focus. */
export function takesFocus(detail: Detail): boolean {
  if (detail.phase === 'unconfirmed' || detail.phase === 'queued' || detail.phase === 'sending') {
    return detail.initial !== true;
  }
  return detail.phase === 'settled' || (detail.phase === 'ready' && detail.form !== 'none');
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
  start: 'Enter a real start date and time (UTC).',
  end: 'Enter a real end date and time (UTC).',
  order: 'The end must be after the start.',
});

function RescheduleForm({
  onSubmit,
  onCancel,
  focusRef,
}: {
  readonly onSubmit: (payload: { starts_at: string; ends_at: string }) => void;
  readonly onCancel: () => void;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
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
      <p>
        Enter the times in UTC. Fixora decides whether the window is acceptable; nothing changes
        until it confirms.
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const proposal: WindowProposal = proposeWindow(start, end);
          if (!proposal.ok) setProblem(PROBLEM_TEXT[proposal.problem]);
          else onSubmit(proposal.payload);
        }}
      >
        <p>
          <label htmlFor="new-start">New start (UTC)</label>
          <input
            id="new-start"
            type="datetime-local"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
            }}
            aria-describedby={problem === undefined ? undefined : 'reschedule-problem'}
          />
        </p>
        <p>
          <label htmlFor="new-end">New end (UTC)</label>
          <input
            id="new-end"
            type="datetime-local"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
            }}
            aria-describedby={problem === undefined ? undefined : 'reschedule-problem'}
          />
        </p>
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
        <p>
          <button type="submit" data-testid="send-reschedule">
            Send this window
          </button>{' '}
          <button type="button" onClick={onCancel}>
            Keep the appointment as it is
          </button>
        </p>
      </form>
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
    <section
      className="state"
      data-state="cancel_form"
      role="group"
      aria-labelledby="cancel-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="cancel-heading">Cancel this appointment?</h2>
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
        <p>
          <button type="submit" data-testid="send-cancel">
            Cancel the appointment
          </button>{' '}
          <button type="button" onClick={onCancel}>
            Keep the appointment
          </button>
        </p>
      </form>
    </section>
  );
}

/** The presentational body of the detail screen (static-markup testable). */
export function DetailBody(props: {
  readonly detail: Detail;
  readonly area: string | null | undefined;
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
  handlers,
  focusRef,
}: {
  readonly detail: Detail;
  readonly area: string | null | undefined;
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
        handlers={handlers}
        queuedAt={detail.queuedAt}
        focusRef={focusRef}
      />
    );
  }
  const { appointment } = detail;
  const briefHref = briefPath(appointment.requestId);
  return (
    <>
      {BACK}
      <AppointmentCard appointment={appointment} area={area} />
      {briefHref === undefined ? null : (
        <p>
          <Link href={briefHref} data-testid="open-brief">
            Open the diagnostic brief
          </Link>
        </p>
      )}
      {detail.phase === 'sending' ? (
        <section className="state" data-state="sending" tabIndex={-1} ref={focusRef}>
          <h2>Sending your {verb(detail.action)}</h2>
          <p>It is not confirmed yet. Wait for Fixora to answer.</p>
        </section>
      ) : null}
      {detail.phase === 'queued' ? (
        <section className="state" data-state="queued" tabIndex={-1} ref={focusRef}>
          <h2>Your {verb(detail.action)} is queued on this device</h2>
          <p>
            You tapped this at {whenUtc(new Date(detail.queuedAt).toISOString())} by this device's
            clock, while offline. It has not been sent and it is not confirmed. It is sent when you
            are back online with this screen open, or the next time you open it, and Fixora then
            decides whether it still applies.
          </p>
          <p>
            <button type="button" onClick={handlers.check} data-testid="send-queued">
              Try sending now
            </button>
          </p>
        </section>
      ) : null}
      {detail.phase === 'unconfirmed' ? (
        <section className="state" data-state="unconfirmed" tabIndex={-1} ref={focusRef}>
          <h2>We could not confirm your {verb(detail.action)}</h2>
          {detail.queuedAt === undefined ? null : (
            <p>
              You tapped this while offline, at {whenUtc(new Date(detail.queuedAt).toISOString())}{' '}
              by this device's clock.
            </p>
          )}
          <p>
            It is not final. Fixora may or may not have received it. Check with Fixora to find out;
            this cannot make the change twice.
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
          Another request for this appointment has not been confirmed yet on this device. Reload the
          page to check it.
        </p>
      ) : null}
      {detail.phase === 'ready' && detail.form === 'reschedule' ? (
        <RescheduleForm
          onSubmit={handlers.submitReschedule}
          onCancel={handlers.closeForm}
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
    </>
  );
}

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
    <p data-testid="appointment-actions">
      {appointment.allowed.includes('MARK_EN_ROUTE') ? (
        <button type="button" onClick={handlers.markEnRoute} data-testid="en-route">
          I'm on my way
        </button>
      ) : null}{' '}
      {appointment.allowed.includes('MARK_ARRIVED') ? (
        <button type="button" onClick={handlers.markArrived} data-testid="arrived">
          I've arrived
        </button>
      ) : null}{' '}
      {appointment.allowed.includes('RESCHEDULE') ? (
        <button
          type="button"
          onClick={() => {
            handlers.openForm('reschedule');
          }}
          data-testid="reschedule"
        >
          Reschedule
        </button>
      ) : null}{' '}
      {appointment.allowed.includes('CANCEL') ? (
        <button
          type="button"
          onClick={() => {
            handlers.openForm('cancel');
          }}
          data-testid="cancel"
        >
          Cancel the appointment
        </button>
      ) : null}
    </p>
  );
}

/** The appointment detail: read on load, act only as the server allows, answer through the server. */
export function AppointmentDetailScreen({ appointmentId }: { readonly appointmentId: string }) {
  const { api, session, reporter } = useServices();
  const [detail, setDetail] = useState<Detail>({ phase: 'loading' });
  const [area, setArea] = useState<string | null | undefined>(undefined);
  const [store] = useState<ActionIntentStore>(() => deviceActionIntentStore());
  const live = useRef(true);
  const sendingRef = useRef(false);
  const appointmentRef = useRef<AppointmentView | undefined>(undefined);
  /** The offline tap waiting for the device to come back online, if any. */
  const queuedRef = useRef<{ appointment: AppointmentView; action: Action } | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);
  const route = '/schedule/[appointmentId]';

  const show = useCallback((next: Detail) => {
    if (live.current) setDetail(next);
  }, []);

  /** Sends one stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (appointment: AppointmentView, action: Action, initialSend = false) => {
      const intent = store.get(appointment.id);
      if (intent === undefined || sendingRef.current) return;
      sendingRef.current = true;
      queuedRef.current = undefined;
      // from here the tap is no longer queued: a reload shows it as not confirmed, never as unsent
      store.markSent(appointment.id);
      const queuedAt = intent.offline ? intent.createdAt : undefined;
      show({
        phase: 'sending',
        appointment,
        action,
        ...(initialSend ? { initial: true } : {}),
      });
      try {
        let settled: Settled;
        if (action === 'reschedule') {
          settled = settleReschedule(await sendReschedule(api, session, appointment.id, intent));
        } else if (action === 'cancel') {
          settled = settleCancel(await sendCancel(api, session, appointment.id, intent));
        } else {
          const outcome = await sendProgress(api, session, appointment.id, intent);
          settled = action === 'en_route' ? settleEnRoute(outcome) : settleArrived(outcome);
        }
        let current: AppointmentView | undefined = appointment;
        if (settled.kind === 'reread' || isProgressRefusal(settled)) {
          // a refusal or conflict: the server's state of the appointment decides what is shown, never a guess
          const again = await loadAppointment(
            api,
            appointment.id,
            createCorrelation().correlationId,
          );
          current = again.ok ? again.data : undefined;
          if (current !== undefined) appointmentRef.current = current;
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
          const again = await loadAppointment(
            api,
            settled.appointment.id,
            createCorrelation().correlationId,
          );
          if (again.ok) settled = { kind: settled.kind, appointment: again.data };
        }
        if (resolvesIntent(settled)) store.resolve(appointment.id);
        if (settled.kind === 'rescheduled') {
          appointmentRef.current = settled.appointment;
          reporter.report({ kind: 'funnel', name: 'appointment_reschedule_confirmed', route });
        } else if (settled.kind === 'cancelled') {
          appointmentRef.current = settled.appointment;
          reporter.report({ kind: 'funnel', name: 'appointment_cancel_confirmed', route });
        } else if (settled.kind === 'en_route' || settled.kind === 'arrived') {
          appointmentRef.current = settled.appointment;
          reporter.report({ kind: 'funnel', name: `appointment_${settled.kind}_confirmed`, route });
        }
        if (settled.kind === 'unconfirmed') {
          show({
            phase: 'unconfirmed',
            appointment,
            action,
            ...(queuedAt === undefined ? {} : { queuedAt }),
          });
        } else {
          show({
            phase: 'settled',
            appointment: current,
            settled,
            ...(queuedAt === undefined ? {} : { queuedAt }),
          });
        }
      } finally {
        sendingRef.current = false;
      }
    },
    [api, session, reporter, show, store],
  );

  // first load: read the appointment; a stored unresolved intent is shown as "not confirmed" and never resent by itself (D7)
  useEffect(() => {
    live.current = true;
    const isLive = (): boolean => live.current;
    const { correlationId } = createCorrelation();
    void (async () => {
      const answer = await session.withRenewal(
        () => loadAppointment(api, appointmentId, correlationId),
        isExpiredAnswer,
      );
      if (!live.current) return;
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show(
          state === 'forbidden'
            ? { phase: 'settled', appointment: undefined, settled: { kind: 'forbidden' } }
            : { phase: 'error', state, reference: answer.failure.correlationId },
        );
        return;
      }
      const appointment = answer.data;
      appointmentRef.current = appointment;
      reporter.report({ kind: 'funnel', name: 'appointment_opened', route });
      const stored = store.get(appointment.id);
      if (stored !== undefined && isAppointmentAction(stored.action)) {
        const action = stored.action;
        if (!stored.sent) {
          // an offline tap held on this device: shown as queued, and sent only once the device is online (journey 7)
          queuedRef.current = { appointment, action };
          if (isOnline()) void run(appointment, action, true);
          else
            show({
              phase: 'queued',
              appointment,
              action,
              queuedAt: stored.createdAt,
              initial: true,
            });
        } else {
          show({
            phase: 'unconfirmed',
            appointment,
            action,
            initial: true,
            ...(stored.offline ? { queuedAt: stored.createdAt } : {}),
          });
        }
      } else {
        show({ phase: 'ready', appointment, form: 'none' });
      }
      // the area is the one thing the appointment does not carry: the assignment read states it
      const assignment = await loadAssignment(api, appointment.requestId, correlationId);
      // read through a function: `live` changes while the read is awaited
      if (isLive()) setArea(assignment.ok ? assignment.data.postalCode : null);
    })();
    return () => {
      live.current = false;
    };
  }, [api, session, reporter, appointmentId, attempt, show, store, run]);

  // the device came back online: an offline tap is now sent, and the server decides whether it still applies
  useEffect(() => {
    const onOnline = (): void => {
      const queued = queuedRef.current;
      if (queued !== undefined) void run(queued.appointment, queued.action);
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
    };
  }, [run]);

  // the controls that had focus are gone once a state replaces them: focus moves to the new state
  const focusKey = takesFocus(detail)
    ? `${detail.phase}:${detail.phase === 'settled' ? detail.settled.kind : ''}:${
        detail.phase === 'ready' ? detail.form : ''
      }`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const begin = useCallback(
    (action: Action, payload: Readonly<Record<string, unknown>>) => {
      const appointment = appointmentRef.current;
      if (appointment === undefined || sendingRef.current) return;
      // only the two progress taps queue; the device's word that it is offline is a hint, never proof
      const offline = isProgress(action) && !isOnline();
      const begun = store.begin(appointment.id, action, payload, offline);
      if (begun.kind === 'blocked') {
        show({ phase: 'ready', appointment, form: 'none', blocked: true });
        return;
      }
      if (offline) {
        queuedRef.current = { appointment, action };
        show({ phase: 'queued', appointment, action, queuedAt: begun.intent.createdAt });
        return;
      }
      void run(appointment, action);
    },
    [run, show, store],
  );

  const handlers: DetailHandlers = {
    openForm: (form) => {
      const appointment = appointmentRef.current;
      // only an appointment whose response allows the action opens its form
      if (appointment === undefined) return;
      if (!appointment.allowed.includes(form === 'reschedule' ? 'RESCHEDULE' : 'CANCEL')) return;
      show({ phase: 'ready', appointment, form });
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
      const stored = appointment === undefined ? undefined : store.get(appointment.id);
      if (appointment !== undefined && stored !== undefined && isAppointmentAction(stored.action)) {
        void run(appointment, stored.action);
      } else setAttempt((n) => n + 1);
    },
    reload: () => {
      show({ phase: 'loading' });
      setArea(undefined);
      setAttempt((n) => n + 1);
    },
  };

  return <DetailBody detail={detail} area={area} handlers={handlers} focusRef={focusRef} />;
}
