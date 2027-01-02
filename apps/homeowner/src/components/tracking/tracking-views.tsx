'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';

import { ROUTES } from '../../lib/routes';
import type { ActionRefusalKind } from '../../lib/tracking/action-refusal';
import type { Statement } from '../../lib/tracking/after-action';
import {
  type AppointmentOutcome,
  type AppointmentView as Model,
  type ArrivalWindow,
  canChange,
  isOver,
  isUnderway,
} from '../../lib/tracking/appointment-view';
import {
  CANCEL_CLOSED,
  CANCEL_FREE,
  CANCEL_VISIT_ONLY,
  VISIT_MEANS,
} from '../../lib/tracking/cancel-words';
import type { TechnicianRow } from '../../lib/tracking/technician';
import { useStepFocus, windowLabel } from '../booking/booking-views';
import { TryAgain } from '../try-again';

/**
 * The views of the tracking flow (FIX-HO-009 D2 to D6). The words written here are plain chrome:
 * what the server's state is and is not. Nothing here states a price, an ETA, a position or the name
 * of a person; the technician rows and the windows are the server's own, from the allowlists.
 * Every action is a prop the screen passes only when the server's answer allows it.
 */

const APPOINTMENT_COPY: Readonly<Record<AppointmentOutcome, { title: string; text: string }>> =
  Object.freeze({
    unscheduled: {
      title: 'No appointment time yet',
      text: 'A time has not been set for this appointment.',
    },
    scheduled: { title: 'Your appointment', text: 'Your technician is expected in this window.' },
    enroute: {
      title: 'Your technician is on the way',
      text: 'Your technician marked that they set out. This is not live tracking.',
    },
    arrived: {
      title: 'Your technician has arrived',
      text: 'Your technician marked that they arrived.',
    },
    replaced: {
      title: 'This appointment was replaced',
      text: 'A new time was set. Your request shows it.',
    },
    cancelled: {
      title: 'This appointment was cancelled',
      text: 'Nothing further will happen on it.',
    },
    closed: { title: 'This appointment is closed', text: 'Nothing further will happen on it.' },
    neutral: {
      title: 'We could not show this appointment',
      text: 'Something went wrong while reading it.',
    },
  });

