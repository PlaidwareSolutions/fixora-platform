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
  type Answer,
  decisionPayload,
  decisionStep,
  sendDecision,
  settleDecision,
} from '../../lib/service-work/decision';
import { type Confirming, confirmHolds } from '../../lib/service-work/confirm';
import { changeRefreshes, loadServiceChange } from '../../lib/service-work/load';
import { POLL } from '../../lib/status/polling';
import { useServiceFunnel } from '../../lib/telemetry/service-funnel';
import { NextMoneyStep } from '../payment/payment-ask';
import { Protected } from '../protected';
import { StateView, type ViewState } from '../state-view';
import {
  ChangeDetails,
  ChangeInactive,
  ChangeNoWorkOrder,
  ChangeUnreadable,
  DecisionNotice,
  DecisionStepUp,
  type Notice,
  noticeFor,
} from './scope-change-view';

/**
 * `/service/[requestId]/scope-change` (FIX-HO-012): the pending scope change of the request's current
 * work order and, when the server says so, the reader's answer to it. Polled while the work can
 * still move and no answer is being sent (D-9: three reads per refresh). An answer is chosen, then
 * confirmed for the change it names (review note-7), then sent once per intent (D-8); the outcome is
 * shown only from the server's answer, and a conflict re-reads (D-4).
 */
