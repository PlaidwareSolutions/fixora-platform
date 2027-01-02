'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { isRequestId } from '../lib/brief';
import { isOnline } from '../lib/connectivity';
import { findWorkOrder } from '../lib/findings';
import { jobSendRefusal, ownerAllows } from '../lib/owner';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import {
  type AccountRefusal,
  accountRefusalOf,
  isAccountRefusal,
  isReadRefusal,
} from '../lib/refusal';
import { ROUTES, partsPath, scopePath } from '../lib/routes';
import {
  type TaskBody,
  type TaskIntent,
  type TaskIntentStore,
  deviceTaskIntentStore,
} from '../lib/task-intents';
import {
  type NamedTaskField,
  type TaskSettled,
  type TaskView,
  type TasksView,
  MAX_TASK,
  isTaskRefusal,
  loadTasks,
  resolvesTask,
  sendTask,
  settleTask,
} from '../lib/tasks';
import { keptSend, refusedForget } from '../lib/kept-sends';
import { endedElsewhere, stillStored, storedOutcome } from '../lib/shown-send';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { type TextProblem, textProblem } from '../lib/text-bound';
import { whenHere } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';
import { StateView } from './state-view';
import { type SendNoticeKind, useSendNotice } from './send-notice';

/**
 * The tasks screen (FIX-TECH-022). "Tasks recorded on this job" lists every task as the server holds
 * it (append-only: a task is never edited); the form is offered exactly when the server says a task
 * may be recorded (`can_record_task`), and the task is recorded under the scope version the server
 * named in that same read (`scope_version_id`, invariant 3): the person neither types nor chooses it.
 * Every answer is the server's; the words being typed are kept on every refusal and every unknown
 * outcome; nothing is sent while the device says it is offline and nothing is kept to send later
 * (OD-W5-12 option A). No money field exists anywhere on the screen (OD-W5-04).
 */

/** The task being written. In memory only. */
export type Draft = string;
export const EMPTY_DRAFT: Draft = '';

/** Nothing typed: only then is the form empty (rule 5: typed words are never replaced). */
export const isEmptyDraft = (draft: Draft): boolean => draft.trim() === '';

/** The form's own check, by the server's count and bound, before anything is stored or sent. */
export const problemOf = (draft: Draft): TextProblem | undefined => textProblem(draft, MAX_TASK);

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The tasks read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: TasksView };

/** The device said it was offline at the tap: nothing was stored or sent (never queued). */
export type Settled = TaskSettled | { readonly kind: 'offline' };

export type Outcome =
  | { readonly kind: 'sending' }
  /** A stored send whose answer is not known (or that Fixora said it could not take). */
  | {
      readonly kind: 'pending';
      readonly intent: TaskIntent;
      /** Fixora answered that it could not take it now: a definite "not saved". */
      readonly notTaken?: boolean;
      /** An answer this app does not know: the support reference. */
      readonly reference?: string;
      /** Found on load: it does not take focus. */
      readonly initial?: boolean;
    }
  | { readonly kind: 'settled'; readonly settled: Settled };

export interface TasksHandlers {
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
  saved: 'Task recorded. Fixora confirmed it.',
  forbidden: 'Fixora did not let you record this task',
  not_now: 'Tasks cannot be recorded on this job right now',
  changed: 'The job changed, so this request saved nothing',
  invalid: 'Fixora did not accept this task as written',
  key_reused: 'This request saved nothing',
  not_delivered: 'Fixora could not take this task right now',
  unconfirmed: 'We could not confirm whether this task was recorded',
  failed: 'We could not confirm whether this task was recorded',
  offline: 'You are offline, so nothing was sent',
});

export const SETTLED_BODIES: Readonly<Record<Settled['kind'], string>> = Object.freeze({
  saved: 'It is listed under Tasks recorded on this job as Fixora holds it.',
  forbidden:
    'Nothing was saved. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  not_now:
    'Nothing was saved. Your words are kept below so you do not lose them. The scope screen shows where the job stands.',
  changed:
    'Nothing was saved by this request. The tasks are shown again as Fixora holds them; your words are kept below. If your task is not listed, record it again.',
  invalid: 'Nothing was saved. Your words are kept below.',
  key_reused:
    'Nothing was saved by this request. The tasks are shown again as Fixora holds them; your words are kept below. If your task is not listed, record it again.',
  not_delivered: 'It was not saved. Try again in a moment; your words are kept.',
  unconfirmed:
    'It may or may not have been saved. Checking with Fixora sends the same task again and cannot record it twice.',
  failed:
    'It may or may not have been saved. Checking with Fixora sends the same task again and cannot record it twice.',
  offline:
    'Nothing was kept to send later. Your words are kept on this page; record the task once you are connected.',
});

