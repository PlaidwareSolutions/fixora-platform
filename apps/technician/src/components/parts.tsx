'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { isRequestId } from '../lib/brief';
import { isOnline } from '../lib/connectivity';
import { findWorkOrder } from '../lib/findings';
import {
  type PartBody,
  type PartIntent,
  type PartIntentStore,
  devicePartIntentStore,
} from '../lib/part-intents';
import {
  type NamedField,
  type PartSettled,
  type PartView,
  type PartsView,
  type QuantityProblem,
  MAX_DESCRIPTION,
  MAX_DETAIL,
  correctedIds,
  detailProblem,
  detailValue,
  isRefusal,
  loadParts,
  readQuantity,
  resolvesPart,
  sendPart,
  settlePart,
} from '../lib/parts';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import { ROUTES, scopeChangePath, scopePath } from '../lib/routes';
import { type TextProblem, textProblem } from '../lib/text-bound';
import { whenUtc } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import { StateView } from './state-view';

/**
 * The parts screen (FIX-TECH-011). "Parts recorded on this job" lists every part as the server holds
 * it, superseded ones included and marked only by the server's own link (invariant 6: a correction is
 * a new entry, never an edit); the form is offered exactly when the server says a part may be
 * recorded (`can_record_part`) and "Correct this part" exactly on the parts it lists as correctable,
 * only while the form is empty (it fills the form; it never replaces typed words). Every answer is
 * the server's; the words being typed are kept on every refusal and every unknown outcome; nothing is
 * sent while the device says it is offline and nothing is kept to send later (OD-W5-12 option A).
 * No money field exists anywhere on the screen (OD-W5-04).
 */

/** The part being written and the part it corrects, if any. In memory only. */
export interface Draft {
  readonly description: string;
  readonly quantity: string;
  readonly manufacturer: string;
  readonly modelNumber: string;
  readonly serialNumber: string;
  readonly correcting: string | null;
}
export const EMPTY_DRAFT: Draft = Object.freeze({
  description: '',
  quantity: '',
  manufacturer: '',
  modelNumber: '',
  serialNumber: '',
  correcting: null,
});

/** Nothing typed in any field: only then may a tap fill the form (rule 5: typed words are never replaced). */
export const isEmptyDraft = (draft: Draft): boolean =>
  [
    draft.description,
    draft.quantity,
    draft.manufacturer,
    draft.modelNumber,
    draft.serialNumber,
  ].every((t) => t.trim() === '');

/** The problems of the form found before any send, one per field at most. */
export interface Problems {
  readonly description?: TextProblem;
  readonly quantity?: QuantityProblem;
  readonly manufacturer?: 'too_long';
  readonly modelNumber?: 'too_long';
  readonly serialNumber?: 'too_long';
}
const NO_PROBLEMS: Problems = Object.freeze({});
export const hasProblems = (p: Problems): boolean => Object.keys(p).length > 0;

/** The form's own checks, by the server's count and bounds, before anything is stored or sent. */
export function problemsOf(draft: Draft): Problems {
  const description = textProblem(draft.description, MAX_DESCRIPTION);
  const quantity = readQuantity(draft.quantity);
  const manufacturer = detailProblem(draft.manufacturer);
  const modelNumber = detailProblem(draft.modelNumber);
  const serialNumber = detailProblem(draft.serialNumber);
  return Object.freeze({
    ...(description === undefined ? {} : { description }),
    ...('problem' in quantity ? { quantity: quantity.problem } : {}),
    ...(manufacturer === undefined ? {} : { manufacturer }),
    ...(modelNumber === undefined ? {} : { modelNumber }),
    ...(serialNumber === undefined ? {} : { serialNumber }),
  });
}

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The parts read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: PartsView };

/** The device said it was offline at the tap: nothing was stored or sent (never queued). */
export type Settled = PartSettled | { readonly kind: 'offline' };

