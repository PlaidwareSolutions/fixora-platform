'use client';

import type { AnalysisStatusResponse } from '@fixora/api-client';
import { useEffect, useRef } from 'react';

import { useServices } from '../app-context';
import type { DataState } from '../property-dashboard/revalidating-load';
import { useRevalidatingLoad } from '../property-dashboard/use-revalidating-load';
import { nextRefreshMs, nextUnchanged } from './polling';

/**
 * The status of one case (FIX-HO-006 D1, D9): server data in component state only, refetched by
 * the rules of `useRevalidatingLoad` (a new key, return to the app, `online`, a retry) and, while
 * the step can still change, on a timer. The timer ends as soon as a step is final or waits for
 * the person, on a failure that is not retryable and when the screen goes. A read that fails keeps
 * the last status, marked stale, and never presents it as current.
 */

/** A status with the device's own clock at the read that brought it: display only, never compared. */
export interface LoadedStatus {
  readonly current: AnalysisStatusResponse;
  readonly at: Date;
}

export function useStatus(caseId: string): {
  readonly state: DataState<LoadedStatus>;
  readonly retry: () => void;
} {
  const { api, reporter } = useServices();
  const { state, retry } = useRevalidatingLoad<LoadedStatus>(async (correlationId) => {
    const answer = await api.call('getAnalysisStatus', {
      params: { diagnosticId: caseId },
      correlationId,
    });
    return answer.ok ? { ok: true, data: { current: answer.data, at: new Date() } } : answer;
  }, `status:${caseId}`);
  const seen = useRef<{ version: number; unchanged: number } | undefined>(undefined);
  const reportedStep = useRef<string | undefined>(undefined);
  const failedBefore = useRef(false);

  // bookkeeping on every settled read: the unchanged count, the display time, the two funnel events
  useEffect(() => {
    if (state.phase === 'success' && !state.stale) {
      seen.current = nextUnchanged(seen.current, state.data.current.version);
      if (reportedStep.current !== state.data.current.step) {
        reportedStep.current = state.data.current.step;
        reporter.report({
          kind: 'funnel',
          name: 'diagnostic_status_viewed',
          route: window.location.pathname,
          state: state.data.current.step,
        });
      }
      if (failedBefore.current) {
        failedBefore.current = false;
        reporter.report({
          kind: 'funnel',
          name: 'diagnostic_status_recovered',
          route: window.location.pathname,
          state: state.data.current.step,
        });
      }
    } else if (state.phase === 'success' || state.phase === 'error') {
      failedBefore.current = true;
      // a failed refresh also lengthens the wait, so a service that is down is not asked every few seconds
      if (state.phase === 'success') {
        seen.current = nextUnchanged(seen.current, state.data.current.version);
      }
    }
  }, [state, reporter]);

  // the next refresh: only while the step can still change, and not while the tab is hidden (the
  // return to the app asks again by itself)
  useEffect(() => {
    const delay = nextRefreshMs(
      state.phase === 'success' ? { phase: 'success', data: state.data.current } : state,
      seen.current?.unchanged ?? 0,
    );
    if (delay === undefined) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') retry();
    }, delay);
    return () => {
      window.clearTimeout(timer);
    };
  }, [state, retry]);

  return { state, retry };
}
