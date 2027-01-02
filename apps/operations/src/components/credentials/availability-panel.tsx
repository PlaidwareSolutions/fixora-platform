'use client';

import { When, instantOfLocal, localTimeProblem, ownZone, whenText } from '@fixora/staff-shell';
import { type FocusEvent, useLayoutEffect, useRef, useState } from 'react';

import {
  MAX_WINDOWS,
  type Window,
  pastOf,
  planWindows,
  readWindowChanges,
  switchWindow,
  windowOf,
} from '../../lib/credentials/availability';
import { overrideAvailability } from '../../lib/credentials/credential-api';
import { AVAILABILITY_OVERRIDE_PERMISSION } from '../../lib/credentials/permissions';
import {
  type AvailabilityData,
  type WorkbenchData,
  useAvailability,
} from '../../lib/credentials/use-credential-data';
import { TECHNICIAN_AVAILABILITY_REASONS } from '../../lib/reason-codes';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { useNow } from '../../lib/use-now';
import { CheckedField } from '../checked-field';
import { ReasonSelect } from '../reason-select';
import { CredentialNotice } from './credential-notice';
import { Decision, type DecisionContext, ONBOARDING_REPORTS } from './decision-forms';
import { Loading } from '../blocks';

/**
 * When a technician can work (FIX-OPSW-007 AC-1; the last staff leg of the runbook). The technician
 * sets it in the technician app (OD-W4-11 A); staff read it here, and change it only when the
 * technician cannot. The change replaces the complete list at the version it was read at. Every time
 * is in the zone of the staff member's own computer, shown and typed, with the zone beside it.
 */
const span = (window: Window): string =>
  `${whenText(window.starts_at)} to ${whenText(window.ends_at)}`;

function Span({ window }: { readonly window: Window }) {
  return (
    <>
      <When iso={window.starts_at} /> to <When iso={window.ends_at} />
    </>
  );
}

const PAST_WARNING = {
  over: 'This time is already over.',
  started: 'The start of this time is in the past.',
} as const;

/** What the list says beside a time that is added here; it follows the clock. */
const PAST_NOTE = { over: ' (already over)', started: ' (the start is past)' } as const;

const START_FIELD = 'availability-start';
/** One id for one time, however the server or this screen wrote its two instants. */
const boxId = (window: Window): string =>
  `availability-time-${String(Date.parse(window.starts_at))}-${String(Date.parse(window.ends_at))}`;