export type Outcome =
  | { readonly kind: 'sending' }
  /** A stored send whose answer is not known (or that Fixora said it could not take). */
  | {
      readonly kind: 'pending';
      readonly intent: PartIntent;
      /** Fixora answered that it could not take it now: a definite "not saved". */
      readonly notTaken?: boolean;
      /** An answer this app does not know: the support reference. */
      readonly reference?: string;
      /** Found on load: it does not take focus. */
      readonly initial?: boolean;
    }
  | { readonly kind: 'settled'; readonly settled: Settled };

export interface PartsHandlers {
  readonly edit: (draft: Draft) => void;
  readonly save: () => void;
  readonly check: () => void;
  readonly forget: () => void;
  readonly reload: () => void;
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** A refusal says what THIS request did (nothing); the job is read again and shown as Fixora holds it. */
export const SETTLED_TITLES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  saved: 'Part recorded. Fixora confirmed it.',
  forbidden: 'Fixora did not let you record this part',
  not_now: 'Parts cannot be recorded on this job right now',
  correction_stale: 'The part you were correcting has already been corrected',
  changed: 'The job changed, so this request saved nothing',
  invalid: 'Fixora did not accept this part as written',
  key_reused: 'This request saved nothing',
  not_delivered: 'Fixora could not take this part right now',
  unconfirmed: 'We could not confirm whether this part was recorded',
  refused: 'Fixora did not take this request',
  failed: 'We could not confirm whether this part was recorded',
  offline: 'You are offline, so nothing was sent',
});

export const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  saved: 'It is listed under Parts recorded on this job as Fixora holds it.',
  forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  not_now:
    'Nothing was saved. Your words are kept below so you do not lose them. The scope screen shows where the job stands.',
  correction_stale:
    'Nothing was saved. The parts are shown again as Fixora holds them; your words are kept below.',
  changed:
    'Nothing was saved by this request. The parts are shown again as Fixora holds them; your words are kept below. If your part is not listed, record it again.',
  invalid: 'Nothing was saved. Your words are kept below.',
  key_reused:
    'Nothing was saved by this request. The parts are shown again as Fixora holds them; your words are kept below. If your part is not listed, record it again.',
  not_delivered: 'It was not saved. Try again in a moment; your words are kept.',
  unconfirmed:
    'It may or may not have been saved. Checking with Fixora sends the same part again and cannot record it twice.',
  refused:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  failed:
    'It may or may not have been saved. Checking with Fixora sends the same part again and cannot record it twice.',
  offline:
    'Nothing was kept to send later. Your words are kept on this page; record the part once you are connected.',
});

/** The fields a 400 named, in plain words. */
const FIELD_WORDS: Readonly<Record<NamedField, string>> = Object.freeze({
  description: 'the part (what was used)',
  quantity: 'the quantity',
  installed_at: 'the time it was recorded',
  manufacturer: 'the maker',
  model_number: 'the model number',
  serial_number: 'the serial number',
  supersedes_installed_part_id: 'the part you were correcting',
});

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') return 'Recording the part. It is not recorded yet.';
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    return outcome.notTaken === true
      ? 'Fixora could not take this part right now. It was not saved.'
      : 'We could not confirm whether this part was recorded. It may or may not have been saved.';
  }
  return SETTLED_TITLES[outcome.settled.kind];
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
      className="profile"
      data-part-state={kind}
      data-testid="part-result"
      aria-labelledby="part-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="part-result-heading">{title}</h2>
      {children}
    </section>
  );
}

function SentPart({ body }: { readonly body: PartBody }) {
  return (
    <>
      <p>You sent:</p>
      <blockquote className="part-text" data-testid="part-sent-text">
        {body.description}
      </blockquote>
      <p className="notice">Quantity {String(body.quantity)}</p>
    </>
  );
}

