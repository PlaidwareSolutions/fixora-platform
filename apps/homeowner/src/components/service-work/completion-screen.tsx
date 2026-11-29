'use client';

import { isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect } from 'react';

import { useServices } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { completionRefreshes, loadServiceCompletion } from '../../lib/service-work/load';
import { POLL } from '../../lib/status/polling';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import {
  CompletedWork,
  CompletionInactive,
  CompletionNoWorkOrder,
  CompletionUnreadable,
  NotComplete,
} from './completion-view';

/**
 * `/service/[requestId]/complete` (FIX-HO-014 Part 1): the technician's record of the completed work
 * of the request's current work order, read-only (the OD-W7-07 placeholder screen). Who may read it
 * is the server's (OD-W7-09 placeholder C: the request's creator); a refusal is the shared neutral
 * state. Polled while the work can still move (D-8); nothing is sent and nothing is stored.
 */
function CompletionScreen({ requestId }: { readonly requestId: string }) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceCompletion(api, requestId, correlationId, signal),
    `service-complete:${requestId}`,
  );
  const moving = state.phase === 'success' && completionRefreshes(state.data);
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
  return (
    <>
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
        />
      ) : null}
      <p>
        <Link href={ROUTES.diagnoseRequest(requestId)} data-testid="completion-request-link">
          Back to your request
        </Link>{' '}
        · <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </>
  );
}

export function ServiceCompletionPage({ requestId }: { readonly requestId: string }) {
  return (
    <Protected>
      <h1>Completed work</h1>
      {isUuid(requestId) ? (
        <CompletionScreen key={requestId} requestId={requestId} />
      ) : (
        <StateView state="not_found" />
      )}
    </Protected>
  );
}
