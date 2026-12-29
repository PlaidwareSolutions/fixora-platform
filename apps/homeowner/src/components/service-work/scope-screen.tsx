'use client';

import { isUuid } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect } from 'react';

import { useServices } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { loadServiceScope, scopeRefreshes } from '../../lib/service-work/load';
import { POLL } from '../../lib/status/polling';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import { ScopeDetails, ScopeInactive, ScopeNoWorkOrder, ScopeUnreadable } from './scope-view';

/**
 * `/service/[requestId]/scope` (FIX-HO-011): the technician-confirmed scope of the request's current
 * work order, its versions and the plain-words work status, all from the server. Polled while the
 * work can still move (D-10: four reads per refresh). A refusal is the shared neutral state.
 */
function ScopeScreen({ requestId }: { readonly requestId: string }) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceScope(api, requestId, correlationId, signal),
    `service-scope:${requestId}`,
  );
  const moving = state.phase === 'success' && scopeRefreshes(state.data);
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
      {data.kind === 'inactive' ? <ScopeInactive requestId={requestId} /> : null}
      {data.kind === 'none' ? <ScopeNoWorkOrder /> : null}
      {data.kind === 'unreadable' ? <ScopeUnreadable onRetry={retry} /> : null}
      {data.kind === 'scope' ? (
        <ScopeDetails
          view={data.view}
          stale={state.stale}
          onRetry={retry}
          changeHref={ROUTES.serviceScopeChange(requestId)}
          completeHref={ROUTES.serviceComplete(requestId)}
        />
      ) : null}
      <p className="foot-links">
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
    </>
  );
}

export function ServiceScopePage({ requestId }: { readonly requestId: string }) {
  return (
    <Protected>
      <h1>The work</h1>
      <p className="lead">What your technician confirmed for this visit, in their own words.</p>
      {isUuid(requestId) ? (
        <>
          <ScopeScreen key={requestId} requestId={requestId} />
          <p className="foot-links">
            <Link href={ROUTES.diagnoseRequest(requestId)} data-testid="scope-request-link">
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