/** The fields a 400 named, in plain words. */
const FIELD_WORDS: Readonly<Record<NamedTaskField, string>> = Object.freeze({
  description: 'the task (what was done)',
  completed_at: 'the time it was recorded',
  scope_version_id: 'the scope it was recorded under',
});

export function announcementOf(outcome: Outcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'sending') return 'Recording the task. It is not recorded yet.';
  if (outcome.kind === 'pending') {
    if (outcome.initial === true) return '';
    return outcome.notTaken === true
      ? 'Fixora could not take this task right now. It was not saved.'
      : 'We could not confirm whether this task was recorded. It may or may not have been saved.';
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
      data-task-state={kind}
      data-testid="task-result"
      aria-labelledby="task-result-heading"
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="task-result-heading">{title}</h2>
      {children}
    </section>
  );
}

function OutcomeView({
  outcome,
  handlers,
  focusRef,
}: {
  readonly outcome: Outcome;
  readonly handlers: TasksHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (outcome.kind === 'sending') {
    return (
      <Result kind="sending" title="Recording the task" focusRef={focusRef}>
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
        <p>You sent:</p>
        <blockquote className="part-text" data-testid="task-sent-text">
          {outcome.intent.body.description}
        </blockquote>
        {outcome.reference === undefined ? null : (
          <p>
            Support reference: <code data-testid="support-reference">{outcome.reference}</code>
          </p>
        )}
        <p>
          <button type="button" onClick={handlers.check} data-testid="task-check">
            {notTaken ? 'Try again' : 'Check with Fixora'}
          </button>{' '}
          <button type="button" onClick={handlers.forget} data-testid="task-forget">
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
        <p data-testid="task-invalid-fields">
          Fixora named what it did not accept:{' '}
          {settled.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
        </p>
      ) : null}
    </Result>
  );
}

function TaskItem({ task }: { readonly task: TaskView }) {
  return (
    <li data-testid="task">
      <p className="part-text" data-testid="task-text">
        {task.description}
      </p>
      <p className="notice">
        Recorded as done <time dateTime={task.completedAt}>{whenHere(task.completedAt)}</time>
      </p>
    </li>
  );
}

function TaskForm({
  draft,
  handlers,
  problem,
  inputRef,
}: {
  readonly draft: Draft;
  readonly handlers: TasksHandlers;
  readonly problem: TextProblem | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement> | undefined;
}) {
  const id = 'task-description';
  return (
    <form
      data-testid="task-form"
      aria-labelledby="task-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.save();
      }}
    >
      <h3 id="task-form-heading">Record a task</h3>
      <label htmlFor={id}>Task done</label>
      <p id={`${id}-help`} className="notice">
        What you did on this job, in your own words. Up to {String(MAX_TASK)} characters. Words not
        recorded are lost if you leave this page.
      </p>
      <textarea
        id={id}
        data-testid={id}
        rows={4}
        value={draft}
        aria-describedby={problem === undefined ? `${id}-help` : `${id}-help ${id}-problem`}
        aria-invalid={problem === undefined ? undefined : true}
        ref={inputRef}
        onChange={(event) => {
          handlers.edit(event.target.value);
        }}
      />
      {problem === undefined ? null : (
        <p id={`${id}-problem`} className="notice" data-testid={`${id}-problem`}>
          {problem === 'empty'
            ? 'Write what was done before recording the task.'
            : `The task is longer than ${String(MAX_TASK)} characters. Shorten it before recording.`}
        </p>
      )}
      <p className="notice" data-testid="task-scope-note">
        Fixora records the task under the scope it holds as approved for this job now.
      </p>
      <p className="notice" data-testid="task-time-note">
        The time sent is this device&apos;s clock when you tap Record; Fixora keeps the time it is
        sent.
      </p>
      <p>
        <button type="submit" data-testid="record-task">
          Record the task
        </button>
      </p>
    </form>
  );
}

/** Words the person typed that were not recorded, kept visible where no form is offered. */
function UnsavedTask({ draft }: { readonly draft: Draft }) {
  if (isEmptyDraft(draft)) return null;
  return (
    <section aria-labelledby="task-unsaved-heading" data-testid="task-unsaved">
      <h3 id="task-unsaved-heading">Your task that was not recorded</h3>
      <p className="notice">It is kept on this page only, so you can copy it.</p>
      <blockquote className="part-text" data-testid="task-unsaved-text">
        {draft}
      </blockquote>
    </section>
  );
}