export function TechnicianCard({ rows }: { readonly rows: readonly TechnicianRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section data-testid="technician-card" aria-labelledby="technician-heading">
      <h2 id="technician-heading">Your technician</h2>
      <dl>
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const ACTION_REFUSAL: Readonly<Record<ActionRefusalKind, string>> = Object.freeze({
  limit: "This appointment can't be moved online any more.",
  time: "That time can't be used.",
  state: "This can't be changed right now.",
  unavailable: 'Changes are not available right now.',
  other: "This can't be changed right now.",
});

export function ActionRefusalView({
  kind,
  reference,
  onBack,
}: {
  readonly kind: ActionRefusalKind;
  /** The correlation id of the refused call; shown with the reschedule limit, where support is the way on. */
  readonly reference?: string;
  readonly onBack: () => void;
}) {
  const heading = useStepFocus('refused', true);
  return (
    <section
      role="alert"
      data-testid="action-refused"
      data-kind={kind}
      aria-labelledby="action-refused-heading"
    >
      <h2 id="action-refused-heading" ref={heading} tabIndex={-1}>
        We could not make this change
      </h2>
      <p data-testid="action-refused-text">{ACTION_REFUSAL[kind]} Nothing was changed.</p>
      {kind === 'limit' && reference !== undefined ? (
        <p>
          Support reference: <code data-testid="support-reference">{reference}</code>.{' '}
          <Link href={ROUTES.support}>Contact support</Link>
        </p>
      ) : null}
      <p>
        <button className="secondary" type="button" onClick={onBack} data-testid="action-back">
          Back to your appointment
        </button>
      </p>
    </section>
  );
}

/** The labels of the cancellation reasons the server may list; an unlisted code reads neutrally. */
const REASON_LABEL: Readonly<Record<string, string>> = Object.freeze({
  NO_LONGER_NEEDED: 'I no longer need this',
  FOUND_ANOTHER_PROVIDER: 'I found another provider',
  SCHEDULING_CONFLICT: 'The time no longer works',
  OTHER: 'Another reason',
});
export const reasonLabel = (code: string): string =>
  Object.hasOwn(REASON_LABEL, code) ? (REASON_LABEL[code] ?? 'Another reason') : 'Another reason';

const STATEMENT: Readonly<Record<Statement, string>> = Object.freeze({
  rescheduled: 'Fixora confirmed the new time.',
  cancelled: 'Fixora confirmed the cancellation.',
  time_changed: 'The time of this visit has changed. The time shown here is the current one.',
  visit_changed: 'This visit has changed. This page shows how it stands now.',
  reading: 'Fixora has answered. We are reading your visit again.',
  replaced: 'We are reading your visit again.',
  unclear: 'We could not confirm your change. This page shows how the visit stands now.',
});

/** While what is shown may be out of date, it is not said to be how the visit stands now. */
const STALE_STATEMENT: Readonly<Partial<Record<Statement, string>>> = Object.freeze({
  time_changed: 'The time of this visit has changed.',
  visit_changed: 'This visit has changed.',
  unclear: 'We could not confirm your change.',
});
const statementText = (statement: Statement, stale: boolean): string =>
  (stale ? STALE_STATEMENT[statement] : undefined) ?? STATEMENT[statement];

export type Mode = 'view' | 'reschedule' | 'cancel';

export function AppointmentPanelView({
  model,
  stale,
  mode: requestedMode,
  sending,
  statement,
  onMode,
  onReschedule,
  onCancel,
  onRetry,
  focusOnMount = false,
  onFocusTaken,
  yields = false,
  cancelBelow = false,
}: {
  readonly model: Model;
  readonly stale: boolean;
  readonly mode: Mode;
  readonly sending: boolean;
  /** What the visit read from the server proves of a change the person sent. */
  readonly statement: Statement | undefined;
  readonly onMode: (mode: Mode) => void;
  readonly onReschedule: (w: ArrivalWindow) => void;
  readonly onCancel: (reasonCode: string) => void;
  readonly onRetry: () => void;
  /** True when the panel comes back from a refusal: the heading takes focus on that mount. */
  readonly focusOnMount?: boolean;
  /** Said once that focus was taken, so a later mount does not take it again. */
  readonly onFocusTaken?: () => void;
  /** The person opened the form for the whole request: it has the focus. */
  readonly yields?: boolean;
  /** The page's one "Cancel" below asks what to cancel: this card shows only the form it leads to. */
  readonly cancelBelow?: boolean;
}) {
  const copy = APPOINTMENT_COPY[model.outcome];
  // a poll can move the visit out of a state that can be changed: never strand the person in a form that is gone
  const mode = canChange(model.outcome) ? requestedMode : 'view';
  const heading = useStepFocus(mode, focusOnMount, yields);
  useEffect(() => {
    if (focusOnMount) onFocusTaken?.();
    // the mount only: the focus was taken there or not at all
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const hasReschedule = canChange(model.outcome) && model.allowance.reschedule.length > 0;
  const hasCancel = canChange(model.outcome) && model.allowance.cancel.length > 0;
  return (
    <section
      data-testid="appointment"
      data-outcome={model.outcome}
      aria-labelledby="appointment-heading"
    >
      <h2 id="appointment-heading" ref={heading} tabIndex={-1}>
        {copy.title}
      </h2>
      {/* an empty polite region before any change, so a later message is announced */}
      <p role="status" aria-live="polite" data-testid="appointment-status">
        {sending
          ? 'Sending your change. Please wait.'
          : statement === undefined
            ? ''
            : statementText(statement, stale)}
      </p>
      {model.outcome === 'scheduled' && isOver(model.window) ? (
        // nobody set out by what the server holds: a window that is over is never called expected
        <p data-testid="appointment-text">
          This time has passed, and we have no newer update on your visit. If nobody came,{' '}
          <Link className="in-text" href={ROUTES.support}>
            contact support
          </Link>
          .
        </p>
      ) : (
        <p data-testid="appointment-text">{copy.text}</p>
      )}
      {isUnderway(model.outcome) ? <p data-testid="cancel-closed">{CANCEL_CLOSED}</p> : null}
      {model.window === undefined || model.outcome === 'cancelled' ? null : (
        <p className="when" data-testid="appointment-window">
          {windowLabel(model.window, model.timeZone)}
        </p>
      )}
      {stale ? (
        <p className="notice stale" data-testid="appointment-stale">
          <span id="appointment-stale-text">
            {isUnderway(model.outcome)
              ? "We don't have a recent update on this visit. What is shown is the last we received."
              : 'This may be out of date.'}
          </span>{' '}
          <TryAgain onRetry={onRetry} about="appointment-stale-text" />
        </p>
      ) : null}
      {mode === 'view' ? (
        <p className="actions">
          {hasReschedule ? (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                onMode('reschedule');
              }}
              data-testid="reschedule-open"
            >
              Change the time
            </button>
          ) : null}{' '}
          {hasCancel && !cancelBelow ? (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                onMode('cancel');
              }}
              data-testid="cancel-open"
              aria-describedby="cancel-means"
            >
              Cancel this appointment
            </button>
          ) : null}
        </p>
      ) : null}
      {mode === 'view' && hasCancel && !cancelBelow ? (
        <p id="cancel-means" className="help cancel-means" data-testid="cancel-means">
          {VISIT_MEANS}
        </p>
      ) : null}
      {mode === 'reschedule' && hasReschedule ? (
        <RescheduleForm
          windows={model.allowance.reschedule}
          zone={model.timeZone}
          sending={sending}
          onSend={onReschedule}
          onBack={() => {
            onMode('view');
          }}
        />
      ) : null}
      {mode === 'cancel' && hasCancel ? (
        <CancelForm
          reasons={model.allowance.cancel}
          sending={sending}
          onSend={onCancel}
          onBack={() => {
            onMode('view');
          }}
        />
      ) : null}
    </section>
  );
}

