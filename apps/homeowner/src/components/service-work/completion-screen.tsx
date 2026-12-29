'use client';

import { isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import {
  type CompletionAction,
  type StatementProblem,
  attemptAction,
  keepsAttempt,
  signoffWordingShown,
  statementProblem,
} from '../../lib/service-work/completion-actions';
import { completionRefreshes, loadServiceCompletion } from '../../lib/service-work/load';
import { POLL } from '../../lib/status/polling';
import { useServiceFunnel } from '../../lib/telemetry/service-funnel';
import { Protected } from '../protected';
import { StateView, type ViewState } from '../state-view';
import {
  type ActionNotice,
  ActionNoticeView,
  ActionStepUp,
  IDS,
  ProblemSection,
  SignoffSection,
} from './completion-controls';
import {
  CompletedWork,
  CompletionInactive,
  CompletionNoWorkOrder,
  CompletionUnreadable,
  NotComplete,
} from './completion-view';
import { FeedbackSection } from './feedback-section';

/**
 * `/service/[requestId]/complete` (FIX-HO-014): the technician's record of the completed work of the
 * request's current work order (Part 1), and the creator's sign-off (H-6) and "report a problem"
 * (H-8). Who may read it is the server's (OD-W7-09 placeholder C: the request's creator); a refusal
 * is the shared neutral state. Each control is offered only from the server's outcome read, opens an
 * in-place confirm state and sends once per confirmed attempt with the version the read stated; the
 * outcome is shown only from the server's answer, a conflict re-reads, and nothing is sent offline.
 * Polled while the work can still move and nothing is being sent (D-8); nothing is stored. Below the
 * controls, the private feedback of the person asked (Part 4, P4-9).
 */
function CompletionScreen({ requestId }: { readonly requestId: string }) {
  const { api, settings } = useServices();
  const status = useSessionStatus();
  const { state, retry, revision, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceCompletion(api, requestId, correlationId, signal),
    `service-complete:${requestId}`,
  );
  const commands = useCommandBook(retry);
  // FIX-HO-020 D-6: the sign-off funnel (the name and the answered command's correlation id only)
  const funnel = useServiceFunnel();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ActionNotice>(undefined);
  const [stepUp, setStepUp] = useState(false);
  const [failure, setFailure] = useState<
    { readonly state: ViewState; readonly reference?: string } | undefined
  >(undefined);
  // the action waiting for its confirmation, bound to the version the read stated when it opened
  const [confirming, setConfirming] = useState<CompletionAction | undefined>(undefined);
  const [formOpen, setFormOpen] = useState(false);
  // the work order whose sign-off Fixora holds: from the answer to it, or because the server asks this
  // person for feedback, which it does only once their sign-off is recorded (by them, or by staff on
  // their instruction)
  const [signed, setSigned] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<StatementProblem | undefined>(undefined);
  // after an answer that re-reads, no new attempt opens until a read newer than the send has
  // landed, so a confirm state is never opened at the version the answer just made stale
  const [rereadAfter, setRereadAfter] = useState<number | undefined>(undefined);
  const rereading =
    rereadAfter !== undefined &&
    revision <= rereadAfter &&
    !(state.phase === 'success' && state.stale);
  // focus moves after the render that shows its target (Client Experience Standard section 22)
  const [focus, setFocus] = useState<{ readonly id: string; readonly n: number } | undefined>(
    undefined,
  );
  useEffect(() => {
    if (focus !== undefined) document.getElementById(focus.id)?.focus();
  }, [focus]);
  const focusOn = (id: string): void => {
    setFocus((last) => ({ id, n: (last?.n ?? 0) + 1 }));
  };

  const view =
    state.phase === 'success' && state.data.kind === 'completed' ? state.data.view : undefined;
  const signoffOffered = view?.actions.canSignOff === true && signoffWordingShown(settings.appEnv);
  const problemOffered = view?.actions.canReport === true;
  // a re-read that states another version, or no longer offers the action, closes the confirm state
  // (said so); derived, so nothing is sent for a version other than the one the confirm state named
  const closed =
    confirming !== undefined &&
    state.phase === 'success' &&
    !busy &&
    (view?.actions.version !== confirming.version ||
      (confirming.kind === 'signoff' ? !signoffOffered : !problemOffered));
  const open = closed ? undefined : confirming;
  // review MINOR-4: a re-read that closes an open confirm state moves focus to the notice saying so
  useEffect(() => {
    if (closed) document.getElementById(IDS.notice)?.focus();
  }, [closed]);

  const moving = state.phase === 'success' && completionRefreshes(state.data) && !busy;
  useEffect(() => {
    if (!moving) return;
    const loop = createRefreshLoop({
      delayMs: POLL.ceilingMs,
      isVisible: () => document.visibilityState === 'visible',
      refresh: retry,
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (handle) => {
        window.clearTimeout(handle as number);
      },
    });
    const onVisible = (): void => {
      loop.onVisibilityChange();
    };
    document.addEventListener('visibilitychange', onVisible);
    loop.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      loop.stop();
    };
  }, [moving, retry]);
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  const data = state.data;

  async function confirm(): Promise<void> {
    // a second tap in the same tick, or while a send is in flight, sends nothing
    if (sending.current || open === undefined || data.kind !== 'completed') return;
    const action = open;
    sending.current = true;
    const sentAt = revision;
    setBusy(true);
    setNotice(undefined);
    setStepUp(false);
    setFailure(undefined);
    const result = await attemptAction(
      { api, online: () => navigator.onLine, run: commands.run },
      data.workOrderId,
      action,
    );
    sending.current = false;
    setBusy(false);
    // review MINOR-4: an answer that keeps the confirm state open leaves focus on its confirm button
    // (it was disabled while sending), so the person can confirm again from the keyboard
    const sendButton = action.kind === 'signoff' ? IDS.signoffSend : IDS.problemSend;
    if (result.kind === 'step_up') {
      // ADR-0014: the confirm state stays open for the same action; the person confirms again
      setStepUp(true);
      focusOn(sendButton);
      return;
    }
    if (result.kind === 'failed') {
      setFailure({
        state: result.state,
        ...(result.reference === undefined ? {} : { reference: result.reference }),
      });
      focusOn(sendButton);
      return;
    }
    // FIX-HO-020: the sign-off funnel event, only after the server recorded it (never the statement)
    if (result.kind === 'recorded' && result.action === 'signoff') {
      funnel('service_signed_off', result.correlationId);
      setSigned(data.workOrderId);
    }
    setNotice({ kind: 'result', result });
    if (!keepsAttempt(result)) {
      setConfirming(undefined);
      if (result.kind === 'recorded' && action.kind === 'concern') {
        setDraft('');
        setFormOpen(false);
      }
      // the command book already re-read on a conflict; every other answer re-reads here
      if (result.kind !== 'conflict') retry();
      setRereadAfter(sentAt);
    }
    focusOn(keepsAttempt(result) ? sendButton : IDS.notice);
  }

  const clearAnswer = (): void => {
    setNotice(undefined);
    setFailure(undefined);
    setStepUp(false);
  };

  // beside the open confirm state, whose button keeps the focus; at the top once it closed
  const answer = (
    <>
      {stepUp && status === 'session_expired' ? <ActionStepUp /> : null}
      <ActionNoticeView
        notice={closed ? { kind: 'confirm_closed' } : notice}
        reads={{ failed: state.stale || data.kind === 'unreadable', running: reading }}
      />
      {failure === undefined ? null : (
        <StateView
          state={failure.state}
          change
          {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        />
      )}
    </>
  );

  const controls =
    view === undefined ? null : (
      <>
        <SignoffSection
          offered={signoffOffered}
          signed={data.kind === 'completed' && signed === data.workOrderId}
          confirming={open?.kind === 'signoff'}
          answer={open?.kind === 'signoff' ? answer : undefined}
          busy={busy || rereading || commands.pending !== undefined}
          onChoose={() => {
            clearAnswer();
            setConfirming({ kind: 'signoff', version: view.actions.version });
            focusOn(IDS.signoffConfirm);
          }}
          onConfirm={() => {
            void confirm();
          }}
          onBack={() => {
            setConfirming(undefined);
            focusOn(IDS.signoffOpener);
          }}
        />
        <ProblemSection
          offered={problemOffered}
          stage={open?.kind === 'concern' ? 'confirm' : formOpen ? 'form' : 'closed'}
          draft={draft}
          problem={problem}
          answer={open?.kind === 'concern' ? answer : undefined}
          busy={busy || rereading || commands.pending !== undefined}
          onOpen={() => {
            clearAnswer();
            setFormOpen(true);
            focusOn(IDS.problemField);
          }}
          onChange={(text) => {
            setDraft(text);
            setProblem(undefined);
          }}
          onReview={() => {
            clearAnswer();
            const found = statementProblem(draft);
            setProblem(found);
            if (found !== undefined) {
              focusOn(IDS.problemSummary);
              return;
            }
            setConfirming({ kind: 'concern', version: view.actions.version, statement: draft });
            focusOn(IDS.problemConfirm);
          }}
          onCancel={() => {
            setFormOpen(false);
            setProblem(undefined);
            focusOn(IDS.problemOpener);
          }}
          onConfirm={() => {
            void confirm();
          }}
          onBack={() => {
            setConfirming(undefined);
            focusOn(IDS.problemReview);
          }}
        />
        {/* FIX-HO-014 Part 4 (P4-9): the private feedback, below the two controls */}
        {/* the server makes a feedback request only after a sign-off: while one is offered there is none */}
        {data.kind === 'completed' && !view.actions.canSignOff ? (
          <FeedbackSection
            workOrderId={data.workOrderId}
            pageRevision={revision}
            onAsked={setSigned}
          />
        ) : null}
      </>
    );

  return (
    <>
      {open === undefined ? answer : null}
      {data.kind === 'inactive' ? <CompletionInactive requestId={requestId} /> : null}
      {data.kind === 'none' ? <CompletionNoWorkOrder /> : null}
      {data.kind === 'unreadable' ? <CompletionUnreadable onRetry={retry} /> : null}
      {data.kind === 'not_complete' ? (
        <NotComplete
          outcome={data.outcome}
          stale={state.stale}
          onRetry={retry}
          requestId={requestId}
        />
      ) : null}
      {data.kind === 'completed' ? (
        <CompletedWork
          view={data.view}
          outcome={data.outcome}
          stale={state.stale}
          onRetry={retry}
          requestId={requestId}
          controls={controls}
        />
      ) : null}
      <p className="foot-links">
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </>
  );
}

export function ServiceCompletionPage({ requestId }: { readonly requestId: string }) {
  return (
    <Protected>
      <h1>Completed work</h1>
      {isUuid(requestId) ? (
        <>
          <CompletionScreen key={requestId} requestId={requestId} />
          <p className="foot-links">
            <Link href={ROUTES.diagnoseRequest(requestId)} data-testid="completion-request-link">
              Back to your request
            </Link>
          </p>
        </>
      ) : (
        <StateView state="not_found" />
      )}
    </Protected>
  );
}
