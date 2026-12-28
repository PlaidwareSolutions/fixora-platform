'use client';

import {
  type ClientState,
  classifyFailure,
  createCorrelation,
  createIntent,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { isRequestId } from '../lib/brief';
import {
  type CompletionAttempt,
  type CompletionSettled,
  type CompletionStatus,
  type CompletionView,
  loadCompletion,
  retriesSameKey,
  sendCompletion,
  settleCompletion,
} from '../lib/completion';
import { isOnline } from '../lib/connectivity';
import { KIND_WORDS } from '../lib/evidence';
import { findWorkOrder } from '../lib/findings';
import { useHoldJobSteps } from '../lib/job-steps-hold';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import { ROUTES, evidencePath, scopePath } from '../lib/routes';
import { isExpiredAnswer } from '../lib/use-load';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { StateView } from './state-view';

/**
 * The completion screen (FIX-TECH-012). "What completion needs" is the server's statement
 * (`completion_check`, computed by `CompleteWork`'s own steps); the screen never counts photos or
 * compares a count with a minimum. Completing is offered exactly when the server says it can be done
 * now (`can_complete_work`), and only through a confirm state that names the action (D-4): nothing is
 * sent until "Yes, complete the work", and the confirm state closes by itself if the job it names
 * changes. One idempotency key per confirmed completion, held in memory; the outcome is shown only
 * from the server's answer. Nothing is queued or kept on the device (OD-W5-12 option A).
 */

export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: CompletionView };

/** What the confirm state names: the work order and the version it would complete. */
export interface Confirming {
  readonly workOrderId: string;
  readonly version: number;
}

export type Notice =
  /** The job the confirm state named changed under it; it closed and nothing was sent. */
  | { readonly kind: 'confirm_closed' }
  /** A read named another work order: the earlier attempt was dropped (nothing sent to the new one). */
  | { readonly kind: 'work_order_changed' };

export type Answer = CompletionSettled | { readonly kind: 'offline' };

