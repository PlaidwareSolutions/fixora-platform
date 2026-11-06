'use client';

import { useEffect, useRef } from 'react';

import { useServices } from '../app-context';
import type { DataState } from '../property-dashboard/revalidating-load';
import { useRevalidatingLoad } from '../property-dashboard/use-revalidating-load';
import { viewOf } from '../status/steps';
import { type Loaded, loadResult } from './load';
import { resultRefreshMs } from './refresh';

export type { Loaded } from './load';

/** The three closed values the funnel events carry. */
export type ResultKind = 'ready' | 'not_ready' | 'stopped';

export function kindOf(loaded: Loaded): ResultKind {
  if (loaded.kind === 'result') return 'ready';
  if (loaded.kind === 'neutral') return 'not_ready';
  return viewOf(loaded.status.step).kind === 'stop' ? 'stopped' : 'not_ready';
}

/**
 * The result of one case (FIX-HO-007 D3, D5, D9): the server's status first, because the stop and
 * its wording live there (a stopped case is never served a result), then the result read only when
 * the step is `READY`. Server data in component state only (no storage, no shared cache); refetched
 * by the rules of `useRevalidatingLoad` (a new key, return to the app, `online`, a retry); a read
 * that fails with a retryable error keeps the last result, marked stale, with its safety text. One
 * revalidation every `resultRefreshMs` while the page is visible (a stop recorded while a result is
 * on screen must replace it), none while hidden and none once a stop is shown. A stale offline copy
 * cannot learn of a later stop; it is labelled as possibly out of date.
 */
export function useResult(caseId: string): {
  readonly state: DataState<Loaded>;
  readonly retry: () => void;
} {
  const { api, reporter } = useServices();
  const { state, retry } = useRevalidatingLoad<Loaded>(
    (correlationId) => loadResult(api, caseId, correlationId),
    `result:${caseId}`,
  );
  const reported = useRef<ResultKind | undefined>(undefined);

  // the funnel: the kind of screen shown once per kind reached, and that the safety text was shown
  useEffect(() => {
    if (state.phase !== 'success' || state.stale) return;
    const kind = kindOf(state.data);
    if (reported.current === kind) return;
    reported.current = kind;
    reporter.report({
      kind: 'funnel',
      name: 'diagnostic_result_viewed',
      route: window.location.pathname,
      state: kind,
    });
    if (kind === 'ready' || kind === 'stopped') {
      reporter.report({
        kind: 'funnel',
        name: 'diagnostic_result_safety_shown',
        route: window.location.pathname,
        state: kind === 'ready' ? 'standing' : 'stop',
      });
    }
  }, [state, reporter]);

  // one revalidation per interval while the page is visible; a stop ends it
  useEffect(() => {
    const delay = resultRefreshMs(
      state.phase === 'success'
        ? { phase: 'success', stopped: kindOf(state.data) === 'stopped' }
        : state,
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