function ScopeChangeScreen({ requestId }: { readonly requestId: string }) {
  const { api } = useServices();
  const status = useSessionStatus();
  const { state, retry, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceChange(api, requestId, correlationId, signal),
    `service-scope-change:${requestId}`,
  );
  const commands = useCommandBook(retry);
  // FIX-HO-020 D-6: the scope-change funnel (names and the answered command's correlation id only)
  const funnel = useServiceFunnel();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(undefined);
  const [stepUp, setStepUp] = useState(false);
  const [failure, setFailure] = useState<
    { readonly state: ViewState; readonly reference?: string } | undefined
  >(undefined);
  // review note-7: the answer chosen, for the change it names, waiting for its confirmation
  const [confirming, setConfirming] = useState<Confirming | undefined>(undefined);
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const buttons = useRef<Partial<Record<Answer, HTMLButtonElement | null>>>({});
  const returnTo = useRef<Answer | undefined>(undefined);

  const view =
    state.phase === 'success' && state.data.kind === 'change' ? state.data.view : undefined;
  const pendingId = view?.pending?.id ?? null;

  // review note-7: a re-read that names another change (or none) closes the confirm state, said so;
  // derived, so no answer can be sent for a change other than the one the confirm state named
  const closed =
    confirming !== undefined &&
    state.phase === 'success' &&
    !busy &&
    !confirmHolds(confirming, view);
  const open = closed ? undefined : confirming?.answer;

  // an answer is said at the top of the page, a screen above the button that sent it
  const outcome = useRef<HTMLDivElement>(null);
  const [answers, setAnswers] = useState(0);
  useEffect(() => {
    if (answers > 0) outcome.current?.focus();
  }, [answers]);

  // focus moves to the confirm state when it opens, and back to the answer's button when it closes
  useEffect(() => {
    if (open !== undefined) {
      confirmHeading.current?.focus();
    } else if (returnTo.current !== undefined) {
      buttons.current[returnTo.current]?.focus();
      returnTo.current = undefined;
    }
  }, [open]);

  // FIX-HO-020: `scope_change_viewed` once per change shown waiting (the id stays here, unreported)
  const viewedChange = useRef<string | null>(null);
  useEffect(() => {
    if (pendingId === null || viewedChange.current === pendingId) return;
    viewedChange.current = pendingId;
    funnel('scope_change_viewed');
  }, [pendingId, funnel]);

  const moving = state.phase === 'success' && changeRefreshes(state.data) && !busy;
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

  function choose(chosen: Answer): void {
    if (data.kind !== 'change' || data.view.pending === null) return;
    setNotice(undefined);
    setFailure(undefined);
    setConfirming({ answer: chosen, change: data.view.pending });
  }

  function back(): void {
    returnTo.current = confirming?.answer;
    setConfirming(undefined);
  }

  async function confirm(): Promise<void> {
    // D-8: a second tap in the same tick, or while a send is in flight, sends nothing
    if (sending.current || confirming === undefined || data.kind !== 'change') return;
    // never an answer for a change other than the one the confirm state names
    if (!confirmHolds(confirming, data.view)) return;
    const { answer: chosen, change } = confirming;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    setStepUp(false);
    setFailure(undefined);
    const workOrderId = data.workOrderId;
    // the key is the intent book's for this change and confirmed answer, created at this tap
    const outcome = await commands.run(
      decisionStep(change),
      decisionPayload(chosen, change),
      (intent) => sendDecision(api, workOrderId, change, chosen, intent),
    );
    const result = settleDecision(outcome, chosen);
    sending.current = false;
    setBusy(false);
    setAnswers((count) => count + 1);
    if (result.kind === 'step_up') {
      // ADR-0014: the confirm state stays open for the same change; the person confirms again
      setStepUp(true);
      return;
    }
    setConfirming(undefined);
    if (result.kind === 'recorded') {
      // FIX-HO-020: only after the server recorded it, with the id the answered command sent
      if (outcome.ok)
        funnel(
          chosen === 'approve' ? 'scope_change_approved' : 'scope_change_rejected',
          outcome.intent.correlationId,
        );
      setNotice({ kind: 'recorded', answer: result.answer, changeId: change.id });
      retry();
    } else if (result.kind === 'conflict') {
      // the command book already re-read the page (never an overwrite)
      setNotice({ kind: 'conflict', changeId: change.id });
    } else {
      setFailure({
        state: result.state,
        ...(result.reference === undefined ? {} : { reference: result.reference }),
      });
    }
  }

  return (
    <>
      <div ref={outcome} tabIndex={-1} data-testid="change-answer">
        {stepUp && status === 'session_expired' ? <DecisionStepUp /> : null}
        <DecisionNotice
          notice={
            closed
              ? { kind: 'confirm_closed', changeId: pendingId ?? 'none' }
              : noticeFor(notice, pendingId)
          }
          reads={{ failed: state.stale || data.kind === 'unreadable', running: reading }}
        />
        {failure === undefined ? null : (
          <StateView
            state={failure.state}
            change
            {...(failure.reference === undefined ? {} : { reference: failure.reference })}
          />
        )}
      </div>
      {data.kind === 'inactive' ? <ChangeInactive requestId={requestId} /> : null}
      {data.kind === 'none' ? <ChangeNoWorkOrder /> : null}
      {data.kind === 'unreadable' ? <ChangeUnreadable onRetry={retry} /> : null}
      {data.kind === 'change' ? (
        <ChangeDetails
          view={data.view}
          changePrices={data.changePrices}
          stale={state.stale}
          answered={notice?.kind === 'recorded' && notice.changeId === pendingId}
          onRetry={retry}
          scopeHref={ROUTES.serviceScope(requestId)}
          busy={busy || commands.pending !== undefined}
          confirming={open}
          onChoose={choose}
          onConfirm={() => {
            void confirm();
          }}
          onBack={back}
          confirmHeading={confirmHeading}
          answerButton={(answer) => (element) => {
            buttons.current[answer] = element;
          }}
        />
      ) : null}
      {/* once no change waits for an answer, the money lane says what is asked for next */}
      {data.kind === 'change' && pendingId === null ? (
        <NextMoneyStep
          requestId={requestId}
          work={{ id: data.workOrderId, outcome: data.view.outcome }}
        />
      ) : null}
      <p className="foot-links">
        <Link href={ROUTES.serviceScope(requestId)} data-testid="change-scope-link">
          See the work
        </Link>{' '}
        · <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </>
  );
}

export function ServiceScopeChangePage({ requestId }: { readonly requestId: string }) {
  return (
    <Protected>
      <h1>Change to the scope of work</h1>
      {isUuid(requestId) ? (
        <>
          <ScopeChangeScreen key={requestId} requestId={requestId} />
          <p className="foot-links">
            <Link href={ROUTES.diagnoseRequest(requestId)}>Back to your request</Link>
          </p>
        </>
      ) : (
        <StateView state="not_found" />
      )}
    </Protected>
  );
}