export interface CompletionHandlers {
  readonly open: () => void;
  readonly cancel: () => void;
  readonly confirm: () => void;
  readonly retry: () => void;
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

const kindList = (kinds: readonly (keyof typeof KIND_WORDS)[]): string =>
  kinds.map((k) => KIND_WORDS[k].toLowerCase()).join(', ');

/** What the server's statement means, in plain words (plan section 4). */
export const STATUS_WORDS: Readonly<Record<CompletionStatus, string>> = Object.freeze({
  READY: 'Fixora says this job can be completed now.',
  NOT_NOW:
    'Fixora does not offer completing this job right now. The scope screen shows where the job stands.',
  CONDITIONS_UNCONFIGURED:
    'Fixora has not set up what completing a job needs yet, so this job cannot be completed here. If you think this is wrong, contact your company or Fixora.',
  CONDITIONS_NOT_MET: 'Fixora says this job cannot be completed yet. It still needs photos.',
  UNAVAILABLE:
    'Fixora could not check whether this job can be completed right now. Check again in a moment.',
});

/** The title and body of an answer (plan section 3). */
export function answerWords(answer: Answer): { readonly title: string; readonly body: string } {
  switch (answer.kind) {
    case 'completed':
      return {
        title: 'Work completed. Fixora confirmed it.',
        body: 'The job now waits for the homeowner. Nothing more is asked of you on this job here, and its details close for you.',
      };
    case 'not_met':
      return {
        title: 'Fixora did not complete the work',
        body:
          answer.missing.length > 0
            ? `It still needs photos of: ${kindList(answer.missing)}. Nothing was completed.`
            : 'It still needs photos. Nothing was completed.',
      };
    case 'unconfigured':
      return {
        title: 'Fixora did not complete the work',
        body: 'Fixora has not set up what completing a job needs yet. Nothing was completed. If you think this is wrong, contact your company or Fixora.',
      };
    case 'changed':
      return {
        title: 'The job changed since this screen read it',
        body: 'Nothing was completed. What Fixora holds now is shown below.',
      };
    case 'forbidden':
    case 'refused':
      return {
        title: 'Fixora did not let you complete this job',
        body: 'Nothing was completed. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
      };
    case 'key_reused':
    case 'invalid':
      return {
        title: 'Fixora did not take this request',
        body: 'Nothing was completed by it. Read the job again before you try.',
      };
    case 'not_taken':
      return {
        title: 'Fixora could not take it right now',
        body: 'Nothing was completed. Try again sends the same request again.',
      };
    case 'unconfirmed':
      return {
        title: 'We could not confirm whether the work was completed',
        body: 'It may or may not have been completed. Try again sends the same request again and cannot complete it twice.',
      };
    case 'failed':
      return {
        title: 'We could not confirm whether the work was completed',
        body: `It may or may not have been completed. Try again sends the same request again and cannot complete it twice. Support reference: ${answer.reference}`,
      };
    case 'offline':
      return {
        title: 'You are offline, so nothing was sent',
        body: 'Completing the work needs Fixora to check it live. Nothing was kept to send later. Try again once you are connected.',
      };
  }
}

function Checklist({ view }: { readonly view: CompletionView }) {
  const shown = view.status === 'READY' || view.status === 'CONDITIONS_NOT_MET';
  if (!shown || view.requirements.length === 0) return null;
  return (
    <section
      className="profile"
      aria-labelledby="completion-needs-heading"
      data-testid="completion-needs"
    >
      <h2 id="completion-needs-heading">What completion needs</h2>
      <ul className="rows">
        {view.requirements.map((r) => (
          <li
            key={r.kind}
            data-testid="completion-need"
            data-kind={r.kind}
            data-missing={r.missing ? 'true' : 'false'}
          >
            <span className="row-text">
              {KIND_WORDS[r.kind]} photos: at least {String(r.minimum)}. Fixora holds{' '}
              {String(r.held)}.
            </span>{' '}
            <span className="chip" data-tone={r.missing ? 'wait' : 'good'}>
              <strong>{r.missing ? 'Still needed' : 'Done'}</strong>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConfirmPanel({
  handlers,
  focusRef,
}: {
  readonly handlers: CompletionHandlers;
  readonly focusRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  return (
    <section
      className="profile"
      aria-labelledby="completion-confirm-heading"
      data-testid="completion-confirm"
    >
      <h2 id="completion-confirm-heading" tabIndex={-1} ref={focusRef}>
        Complete the work on this job?
      </h2>
      <p>
        Once Fixora records the work as complete you cannot undo it here. The job then waits for the
        homeowner, and its details close for you.
      </p>
      <div className="actions">
        <button type="button" onClick={handlers.confirm} data-testid="completion-confirm-yes">
          Yes, complete the work
        </button>
        <button
          type="button"
          className="quiet"
          onClick={handlers.cancel}
          data-testid="completion-confirm-no"
        >
          Not now
        </button>
      </div>
    </section>
  );
}

function Neighbours({ requestId }: { readonly requestId: string }) {
  const scope = scopePath(requestId);
  const evidence = evidencePath(requestId);
  return (
    <nav aria-label="This job" className="job-links" data-testid="completion-links">
      {scope === undefined ? null : (
        <p>
          <Link href={scope} data-testid="completion-scope-link">
            The scope of this job
          </Link>
        </p>
      )}
      {evidence === undefined ? null : (
        <p>
          <Link href={evidence} data-testid="completion-evidence-link">
            Photos of this job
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

export interface CompletionBodyProps {
  readonly screen: Screen;
  readonly requestId: string;
  readonly confirming: Confirming | undefined;
  readonly sending: boolean;
  readonly answer: Answer | undefined;
  /** The server confirmed the completion: no job data is drawn any more. */
  readonly completed: boolean;
  readonly notice: Notice | undefined;
  readonly canRetry: boolean;
  readonly handlers: CompletionHandlers;
  readonly refreshing?: boolean;
  readonly rereadFailed?: boolean;
  readonly resultRef?: Ref<HTMLElement> | undefined;
  readonly confirmRef?: Ref<HTMLHeadingElement> | undefined;
  readonly openRef?: Ref<HTMLButtonElement> | undefined;
}

/** What the live region says. */
export function announcementOf(
  sending: boolean,
  answer: Answer | undefined,
  notice: Notice | undefined,
): string {
  if (sending) return 'Asking Fixora to complete the work.';
  if (answer !== undefined) return answerWords(answer).title;
  if (notice?.kind === 'confirm_closed') return 'The job changed, so the confirmation was closed.';
  return '';
}

/** The presentational body (static-markup testable). */
export function CompletionBody(props: CompletionBodyProps) {
  const {
    screen,
    requestId,
    confirming,
    sending,
    answer,
    completed,
    notice,
    canRetry,
    handlers,
    refreshing = false,
    rereadFailed = false,
    resultRef,
    confirmRef,
    openRef,
  } = props;
  const busy = sending || refreshing;
  useHoldJobSteps(busy || completed);
  const reread = busy ? null : (
    <div className="actions">
      <button
        type="button"
        className="quiet"
        onClick={handlers.reload}
        data-testid="completion-refresh"
      >
        Check with Fixora again
      </button>
    </div>
  );
  const result =
    answer === undefined ? null : (
      <section
        className="profile"
        aria-labelledby="completion-result-heading"
        data-testid="completion-result"
        data-completion-answer={answer.kind}
        tabIndex={-1}
        ref={resultRef}
      >
        <h2 id="completion-result-heading">{answerWords(answer).title}</h2>
        <p>{answerWords(answer).body}</p>
        {canRetry && !busy ? (
          <div className="actions">
            <button type="button" onClick={handlers.retry} data-testid="completion-retry">
              Try again
            </button>
          </div>
        ) : null}
      </section>
    );
  const noticePart =
    notice === undefined ? null : (
      <p className="notice" data-testid="completion-notice" data-notice={notice.kind}>
        {notice.kind === 'confirm_closed'
          ? 'The job changed since you opened the confirmation, so it was closed and nothing was sent. Check what Fixora holds now below.'
          : 'This job now has another work order. Nothing was sent to it from this page.'}
      </p>
    );
  let content: ReactNode;
  if (completed) {
    // OD-W5-11 A: after the server's answer no job data is drawn; what still shows is the server's
    content = reread;
  } else {
    switch (screen.phase) {
      case 'loading':
        content = <StateView state="loading" />;
        break;
      case 'error':
        content = (
          <StateView
            state={screen.state}
            reference={screen.reference}
            onRetry={handlers.reload}
            alwaysRetry
          />
        );
        break;
      case 'absent':
      case 'refused':
      case 'unreadable':
        content = (
          <section
            className="profile"
            data-testid={`completion-${screen.phase}`}
            aria-labelledby="completion-closed-heading"
          >
            <h2 id="completion-closed-heading">
              {screen.phase === 'unreadable'
                ? 'This job could not be shown'
                : 'This job is not available to you here'}
            </h2>
            <p>
              {screen.phase === 'absent'
                ? 'Fixora lists no work order of this job for you. My jobs shows the jobs Fixora holds for you.'
                : screen.phase === 'refused'
                  ? 'Fixora is not showing this job to you. My jobs shows the jobs Fixora holds for you.'
                  : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
            </p>
            {reread}
          </section>
        );
        break;
      case 'ready': {
        const { view } = screen;
        const offer =
          !busy && !rereadFailed && view.canComplete && confirming === undefined ? (
            <div className="actions">
              <button
                type="button"
                onClick={handlers.open}
                data-testid="completion-open"
                ref={openRef}
              >
                Complete the work
              </button>
            </div>
          ) : null;
        const evidence = evidencePath(requestId);
        content = (
          <>
            {rereadFailed ? (
              <p className="notice" data-testid="completion-reread-failed">
                The latest check with Fixora failed, so what is shown may not be the newest record.
                Check with Fixora again.
              </p>
            ) : null}
            <section
              className="profile"
              aria-labelledby="completion-status-heading"
              data-testid="completion-status"
            >
              <h2 id="completion-status-heading">Where completion stands</h2>
              <p data-testid="completion-status-text" data-status={view.status}>
                {STATUS_WORDS[view.status]}
              </p>
              {view.status === 'CONDITIONS_NOT_MET' && view.missing.length > 0 ? (
                <p data-testid="completion-missing">
                  Still needed: {kindList(view.missing)} photos.
                  {evidence === undefined ? null : (
                    <>
                      {' '}
                      <Link href={evidence} data-testid="completion-add-photos">
                        Add photos
                      </Link>
                    </>
                  )}
                </p>
              ) : null}
            </section>
            <Checklist view={view} />
            {offer}
            {!busy && confirming !== undefined ? (
              <ConfirmPanel handlers={handlers} focusRef={confirmRef} />
            ) : null}
            {sending ? (
              <p data-testid="completion-sending">
                Asking Fixora to complete the work. It is not complete until Fixora confirms it.
              </p>
            ) : null}
            {reread}
          </>
        );
        break;
      }
    }
  }
  return (
    <div className="job-work" data-completion-state={sending ? 'sending' : undefined}>
      <div
        aria-live="polite"
        aria-atomic="true"
        data-testid="completion-live"
        style={VISUALLY_HIDDEN}
      >
        {announcementOf(sending, answer, notice)}
      </div>
      {result}
      {noticePart}
      {content}
      {busy || completed ? null : <Neighbours requestId={requestId} />}
      {completed && !busy ? (
        <nav aria-label="After this job" className="job-links" data-testid="completion-links">
          <p>
            <Link href={ROUTES.jobs} data-testid="back-to-jobs">
              Back to My jobs
            </Link>
          </p>
        </nav>
      ) : null}
    </div>
  );
}

/**
 * FIX-TECH-019 Part 2 D-4: what the completion screen holds unsent: the in-place confirmation open
 * (nothing is sent until Yes).
 */
export function unsentStage(
  screen: Screen,
  confirming: Confirming | undefined,
): AbandonStage | undefined {
  return screen.phase === 'ready' && confirming !== undefined ? 'confirm_open' : undefined;
}

/** The completion of one job: find its work order, read the statement, complete through a confirm. */
export function CompletionScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [confirming, setConfirming] = useState<Confirming | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<Answer | undefined>(undefined);
  const [completed, setCompleted] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [readTick, setReadTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [rereadFailed, setRereadFailed] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const focusTarget = useRef<'result' | 'confirm' | 'open'>('result');
  const setFocus = useCallback((target: 'result' | 'confirm' | 'open') => {
    focusTarget.current = target;
    setFocusTick((n) => n + 1);
  }, []);
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const backgroundRef = useRef(false);
  /** The running attempt: one key per confirmed completion, in memory only. */
  const attemptRef = useRef<CompletionAttempt | undefined>(undefined);
  /** Whether an attempt (its key) is held, for rendering; the key itself stays in the ref. */
  const [holding, setHolding] = useState(false);
  /** Review m4: whether the held attempt was ever sent (a never-sent one is dropped on a change). */
  const sentRef = useRef(false);
  const hold = useCallback((attempt: CompletionAttempt | undefined) => {
    attemptRef.current = attempt;
    sentRef.current = false;
    if (mounted.current) setHolding(attempt !== undefined);
  }, []);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const viewRef = useRef<CompletionView | undefined>(undefined);
  const confirmingRef = useRef<Confirming | undefined>(undefined);
  const ownerRef = useRef<string | undefined>(undefined);
  const resultRef = useRef<HTMLElement>(null);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const route = '/jobs/[requestId]/complete';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  useHoldsUnsent(route, unsentStage(screen, confirming));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
      // leaving the screen stops the attempt; nothing continues or reports unseen
      abortRef.current?.abort();
      attemptRef.current = undefined;
    };
  }, [gate]);

  const closeConfirm = useCallback(() => {
    confirmingRef.current = undefined;
    setConfirming(undefined);
  }, []);

  const reread = useCallback(() => {
    if (!mounted.current) return;
    backgroundRef.current = true;
    setRefreshing(true);
    setReadTick((n) => n + 1);
  }, []);

  const run = useCallback(
    async (attempt: CompletionAttempt) => {
      if (busyRef.current) return;
      // OD-W5-12 option A: completion is never queued; nothing is sent while offline
      if (!isOnline()) {
        setAnswer({ kind: 'offline' });
        setFocus('result');
        return;
      }
      busyRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      // G-CMD-RETRY-PERSON-1: and still the person the screen was bound to (asked after every await)
      const live = (): boolean => mounted.current && !controller.signal.aborted && bound.current();
      setSending(true);
      setAnswer(undefined);
      setNotice(undefined);
      let settled: CompletionSettled | undefined;
      try {
        sentRef.current = true;
        const outcome = await sendCompletion(api, bound, attempt, controller.signal);
        // a send already received may still complete at Fixora; nothing is reported after leaving
        if (!live()) return;
        settled = settleCompletion(outcome, attempt.workOrderId);
        if (!retriesSameKey(settled)) hold(undefined);
        reporter.report({
          kind: settled.kind === 'completed' ? 'funnel' : 'error',
          name: settled.kind === 'completed' ? 'completion_confirmed' : 'completion_refused',
          route,
          state: settled.kind,
        });
        if (settled.kind === 'completed') {
          // OD-W5-11 A: nothing of the job stays on the page; the server decides what still shows
          viewRef.current = undefined;
          setCompleted(true);
        }
        setAnswer(settled);
      } finally {
        busyRef.current = false;
        if (abortRef.current === controller) abortRef.current = undefined;
        if (mounted.current) {
          setSending(false);
          setFocus('result');
          if (settled !== undefined && settled.kind !== 'completed') reread();
        }
      }
    },
    [api, bound, reporter, reread, hold, setFocus],
  );

  useEffect(() => {
    const token = gate.begin();
    const latest = (): boolean => gate.isLatest(token);
    const background = backgroundRef.current;
    backgroundRef.current = false;
    const { correlationId } = createCorrelation();
    const apply = (next: Screen): void => {
      if (!latest()) return;
      const view = next.phase === 'ready' ? next.view : undefined;
      // D-4: the confirm state closes by itself if what it names is no longer what the server holds
      const named = confirmingRef.current;
      if (
        named !== undefined &&
        (view?.workOrderId !== named.workOrderId ||
          view.version !== named.version ||
          !view.canComplete)
      ) {
        confirmingRef.current = undefined;
        setConfirming(undefined);
        setNotice({ kind: 'confirm_closed' });
      }
      // D-5: an attempt is bound to its work order; a read naming another drops it
      const held = attemptRef.current;
      if (held !== undefined && view !== undefined && view.workOrderId !== held.workOrderId) {
        hold(undefined);
        setAnswer(undefined);
        setNotice({ kind: 'work_order_changed' });
      } else if (
        held !== undefined &&
        !sentRef.current &&
        (view?.version !== held.expectedVersion || !view.canComplete)
      ) {
        // review m4: a held attempt that was never sent (offline at the confirm) names a version or
        // a statement the server no longer holds: it is dropped, so Try again cannot send it
        hold(undefined);
        setAnswer(undefined);
        setNotice({ kind: 'confirm_closed' });
      }
      viewRef.current = view;
      setScreen(next);
      setRefreshing(false);
      setRereadFailed(false);
    };
    const failed = (state: ClientState, reference: string): void => {
      if (!latest()) return;
      reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
      if (background && viewRef.current !== undefined) {
        // the last view is kept, but no completion is offered from it
        if (confirmingRef.current !== undefined) {
          confirmingRef.current = undefined;
          setConfirming(undefined);
          setNotice({ kind: 'confirm_closed' });
        }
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
        hold(undefined);
        setAnswer(undefined);
        setCompleted(false);
      }
      ownerRef.current = owner;
      if (found.data.kind === 'absent') {
        apply({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadCompletion(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        failed(classifyFailure(read.failure), read.failure.correlationId);
        return;
      }
      if (read.data.kind !== 'completion') {
        apply({ phase: read.data.kind });
        return;
      }
      reporter.report({ kind: 'funnel', name: 'completion_viewed', route });
      apply({ phase: 'ready', view: read.data.view });
    })();
  }, [api, session, reporter, requestId, readTick, valid, gate, hold]);

  useEffect(() => {
    if (focusTick === 0) return;
    if (focusTarget.current === 'result') resultRef.current?.focus();
    else if (focusTarget.current === 'confirm') confirmRef.current?.focus();
    else openRef.current?.focus();
  }, [focusTick]);

  const handlers: CompletionHandlers = {
    open: () => {
      const view = viewRef.current;
      // review m2: nothing is offered from a view whose latest re-read failed
      if (busyRef.current || refreshing || rereadFailed || view?.canComplete !== true) return;
      const named = Object.freeze({ workOrderId: view.workOrderId, version: view.version });
      confirmingRef.current = named;
      setConfirming(named);
      setNotice(undefined);
      setAnswer(undefined);
      reporter.report({ kind: 'funnel', name: 'completion_attempted', route });
      setFocus('confirm');
    },
    cancel: () => {
      closeConfirm();
      setFocus('open');
    },
    confirm: () => {
      const named = confirmingRef.current;
      const view = viewRef.current;
      if (busyRef.current || refreshing || named === undefined || view === undefined) return;
      // what the confirm state names must still be what the server last stated
      if (
        view.workOrderId !== named.workOrderId ||
        view.version !== named.version ||
        !view.canComplete
      ) {
        closeConfirm();
        setNotice({ kind: 'confirm_closed' });
        return;
      }
      closeConfirm();
      const attempt: CompletionAttempt = Object.freeze({
        workOrderId: named.workOrderId,
        expectedVersion: named.version,
        intent: createIntent(),
      });
      hold(attempt);
      void run(attempt);
    },
    retry: () => {
      const attempt = attemptRef.current;
      if (attempt === undefined || busyRef.current) return;
      void run(attempt);
    },
    reload: () => {
      if (busyRef.current) return;
      setScreen({ phase: 'loading' });
      setCompleted(false);
      setReadTick((n) => n + 1);
    },
  };

  const canRetry =
    holding && answer !== undefined && (answer.kind === 'offline' || retriesSameKey(answer));

  return (
    <CompletionBody
      screen={screen}
      requestId={requestId}
      confirming={confirming}
      sending={sending}
      answer={answer}
      completed={completed}
      notice={notice}
      canRetry={canRetry}
      handlers={handlers}
      refreshing={refreshing}
      rereadFailed={rereadFailed}
      resultRef={resultRef}
      confirmRef={confirmRef}
      openRef={openRef}
    />
  );
}
