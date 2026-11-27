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
import { changeRefreshes, loadServiceChange } from '../../lib/service-work/load';
import { POLL } from '../../lib/status/polling';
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
} from './scope-change-view';

/**
 * `/service/[requestId]/scope-change` (FIX-HO-012): the pending scope change of the request's current
 * work order and, when the server says so, the reader's answer to it. Polled while the work can
 * still move and no answer is being sent (D-9: three reads per refresh). An answer is sent once per
 * intent (D-8); the outcome is shown only from the server's answer, and a conflict re-reads (D-4).
 */
function ScopeChangeScreen({ requestId }: { readonly requestId: string }) {
  const { api } = useServices();
  const status = useSessionStatus();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceChange(api, requestId, correlationId, signal),
    `service-scope-change:${requestId}`,
  );
  const commands = useCommandBook(retry);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(undefined);
  const [stepUp, setStepUp] = useState(false);
  const [failure, setFailure] = useState<
    { readonly state: ViewState; readonly reference?: string } | undefined
  >(undefined);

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

  async function answer(chosen: Answer): Promise<void> {
    if (data.kind !== 'change' || data.view.pending === null) return;
    // D-8: a second tap in the same tick, or while a send is in flight, sends nothing
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    setStepUp(false);
    setFailure(undefined);
    const change = data.view.pending;
    const workOrderId = data.workOrderId;
    const outcome = await commands.run(
      decisionStep(change),
      decisionPayload(chosen, change),
      (intent) => sendDecision(api, workOrderId, change, chosen, intent),
    );
    const result = settleDecision(outcome, chosen);
    sending.current = false;
    setBusy(false);
    if (result.kind === 'recorded') {
      setNotice({ kind: 'recorded', answer: result.answer });
      retry();
    } else if (result.kind === 'conflict') {
      // the command book already re-read the page (never an overwrite)
      setNotice({ kind: 'conflict' });
    } else if (result.kind === 'step_up') {
      setStepUp(true);
    } else {
      setFailure({
        state: result.state,
        ...(result.reference === undefined ? {} : { reference: result.reference }),
      });
    }
  }

  return (
    <>
      {stepUp && status === 'session_expired' ? <DecisionStepUp /> : null}
      <DecisionNotice notice={notice} />
      {failure === undefined ? null : (
        <StateView
          state={failure.state}
          {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        />
      )}
      {data.kind === 'inactive' ? <ChangeInactive requestId={requestId} /> : null}
      {data.kind === 'none' ? <ChangeNoWorkOrder /> : null}
      {data.kind === 'unreadable' ? <ChangeUnreadable onRetry={retry} /> : null}
      {data.kind === 'change' ? (
        <ChangeDetails
          view={data.view}
          stale={state.stale}
          onRetry={retry}
          scopeHref={ROUTES.serviceScope(requestId)}
          busy={busy || commands.pending !== undefined}
          onAnswer={(chosen) => {
            void answer(chosen);
          }}
        />
      ) : null}
      <p>
        <Link href={ROUTES.serviceScope(requestId)} data-testid="change-scope-link">
          See the scope of work
        </Link>{' '}
        · <Link href={ROUTES.diagnoseRequest(requestId)}>Back to your request</Link> ·{' '}
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </>
  );
}

export function ServiceScopeChangePage({ requestId }: { readonly requestId: string }) {
  return (
    <Protected>
      <h1>Change to the scope of work</h1>
      {isUuid(requestId) ? (
        <ScopeChangeScreen key={requestId} requestId={requestId} />
      ) : (
        <StateView state="not_found" />
      )}
    </Protected>
  );
}