/** The tasks of the job and the form, from the server's read. */
export function TasksRegion({
  view,
  draft,
  outcome,
  handlers,
  problem,
  inputRef,
  refreshing = false,
}: {
  readonly view: TasksView;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: TasksHandlers;
  readonly problem?: TextProblem | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement> | undefined;
  /** A re-read after an answer is in flight; no action is offered from the old view. */
  readonly refreshing?: boolean;
}) {
  const busy = outcome?.kind === 'sending' || outcome?.kind === 'pending' || refreshing;
  return (
    <section className="profile" aria-labelledby="tasks-heading" data-testid="tasks">
      <h2 id="tasks-heading">Tasks recorded on this job</h2>
      {view.tasks.length === 0 ? (
        <p data-testid="tasks-empty">No tasks are recorded on this job.</p>
      ) : (
        <ul className="plain" data-testid="tasks-list">
          {view.tasks.map((task) => (
            <TaskItem key={task.id} task={task} />
          ))}
        </ul>
      )}
      {busy ? null : view.canRecord ? (
        <TaskForm draft={draft} handlers={handlers} problem={problem} inputRef={inputRef} />
      ) : (
        <>
          <p data-testid="tasks-closed">
            Fixora does not offer recording a task on this job right now. The scope screen shows
            where the job stands.
          </p>
          <UnsavedTask draft={draft} />
        </>
      )}
    </section>
  );
}