function RescheduleForm({
  windows,
  zone,
  sending,
  onSend,
  onBack,
}: {
  readonly windows: readonly ArrivalWindow[];
  readonly zone: string | undefined;
  readonly sending: boolean;
  readonly onSend: (w: ArrivalWindow) => void;
  readonly onBack: () => void;
}) {
  const name = useId();
  const [picked, setPicked] = useState<number | undefined>(undefined);
  const chosen = picked === undefined ? undefined : windows[picked];
  return (
    <form
      data-testid="reschedule-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending && chosen !== undefined) onSend(chosen);
      }}
    >
      <fieldset>
        <legend>Choose a new time</legend>
        {windows.map((w, index) => (
          <p key={`${w.startsAt}|${w.endsAt}`}>
            <label>
              <input
                type="radio"
                name={name}
                checked={picked === index}
                onChange={() => {
                  setPicked(index);
                }}
                data-testid="reschedule-window"
              />{' '}
              {windowLabel(w, zone)}
            </label>
          </p>
        ))}
      </fieldset>
      <p className="actions">
        <button
          type="submit"
          aria-disabled={sending || chosen === undefined}
          data-testid="reschedule-send"
        >
          {sending ? 'Sending' : 'Ask for this time'}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          onClick={onBack}
          disabled={sending}
          data-testid="reschedule-back"
        >
          Keep the current time
        </button>
      </p>
    </form>
  );
}

interface CancelWords {
  readonly legend: string;
  readonly terms: string;
  readonly keep: string;
  readonly send: string;
}

const VISIT_WORDS: CancelWords = Object.freeze({
  legend: 'Why are you cancelling this appointment?',
  terms: `${CANCEL_FREE} ${CANCEL_VISIT_ONLY}`,
  keep: 'Keep the appointment',
  send: 'Confirm cancellation',
});

export function CancelForm({
  words = VISIT_WORDS,
  reasons,
  sending,
  onSend,
  onBack,
}: {
  /** What is cancelled, in words; the visit when absent. */
  readonly words?: CancelWords;
  readonly reasons: readonly string[];
  readonly sending: boolean;
  readonly onSend: (reasonCode: string) => void;
  readonly onBack: () => void;
}) {
  const name = useId();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  return (
    <form
      data-testid="cancel-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending && picked !== undefined) onSend(picked);
      }}
    >
      <fieldset>
        <legend>{words.legend}</legend>
        <p data-testid="cancel-terms">{words.terms}</p>
        {reasons.map((code) => (
          <p key={code}>
            <label>
              <input
                type="radio"
                name={name}
                checked={picked === code}
                onChange={() => {
                  setPicked(code);
                }}
                data-testid="cancel-reason"
              />{' '}
              {reasonLabel(code)}
            </label>
          </p>
        ))}
      </fieldset>
      <p className="actions">
        <button
          type="submit"
          aria-disabled={sending || picked === undefined}
          data-testid="cancel-send"
        >
          {sending ? 'Sending' : words.send}
        </button>{' '}
        <button
          className="secondary"
          type="button"
          onClick={onBack}
          disabled={sending}
          data-testid="cancel-back"
        >
          {words.keep}
        </button>
      </p>
    </form>
  );
}