function OutcomeView({
  outcome,
  handlers,
  focusRef,
}: {
  readonly outcome: Outcome;
  readonly handlers: PartsHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (outcome.kind === 'sending') {
    return (
      <Result kind="sending" title="Recording the part" focusRef={focusRef}>
        <p>It is not recorded yet.</p>
      </Result>
    );
  }
  if (outcome.kind === 'pending') {
    const notTaken = outcome.notTaken === true;
    const kind: Settled['kind'] = notTaken
      ? 'not_delivered'
      : outcome.reference === undefined
        ? 'unconfirmed'
        : 'failed';
    return (
      <Result kind={kind} title={SETTLED_TITLES[kind]} focusRef={focusRef}>
        <p>{SETTLED_BODIES[kind]}</p>
        <SentPart body={outcome.intent.body} />
        {outcome.reference === undefined ? null : (
          <p>
            Support reference: <code data-testid="support-reference">{outcome.reference}</code>
          </p>
        )}
        <p>
          <button type="button" onClick={handlers.check} data-testid="part-check">
            {notTaken ? 'Try again' : 'Check with Fixora'}
          </button>{' '}
          <button type="button" onClick={handlers.forget} data-testid="part-forget">
            Forget it on this device
          </button>
        </p>
        <p className="notice">
          Forgetting it removes it from this device only. If Fixora already took it, it stays
          recorded.
        </p>
      </Result>
    );
  }
  const { settled } = outcome;
  return (
    <Result kind={settled.kind} title={SETTLED_TITLES[settled.kind]} focusRef={focusRef}>
      <p>{SETTLED_BODIES[settled.kind]}</p>
      {settled.kind === 'invalid' && settled.fields.length > 0 ? (
        <p data-testid="part-invalid-fields">
          Fixora named what it did not accept:{' '}
          {settled.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
        </p>
      ) : null}
    </Result>
  );
}

function Detail({ label, value }: { readonly label: string; readonly value: string | null }) {
  if (value === null) return null;
  return (
    <p className="notice">
      {label}: <span className="part-text">{value}</span>
    </p>
  );
}

function PartItem({
  part,
  corrected,
  correctable,
  onCorrect,
}: {
  readonly part: PartView;
  readonly corrected: boolean;
  readonly correctable: boolean;
  readonly onCorrect: () => void;
}) {
  return (
    <li data-testid="part" data-corrected={corrected ? 'yes' : 'no'}>
      <p className="part-text" data-testid="part-text">
        {part.description}
      </p>
      <p className="notice" data-testid="part-item-quantity">
        Quantity {String(part.quantity)}
      </p>
      <Detail label="Maker" value={part.manufacturer} />
      <Detail label="Model number" value={part.modelNumber} />
      <Detail label="Serial number" value={part.serialNumber} />
      <p className="notice">
        Recorded as installed <time dateTime={part.installedAt}>{whenUtc(part.installedAt)}</time>
      </p>
      {part.corrects === null ? null : (
        <p className="notice" data-testid="part-corrects">
          This corrects an earlier entry.
        </p>
      )}
      {corrected ? (
        <p data-testid="part-corrected">
          <strong>Corrected by a later entry.</strong>
        </p>
      ) : null}
      {correctable ? (
        <p>
          <button type="button" onClick={onCorrect} data-testid="correct-part">
            Correct this part
          </button>
        </p>
      ) : null}
    </li>
  );
}

const QUANTITY_WORDS: Readonly<Record<QuantityProblem, string>> = Object.freeze({
  missing: 'Write how many were used before recording the part.',
  not_whole: 'Write the quantity as a whole number, 1 or more.',
  too_large: 'The quantity is larger than Fixora can record.',
});

function Field({
  id,
  label,
  help,
  value,
  problem,
  multiline = false,
  numeric = false,
  inputRef,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly help: string;
  readonly value: string;
  readonly problem: string | undefined;
  readonly multiline?: boolean;
  readonly numeric?: boolean;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
  readonly onChange: (value: string) => void;
}) {
  const described = problem === undefined ? `${id}-help` : `${id}-help ${id}-problem`;
  const common = {
    id,
    'data-testid': id,
    value,
    'aria-describedby': described,
    'aria-invalid': problem === undefined ? undefined : true,
    ref: inputRef,
  } as const;
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <p id={`${id}-help`} className="notice">
        {help}
      </p>
      {multiline ? (
        <textarea
          {...common}
          rows={4}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <input
          {...common}
          type="text"
          {...(numeric ? { inputMode: 'numeric' as const } : {})}
          autoComplete="off"
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {problem === undefined ? null : (
        <p id={`${id}-problem`} className="notice" data-testid={`${id}-problem`}>
          {problem}
        </p>
      )}
    </>
  );
}

function PartForm({
  draft,
  view,
  handlers,
  problems,
  inputRef,
}: {
  readonly draft: Draft;
  readonly view: PartsView;
  readonly handlers: PartsHandlers;
  readonly problems: Problems;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
}) {
  const correcting =
    draft.correcting === null ? undefined : view.parts.find((p) => p.id === draft.correcting);
  const set = (patch: Partial<Draft>) => {
    handlers.edit({ ...draft, ...patch });
  };
  const tooLong = `Shorten it to ${String(MAX_DETAIL)} characters or fewer before recording.`;
  return (
    <form
      data-testid="part-form"
      aria-labelledby="part-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.save();
      }}
    >
      <h3 id="part-form-heading">
        {correcting === undefined ? 'Record a part' : 'Correct a part'}
      </h3>
      {correcting === undefined ? null : (
        <p data-testid="part-correcting">
          You are correcting an earlier entry. Fixora keeps the earlier entry in the history, marked
          as corrected; your correction is recorded as a new entry.{' '}
          <button
            type="button"
            onClick={() => {
              set({ correcting: null });
            }}
            data-testid="part-correct-cancel"
          >
            Record a new part instead
          </button>
        </p>
      )}
      <Field
        id="part-description"
        label="Part used"
        help={`What you installed, in your own words. Up to ${String(MAX_DESCRIPTION)} characters. Words not recorded are lost if you leave this page.`}
        value={draft.description}
        multiline
        problem={
          problems.description === undefined
            ? undefined
            : problems.description === 'empty'
              ? 'Write what part was used before recording it.'
              : `The part is longer than ${String(MAX_DESCRIPTION)} characters. Shorten it before recording.`
        }
        inputRef={inputRef}
        onChange={(description) => {
          set({ description });
        }}
      />
      <Field
        id="part-quantity"
        label="Quantity"
        help="How many were installed, as a whole number."
        value={draft.quantity}
        numeric
        problem={problems.quantity === undefined ? undefined : QUANTITY_WORDS[problems.quantity]}
        onChange={(quantity) => {
          set({ quantity });
        }}
      />
      <fieldset>
        <legend>Optional details</legend>
        <Field
          id="part-manufacturer"
          label="Maker"
          help={`Optional. Up to ${String(MAX_DETAIL)} characters.`}
          value={draft.manufacturer}
          problem={problems.manufacturer === undefined ? undefined : tooLong}
          onChange={(manufacturer) => {
            set({ manufacturer });
          }}
        />
        <Field
          id="part-model"
          label="Model number"
          help={`Optional. Up to ${String(MAX_DETAIL)} characters.`}
          value={draft.modelNumber}
          problem={problems.modelNumber === undefined ? undefined : tooLong}
          onChange={(modelNumber) => {
            set({ modelNumber });
          }}
        />
        <Field
          id="part-serial"
          label="Serial number"
          help={`Optional. Up to ${String(MAX_DETAIL)} characters.`}
          value={draft.serialNumber}
          problem={problems.serialNumber === undefined ? undefined : tooLong}
          onChange={(serialNumber) => {
            set({ serialNumber });
          }}
        />
      </fieldset>
      <p className="notice">Fixora records the part as installed at the time you record it.</p>
      <p>
        <button type="submit" data-testid="record-part">
          {correcting === undefined ? 'Record the part' : 'Record the correction'}
        </button>
      </p>
    </form>
  );
}

/** Words the person typed that were not recorded, kept visible where no form is offered. */
function UnsavedPart({ draft }: { readonly draft: Draft }) {
  if (isEmptyDraft(draft)) return null;
  return (
    <section aria-labelledby="part-unsaved-heading" data-testid="part-unsaved">
      <h3 id="part-unsaved-heading">Your part that was not recorded</h3>
      <p className="notice">It is kept on this page only, so you can copy it.</p>
      <blockquote className="part-text" data-testid="part-unsaved-text">
        {[
          draft.description,
          draft.quantity,
          draft.manufacturer,
          draft.modelNumber,
          draft.serialNumber,
        ]
          .filter((t) => t.trim() !== '')
          .join('\n')}
      </blockquote>
    </section>
  );
}

/** The parts of the job and the form, from the server's read. */
export function PartsRegion({
  view,
  draft,
  outcome,
  handlers,
  problems = NO_PROBLEMS,
  inputRef,
  refreshing = false,
}: {
  readonly view: PartsView;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: PartsHandlers;
  readonly problems?: Problems;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
  /** A re-read after an answer is in flight; no action is offered from the old view. */
  readonly refreshing?: boolean;
}) {
  const corrected = correctedIds(view.parts);
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending' || refreshing;
  // rule 5: a tap that fills the form is offered only while nothing is typed in it
  const offerCorrect = !busy && isEmptyDraft(draft);
  return (
    <section className="profile" aria-labelledby="parts-heading" data-testid="parts">
      <h2 id="parts-heading">Parts recorded on this job</h2>
      {view.parts.length === 0 ? (
        <p data-testid="parts-empty">No parts are recorded on this job.</p>
      ) : (
        <ul className="plain" data-testid="parts-list">
          {view.parts.map((part) => (
            <PartItem
              key={part.id}
              part={part}
              corrected={corrected.has(part.id)}
              correctable={offerCorrect && view.correctable.includes(part.id)}
              onCorrect={() => {
                handlers.edit({
                  description: part.description,
                  quantity: String(part.quantity),
                  manufacturer: part.manufacturer ?? '',
                  modelNumber: part.modelNumber ?? '',
                  serialNumber: part.serialNumber ?? '',
                  correcting: part.id,
                });
              }}
            />
          ))}
        </ul>
      )}
      {busy ? null : view.canRecord ? (
        <PartForm
          draft={draft}
          view={view}
          handlers={handlers}
          problems={problems}
          inputRef={inputRef}
        />
      ) : (
        <>
          <p data-testid="parts-closed">
            Fixora does not offer recording a part on this job right now. Parts are recorded while
            work on the job is in progress; the scope screen shows where the job stands.
          </p>
          <UnsavedPart draft={draft} />
        </>
      )}
    </section>
  );
}

/** The links to the neighbouring screens; drawn only when no send or re-read is in flight. */
function Neighbours({ requestId }: { readonly requestId: string }) {
  const scope = scopePath(requestId);
  const changes = scopeChangePath(requestId);
  return (
    <nav aria-label="This job" data-testid="parts-links">
      {scope === undefined ? null : (
        <p>
          <Link href={scope} data-testid="parts-scope-link">
            The scope of this job
          </Link>
        </p>
      )}
      {changes === undefined ? null : (
        <p>
          <Link href={changes} data-testid="parts-scope-change-link">
            Changes to this scope
          </Link>
        </p>
      )}
      <p>
        <Link href={ROUTES.jobs} data-testid="back-to-jobs">
          Back to My jobs
        </Link>
      </p>
    </nav>
  );
}

/** The presentational body (static-markup testable). */
export function PartsBody({
  screen,
  draft,
  outcome,
  handlers,
  requestId,
  problems = NO_PROBLEMS,
  focusRef,
  inputRef,
  refreshing = false,
  rereadFailed = false,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: PartsHandlers;
  readonly requestId: string;
  readonly problems?: Problems;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement & HTMLInputElement> | undefined;
  readonly refreshing?: boolean;
  /** A background re-read failed: the last view is kept with a small notice (rule 6). */
  readonly rereadFailed?: boolean;
}) {
  const busy = outcome?.kind === 'sending' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="parts-refresh">
        Read the parts again
      </button>
    </p>
  );
  const result =
    outcome === undefined ? null : (
      <OutcomeView outcome={outcome} handlers={handlers} focusRef={focusRef} />
    );
  let content: ReactNode;
  switch (screen.phase) {
    case 'loading':
      content = <StateView state="loading" />;
      break;
    case 'error':
      content = (
        <>
          {result}
          <StateView
            state={screen.state}
            reference={screen.reference}
            onRetry={handlers.reload}
            alwaysRetry
          />
          <UnsavedPart draft={draft} />
        </>
      );
      break;
    case 'absent':
    case 'refused':
    case 'unreadable':
      content = (
        <>
          {result}
          <section
            className="profile"
            data-testid={`parts-${screen.phase}`}
            aria-labelledby="parts-closed-heading"
          >
            <h2 id="parts-closed-heading">
              {screen.phase === 'unreadable'
                ? 'The parts could not be shown'
                : 'The parts of this job are not available to you'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you, so no part can be recorded here. My jobs shows the jobs Fixora holds for you.'
                : screen.phase === 'refused'
                  ? 'Fixora is not showing the parts of this job to you. My jobs shows the jobs Fixora holds for you.'
                  : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
            </p>
            {reread}
          </section>
          <UnsavedPart draft={draft} />
        </>
      );
      break;
    case 'ready':
      content = (
        <>
          {result}
          {rereadFailed ? (
            <p className="notice" data-testid="parts-reread-failed">
              The latest check with Fixora failed, so what is shown may not be the newest record.
              Read the parts again to check.
            </p>
          ) : null}
          <PartsRegion
            view={screen.view}
            draft={draft}
            outcome={outcome}
            handlers={handlers}
            problems={problems}
            refreshing={refreshing}
            inputRef={inputRef}
          />
          {reread}
        </>
      );
      break;
  }
  // a live region mounted from the first render whose text changes; it reuses no app-wide selector
  return (
    <>
      <div aria-live="polite" aria-atomic="true" data-testid="parts-live" style={VISUALLY_HIDDEN}>
        {announcementOf(outcome)}
      </div>
      {content}
      {busy ? null : <Neighbours requestId={requestId} />}
    </>
  );
}

/** Whether an outcome replaced the controls and so should take focus. */
export function takesFocus(outcome: Outcome | undefined): boolean {
  if (outcome === undefined) return false;
  return outcome.kind !== 'pending' || outcome.initial !== true;
}

/** The first field with a problem, by the form's order: the one that takes focus. */
export function firstProblemField(problems: Problems): string | undefined {
  if (problems.description !== undefined) return 'part-description';
  if (problems.quantity !== undefined) return 'part-quantity';
  if (problems.manufacturer !== undefined) return 'part-manufacturer';
  if (problems.modelNumber !== undefined) return 'part-model';
  if (problems.serialNumber !== undefined) return 'part-serial';
  return undefined;
}

/** The parts of one job: find its work order, read the parts, record one at a time, show the server's answer. */
export function PartsScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problems, setProblems] = useState<Problems>(NO_PROBLEMS);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [rereadFailed, setRereadFailed] = useState(false);
  const [store] = useState<PartIntentStore>(() => devicePartIntentStore());
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const sendingRef = useRef(false);
  /** The read now running is a background re-read after an answer (its failure keeps the view). */
  const backgroundRef = useRef(false);
  const viewRef = useRef<PartsView | undefined>(undefined);
  const ownerRef = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const route = '/jobs/[requestId]/parts';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
    };
  }, [gate]);

  /** The owner's unresolved send of this job; nothing while the owner is not known. */
  const held = useCallback((): PartIntent | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : store.get(requestId, owner);
  }, [store, requestId]);

  const announce = useCallback((next: Outcome | undefined) => {
    if (!mounted.current) return;
    setOutcome(next);
    setFocusTick((n) => n + 1);
  }, []);

  /** After any answer: read again, offering no action until the new read has applied. */
  const reread = useCallback(() => {
    if (!mounted.current) return;
    backgroundRef.current = true;
    setRefreshing(true);
    setAttempt((n) => n + 1);
  }, []);

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(async () => {
    const intent = held();
    if (intent === undefined || sendingRef.current) return;
    sendingRef.current = true;
    announce({ kind: 'sending' });
    try {
      const settled = settlePart(await sendPart(api, session, intent));
      if (resolvesPart(settled)) store.resolve(requestId, intent.idempotencyKey);
      if (!resolvesPart(settled)) {
        announce({
          kind: 'pending',
          intent,
          ...(settled.kind === 'not_delivered' ? { notTaken: true } : {}),
          ...(settled.kind === 'failed' ? { reference: settled.reference } : {}),
        });
        return;
      }
      if (settled.kind === 'saved') {
        reporter.report({ kind: 'funnel', name: 'installed_part_recorded', route });
        if (mounted.current) setDraft(EMPTY_DRAFT);
      } else if (isRefusal(settled) && mounted.current) {
        // a refusal loses no words: what was sent is what is kept, unless the person typed since
        const sent = intent.body;
        setDraft((current) =>
          isEmptyDraft(current)
            ? {
                description: sent.description,
                quantity: String(sent.quantity),
                manufacturer: sent.manufacturer ?? '',
                modelNumber: sent.model_number ?? '',
                serialNumber: sent.serial_number ?? '',
                correcting: sent.supersedes_installed_part_id,
              }
            : current,
        );
      }
      announce({ kind: 'settled', settled });
      reread();
    } finally {
      sendingRef.current = false;
    }
  }, [api, session, reporter, requestId, store, announce, held, reread]);

  useEffect(() => {
    const token = gate.begin();
    const latest = (): boolean => gate.isLatest(token);
    const background = backgroundRef.current;
    backgroundRef.current = false;
    const { correlationId } = createCorrelation();
    /** The new screen, only if this is still the latest read; the re-read is then over. */
    const apply = (next: Screen): void => {
      if (!latest()) return;
      setScreen(next);
      setRefreshing(false);
      setRereadFailed(false);
    };
    /** A failed read: a background re-read keeps the last view with a notice; any other shows the error. */
    const failed = (state: ClientState, reference: string): void => {
      if (!latest()) return;
      reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
      if (background && viewRef.current !== undefined) {
        setRefreshing(false);
        setRereadFailed(true);
        return;
      }
      apply({ phase: 'error', state, reference });
    };
    void (async () => {
      if (!valid) {
        apply({ phase: 'absent' });
        return;
      }
      const found = await session.withRenewal(
        () => findWorkOrder(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!found.ok) {
        failed(classifyFailure(found.failure), found.failure.correlationId);
        return;
      }
      const owner = found.data.userId;
      if (owner === undefined) {
        apply({ phase: 'unreadable' });
        return;
      }
      if (ownerRef.current !== undefined && ownerRef.current !== owner) {
        // another person now: nothing of the earlier person stays on the screen
        setDraft(EMPTY_DRAFT);
        setOutcome(undefined);
      }
      ownerRef.current = owner;
      // a stored send is shown first (never resent by itself)
      const still = store.get(requestId, owner);
      if (still !== undefined && !sendingRef.current) {
        setOutcome((current) =>
          current?.kind === 'pending' ? current : { kind: 'pending', intent: still, initial: true },
        );
      }
      if (found.data.kind === 'absent') {
        viewRef.current = undefined;
        apply({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadParts(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        failed(classifyFailure(read.failure), read.failure.correlationId);
        return;
      }
      if (read.data.kind !== 'parts') {
        viewRef.current = undefined;
        apply({ phase: read.data.kind });
        return;
      }
      const { view } = read.data;
      viewRef.current = view;
      // a correction whose target the server no longer offers starts over as a new part (words kept)
      setDraft((current) =>
        current.correcting !== null && !view.correctable.includes(current.correcting)
          ? { ...current, correcting: null }
          : current,
      );
      reporter.report({ kind: 'funnel', name: 'parts_viewed', route });
      apply({ phase: 'ready', view });
    })();
  }, [api, session, reporter, requestId, attempt, store, valid, gate]);

  // the controls that had focus are gone once a result replaces them: focus moves to the result
  const focusKey = takesFocus(outcome)
    ? `${outcome?.kind ?? ''}:${outcome?.kind === 'settled' ? outcome.settled.kind : ''}:${String(focusTick)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const handlers: PartsHandlers = {
    edit: (next) => {
      setDraft(next);
      if (hasProblems(problems)) setProblems(problemsOf(next));
    },
    save: () => {
      const view = viewRef.current;
      const owner = ownerRef.current;
      if (view === undefined || owner === undefined || refreshing) return;
      if (!view.canRecord || sendingRef.current) return;
      // the server's own count and bounds, checked before anything is stored or sent
      const found = problemsOf(draft);
      const quantity = readQuantity(draft.quantity);
      if (hasProblems(found) || !('quantity' in quantity)) {
        setProblems(found);
        const first = firstProblemField(found);
        if (first !== undefined) document.getElementById(first)?.focus();
        return;
      }
      // OD-W5-12 option A: nothing is stored or sent while the device says it is offline
      if (!isOnline()) {
        announce({ kind: 'settled', settled: { kind: 'offline' } });
        return;
      }
      const body: PartBody = {
        expected_version: view.version,
        description: draft.description,
        quantity: quantity.quantity,
        // the time of the tap, fixed in the intent so every retry sends the same instant
        installed_at: new Date().toISOString(),
        manufacturer: detailValue(draft.manufacturer),
        model_number: detailValue(draft.modelNumber),
        serial_number: detailValue(draft.serialNumber),
        supersedes_installed_part_id:
          draft.correcting !== null && view.correctable.includes(draft.correcting)
            ? draft.correcting
            : null,
      };
      const begun = store.begin(requestId, owner, view.workOrderId, 'record', body);
      if (begun.kind === 'blocked') {
        // another send of this job is unresolved on this device: show it, send nothing new
        const other = held();
        if (other !== undefined) announce({ kind: 'pending', intent: other });
        return;
      }
      void run();
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      if (held() !== undefined) void run();
      else reread();
    },
    // the person may drop their own stored send; it undoes nothing on the server
    forget: () => {
      const mine = held();
      if (mine !== undefined) store.resolve(requestId, mine.idempotencyKey);
      if (mine !== undefined && isEmptyDraft(draft)) {
        setDraft({
          description: mine.body.description,
          quantity: String(mine.body.quantity),
          manufacturer: mine.body.manufacturer ?? '',
          modelNumber: mine.body.model_number ?? '',
          serialNumber: mine.body.serial_number ?? '',
          correcting: null,
        });
      }
      announce(undefined);
      reread();
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <PartsBody
      screen={screen}
      draft={draft}
      outcome={outcome}
      handlers={handlers}
      requestId={requestId}
      problems={problems}
      focusRef={focusRef}
      inputRef={inputRef}
      refreshing={refreshing}
      rereadFailed={rereadFailed}
    />
  );
}