/** The links to the neighbouring screens; drawn only when no send or re-read is in flight. */
function Neighbours({ requestId }: { readonly requestId: string }) {
  const scope = scopePath(requestId);
  const parts = partsPath(requestId);
  return (
    <nav aria-label="This job" data-testid="tasks-links">
      {scope === undefined ? null : (
        <p>
          <Link href={scope} data-testid="tasks-scope-link">
            The scope of this job
          </Link>
        </p>
      )}
      {parts === undefined ? null : (
        <p>
          <Link href={parts} data-testid="tasks-parts-link">
            Parts used on this job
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
export function TasksBody({
  screen,
  draft,
  outcome,
  handlers,
  requestId,
  problem,
  focusRef,
  inputRef,
  refreshing = false,
  rereadFailed = false,
}: {
  readonly screen: Screen;
  readonly draft: Draft;
  readonly outcome: Outcome | undefined;
  readonly handlers: TasksHandlers;
  readonly requestId: string;
  readonly problem?: TextProblem | undefined;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly inputRef?: Ref<HTMLTextAreaElement> | undefined;
  readonly refreshing?: boolean;
  /** A background re-read failed: the last view is kept with a small notice (rule 6). */
  readonly rereadFailed?: boolean;
}) {
  const busy = outcome?.kind === 'sending' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="tasks-refresh">
        Read the tasks again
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
          <UnsavedTask draft={draft} />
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
            data-testid={`tasks-${screen.phase}`}
            aria-labelledby="tasks-closed-heading"
          >
            <h2 id="tasks-closed-heading">
              {screen.phase === 'unreadable'
                ? 'The tasks could not be shown'
                : 'The tasks of this job are not available to you'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you, so no task can be recorded here. My jobs shows the jobs Fixora holds for you.'
                : screen.phase === 'refused'
                  ? 'Fixora is not showing the tasks of this job to you. My jobs shows the jobs Fixora holds for you.'
                  : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
            </p>
            {reread}
          </section>
          <UnsavedTask draft={draft} />
        </>
      );
      break;
    case 'ready':
      content = (
        <>
          {result}
          {rereadFailed ? (
            <p className="notice" data-testid="tasks-reread-failed">
              The latest check with Fixora failed, so what is shown may not be the newest record.
              Read the tasks again to check.
            </p>
          ) : null}
          <TasksRegion
            view={screen.view}
            draft={draft}
            outcome={outcome}
            handlers={handlers}
            problem={problem}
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
      <div aria-live="polite" aria-atomic="true" data-testid="tasks-live" style={VISUALLY_HIDDEN}>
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

/**
 * FIX-TECH-019 Part 2 D-4: what the tasks screen holds unsent: words typed, with no send in flight or
 * waiting for an answer, in every phase of the screen.
 */
export function unsentStage(draft: Draft, outcome: Outcome | undefined): AbandonStage | undefined {
  if (isEmptyDraft(draft)) return undefined;
  return outcome?.kind === 'sending' || outcome?.kind === 'pending' ? undefined : 'entry_unsent';
}

/** The tasks of one job: find its work order, read the tasks, record one at a time, show the server's answer. */
export function TasksScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [problem, setProblem] = useState<TextProblem | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [rereadFailed, setRereadFailed] = useState(false);
  const [store] = useState<TaskIntentStore>(() => deviceTaskIntentStore());
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const sendingRef = useRef(false);
  /** The read now running is a background re-read after an answer (its failure keeps the view). */
  const backgroundRef = useRef(false);
  const viewRef = useRef<TasksView | undefined>(undefined);
  const ownerRef = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  /** The send the page shows: its buttons mean that one, never another stored since. */
  const shownKey = outcome?.kind === 'pending' ? outcome.intent.idempotencyKey : undefined;
  const shownKeyRef = useRef(shownKey);
  useLayoutEffect(() => {
    shownKeyRef.current = shownKey;
  }, [shownKey]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const route = '/jobs/[requestId]/tasks';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  const unsent = useHoldsUnsent(route, unsentStage(draft, outcome), draft);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
    };
  }, [gate]);

  /** The owner's unresolved send of this job; nothing while the owner is not known. */
  const held = useCallback((): TaskIntent | undefined => {
    const owner = ownerRef.current;
    return owner === undefined ? undefined : store.peek(requestId, owner);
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

  /** The send on the page is not the stored one any more: what is stored now is shown, nothing is sent. */
  const showStored = useCallback(
    (why: SendNoticeKind = 'elsewhere') => {
      const now = held();
      announce(now === undefined ? undefined : { kind: 'pending', intent: now, initial: true });
      say(why);
      reread();
    },
    [announce, held, reread, say],
  );

  /**
   * A send heard that the account is refused: nothing of the job stays on the page, and a read still
   * out brings nothing back. The stored send and the words typed are kept.
   */
  const refused = useCallback(
    (refusal: AccountRefusal) => {
      if (!mounted.current) return;
      gate.begin();
      viewRef.current = undefined;
      setScreen({ phase: 'error', ...refusal });
      setRefreshing(false);
    },
    [gate],
  );

  /** Sends the stored intent; the screen only ever shows what the server answered. */
  const run = useCallback(
    async (intent: TaskIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      clearNotice();
      announce({ kind: 'sending' });
      try {
        // G-OWNER-BIND-2: what a send stopped by the owner check does (lib/owner.ts)
        const refusal = jobSendRefusal({
          clearOutcome: () => {
            if (mounted.current) setOutcome(undefined);
          },
          forget: () => {
            if (!mounted.current) return;
            setDraft(EMPTY_DRAFT);
            setOutcome(undefined);
            setProblem(undefined);
          },
          show: (next) => {
            if (!mounted.current) return;
            if (next.phase === 'error' && isAccountRefusal(next.state)) {
              refused(next);
              return;
            }
            setScreen(next);
            setRefreshing(false);
          },
          reload: () => {
            if (mounted.current) setAttempt((n) => n + 1);
          },
        });
        // G-OWNER-BIND-2: the person signed in is read again right before the stored key goes out;
        // anyone else (or no answer) and nothing is sent
        const allowed = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          refusal,
          keptSend(
            () =>
              ownerRef.current === intent.ownerId
                ? store.standing(intent.ownerId, intent.idempotencyKey)
                : 'gone',
            showStored,
          ),
        );
        if (allowed === undefined) return;
        const outcomeOf = await sendTask(api, allowed.session, intent);
        const settled = settleTask(outcomeOf);
        // G-OWNER-BIND-2: a retry dropped after a renewal to someone else: nothing more is done here
        if (allowed.stopped()) return;
        const heard = accountRefusalOf(outcomeOf);
        if (heard !== undefined) refused(heard);
        if (resolvesTask(settled)) store.resolve(requestId, intent.idempotencyKey, intent.ownerId);
        if (!resolvesTask(settled)) {
          announce({
            kind: 'pending',
            intent,
            ...(settled.kind === 'not_delivered' ? { notTaken: true } : {}),
            ...(settled.kind === 'failed' ? { reference: settled.reference } : {}),
          });
          return;
        }
        if (settled.kind === 'saved') {
          reporter.report({ kind: 'funnel', name: 'work_task_recorded', route });
          if (mounted.current) setDraft(EMPTY_DRAFT);
        } else if (isTaskRefusal(settled) && mounted.current) {
          // a refusal loses no words: what was sent is what is kept, unless the person typed since
          const sent = intent.body.description;
          setDraft((current) => (isEmptyDraft(current) ? sent : current));
        }
        announce({ kind: 'settled', settled });
        if (heard === undefined) reread();
      } finally {
        sendingRef.current = false;
      }
    },
    [api, bound, reporter, requestId, store, announce, refused, reread, showStored, clearNotice],
  );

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
      if (background && viewRef.current !== undefined && !isReadRefusal(state)) {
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
      // the send on the page ended in another tab: it does not go without a sentence
      const ended = sendingRef.current
        ? undefined
        : endedElsewhere([store], requestId, owner, shownKeyRef.current);
      if (ended !== undefined) say(ended);
      if (!sendingRef.current) setOutcome((current) => storedOutcome(current, still));
      if (found.data.kind === 'absent') {
        viewRef.current = undefined;
        apply({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadTasks(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        failed(classifyFailure(read.failure), read.failure.correlationId);
        return;
      }
      if (read.data.kind !== 'tasks') {
        viewRef.current = undefined;
        apply({ phase: read.data.kind });
        return;
      }
      const { view } = read.data;
      viewRef.current = view;
      reporter.report({ kind: 'funnel', name: 'tasks_viewed', route });
      apply({ phase: 'ready', view });
    })();
  }, [api, session, reporter, requestId, attempt, store, valid, gate, say]);

  // the controls that had focus are gone once a result replaces them: focus moves to the result
  const focusKey = takesFocus(outcome)
    ? `${outcome?.kind ?? ''}:${outcome?.kind === 'settled' ? outcome.settled.kind : ''}:${String(focusTick)}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const handlers: TasksHandlers = {
    edit: (next) => {
      setDraft(next);
      if (problem !== undefined) setProblem(problemOf(next));
    },
    save: () => {
      const view = viewRef.current;
      const owner = ownerRef.current;
      if (view === undefined || owner === undefined || refreshing) return;
      if (!view.canRecord || view.scopeVersionId === null || sendingRef.current) return;
      // the server's own count and bound, checked before anything is stored or sent
      const found = problemOf(draft);
      if (found !== undefined) {
        setProblem(found);
        inputRef.current?.focus();
        return;
      }
      // OD-W5-12 option A: nothing is stored or sent while the device says it is offline
      if (!isOnline()) {
        announce({ kind: 'settled', settled: { kind: 'offline' } });
        return;
      }
      const body: TaskBody = {
        expected_version: view.version,
        scope_version_id: view.scopeVersionId,
        description: draft,
        // the time of the tap, fixed in the intent so every retry sends the same instant
        completed_at: new Date().toISOString(),
      };
      const begun = store.begin(requestId, owner, view.workOrderId, 'record', body);
      if (begun.kind === 'unreadable') {
        say('unchecked');
        return;
      }
      if (begun.kind === 'blocked') {
        // another send of this job is unresolved on this device: show it, send nothing new
        const other = held();
        if (other !== undefined) announce({ kind: 'pending', intent: other });
        return;
      }
      void run(begun.intent);
    },
    // "Check with Fixora" / "Try again": the same stored key and body, so the server returns the prior result
    check: () => {
      const mine = stillStored(held(), shownKey);
      if (mine !== undefined) {
        store.takeBack(mine.ownerId, mine.idempotencyKey);
        void run(mine);
      } else showStored();
    },
    // the person may drop their own stored send; it undoes nothing on the server
    forget: () => {
      unsent.release();
      const mine = stillStored(held(), shownKey);
      if (mine === undefined) {
        showStored();
        return;
      }
      if (!store.forget(requestId, mine.idempotencyKey, mine.ownerId)) {
        // the device refused the removal, or cannot say: the send is still kept, and the page says so
        showStored(refusedForget(store.standing(mine.ownerId, mine.idempotencyKey)));
        return;
      }
      if (isEmptyDraft(draft)) setDraft(mine.body.description);
      clearNotice();
      announce(undefined);
      reread();
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <>
      {sendNotice}
      <TasksBody
        screen={screen}
        draft={draft}
        outcome={outcome}
        handlers={handlers}
        requestId={requestId}
        problem={problem}
        focusRef={focusRef}
        inputRef={inputRef}
        refreshing={refreshing}
        rereadFailed={rereadFailed}
      />
    </>
  );
}