function ChangeAvailability({
  context,
  technicianId,
  data,
}: {
  readonly context: DecisionContext;
  readonly technicianId: string;
  readonly data: AvailabilityData;
}) {
  const { deps, scope } = context;
  const [text, setText] = useDraft(`${scope}:availability-changes`);
  const [start, setStart] = useDraft(`${scope}:availability-start`);
  const [end, setEnd] = useDraft(`${scope}:availability-end`);
  const [reasonCode, setReasonCode] = useDraft(`${scope}:availability-reason`);
  const reason = TECHNICIAN_AVAILABILITY_REASONS.find((o) => o.code === reasonCode);
  const { version, windows: held } = data;
  const changes = readWindowChanges(text);
  const plan = planWindows(held, changes);
  const typed = windowOf(start, end);
  const typing = start !== '' || end !== '';
  const changed = plan.added.length > 0 || plan.removed.length > 0;
  const tooMany = plan.next.length > MAX_WINDOWS;
  const [now, readClock] = useNow();
  // a date field gives a value after every key (the year 2089 is 0002 first), so a time is judged only
  // as it stood when the person last left a field
  const both = `${start}/${end}`;
  const [left, setLeft] = useState<string | undefined>(both);
  const leaveField = (event: FocusEvent): void => {
    // the window lost the focus and the field did not: the person may still be typing
    if (document.activeElement === event.target) return;
    readClock();
    setLeft(both);
  };
  // typing takes the judgement back, also when it passes through the very time that was judged
  const typeInto =
    (set: (value: string) => void) =>
    (value: string): void => {
      setLeft(undefined);
      set(value);
    };
  const past = typed === undefined || left !== both ? undefined : pastOf(typed, now);
  const over = plan.added.filter((window) => pastOf(window, now) === 'over');
  const noteOf = (window: Window): string => {
    const at = plan.added.includes(window) ? pastOf(window, now) : undefined;
    return at === undefined ? '' : PAST_NOTE[at];
  };
  const keep = (window: Window, on: boolean): void => {
    setText(switchWindow(changes, held, window, on));
  };
  // adding a time switches the pressed button off, and taking out one that was only added removes its
  // checkbox: without this the focus falls to the top of the document (WCAG 2.4.3)
  const focusNext = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (focusNext.current === undefined) return;
    const target = document.getElementById(focusNext.current);
    focusNext.current = undefined;
    target?.focus();
  });
  const listed = [...plan.next, ...plan.removed].sort(
    (a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at),
  );
  return (
    <Decision
      key={version}
      context={context}
      id="availability"
      reportAs="override_availability"
      reports={ONBOARDING_REPORTS}
      title="Change when the technician can work"
      statement={`This replaces the technician’s complete list of times. ${plan.added.length === 0 ? '' : `Added: ${plan.added.map(span).join('; ')}. `}${plan.removed.length === 0 ? '' : `Taken away: ${plan.removed.map(span).join('; ')}. `}${over.length === 0 ? '' : `Already over: ${over.map(span).join('; ')}. `}The list then has ${String(plan.next.length)}. ${plan.next.length === 0 ? 'With no time in the list, the technician is offered no job. ' : ''}It assigns no job and changes no visit. ${reason === undefined ? '' : `Reason: ${reason.label}. `}The change is recorded with your account, the times before and after, and the reason.`}
      // a time that is typed but not in the list would be lost without a word
      valid={changed && !tooMany && !typing && reason !== undefined}
      onReview={readClock}
      send={() => overrideAvailability(deps, scope, technicianId, version, plan.next, reasonCode)}
      done={() => {
        setText('');
        setReasonCode('');
        return 'The times are changed.';
      }}
    >
      <p className="hint">
        The technician sets these times in the technician app. Change them here only when the
        technician cannot.
      </p>
      {listed.length === 0 ? null : (
        <ul className="picks wide" aria-label="Times the technician can work">
          {listed.map((window) => (
            <li key={`${window.starts_at}/${window.ends_at}`}>
              <label>
                <input
                  id={boxId(window)}
                  type="checkbox"
                  checked={!plan.removed.includes(window)}
                  onChange={(event) => {
                    if (plan.added.includes(window)) focusNext.current = START_FIELD;
                    keep(window, event.target.checked);
                  }}
                />{' '}
                <Span window={window} />
                {noteOf(window)}
              </label>
            </li>
          ))}
        </ul>
      )}
      {tooMany ? <p className="field-error">The list holds at most {MAX_WINDOWS} times.</p> : null}
      <div className="fields wide" onBlur={leaveField}>
        <CheckedField
          id={START_FIELD}
          type="datetime-local"
          label="New time: start (your time)"
          value={start}
          invalid={start !== '' && instantOfLocal(start) === undefined}
          error={localTimeProblem(start, 'Enter a full date and time.')}
          onChange={typeInto(setStart)}
        />
        <CheckedField
          id="availability-end"
          type="datetime-local"
          label="New time: end (your time)"
          value={end}
          invalid={start !== '' && end !== '' && typed === undefined}
          error={localTimeProblem(
            end,
            instantOfLocal(start) === undefined
              ? 'The start is not a time that can be used.'
              : 'The end must be after the start.',
          )}
          hint={`These are times of your computer (${ownZone()}). The technician app shows them in the time zone of the technician's own device, which may be another one. Add the time to the list, or empty both fields, before you confirm.`}
          onChange={typeInto(setEnd)}
        />
      </div>
      <button
        type="button"
        className="secondary fit"
        disabled={typed === undefined}
        onClick={() => {
          if (typed === undefined) return;
          focusNext.current = boxId(typed);
          keep(typed, true);
          setStart('');
          setEnd('');
        }}
      >
        Add the time to the list
      </button>
      {/* Always there, so that a screen reader says the text once, when it appears. Below the button:
          leaving a field by pressing the button must not move the button away from the pointer. */}
      <p role="status" className="hint wide" data-testid="availability-past">
        {past === undefined ? null : PAST_WARNING[past]}
      </p>
      <ReasonSelect
        id="availability-reason"
        value={reasonCode}
        options={TECHNICIAN_AVAILABILITY_REASONS}
        onChange={setReasonCode}
        hint="Choose why you change the times and the technician does not. The reason is kept with the change, with your account."
      />
    </Decision>
  );
}

function Availability({
  context,
  technicianId,
  record,
}: {
  readonly context: DecisionContext;
  readonly technicianId: string;
  readonly record: WorkbenchData;
}) {
  const { state, refresh, busy } = useAvailability(technicianId, record);
  const shell = useShell();
  const mayChange = (shell.permissions ?? []).includes(AVAILABILITY_OVERRIDE_PERMISSION);
  if (state.phase === 'loading') return <Loading>Reading the times.</Loading>;
  if (state.phase === 'failed') return <CredentialNotice refusal={state.refusal} reads="unsaid" />;
  const { windows } = state.data;
  // a list older than the technician just read is on its way out: no change may start from it
  // (after a failed read none is on its way: the panel is switched off, and nobody waits for it)
  const behind =
    busy || (state.stale === undefined && state.data.version < record.technician.version);
  return (
    <ShellContext.Provider
      value={{
        ...shell,
        staleLists: shell.staleLists === true || state.stale !== undefined,
        readingAgain: shell.readingAgain === true || behind,
      }}
    >
      {state.stale === undefined ? null : <CredentialNotice refusal={state.stale} reads="unsaid" />}
      {windows.length === 0 ? (
        <p className="nothing-yet" data-testid="availability-none">
          No time is set, so the technician is offered no job.
        </p>
      ) : (
        <ul className="plain-rows" aria-label="Times set now" data-testid="availability-now">
          {windows.map((window) => (
            <li key={`${window.starts_at}/${window.ends_at}`}>
              <Span window={window} />
            </li>
          ))}
        </ul>
      )}
      {mayChange ? (
        <ChangeAvailability
          context={{
            ...context,
            onRefetch: () => {
              context.onRefetch();
              refresh();
            },
          }}
          technicianId={technicianId}
          data={state.data}
        />
      ) : null}
    </ShellContext.Provider>
  );
}

export function AvailabilityPanel(props: {
  readonly context: DecisionContext;
  readonly technicianId: string;
  readonly record: WorkbenchData;
}) {
  return (
    <section
      className="card single"
      aria-labelledby="availability-section-title"
      data-section="availability"
    >
      <h2 id="availability-section-title">When the technician can work</h2>
      <Availability {...props} />
    </section>
  );
}
