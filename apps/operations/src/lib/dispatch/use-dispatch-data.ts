'use client';

import type {
  DispatchExceptionsResponse,
  MatchCandidatesResponse,
  WorkOrderResponse,
} from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { useReviewDeps } from '../review/use-review-data';
import {
  type DispatchDeps,
  type DispatchResult,
  readCandidates,
  readExceptions,
  readWorkOrders,
} from './dispatch-api';
import type { DispatchRefusal } from './refusals';

/**
 * The reads of the dispatch screens (FIX-OPSW-006 D-3). Read when the screen opens, when the tab
 * becomes visible again, when the browser comes back online and on a refresh; there is no timer
 * (OD-W8-20). A failed re-read keeps what is shown and says so (`stale`), and actions are switched off
 * until a read answers again. While the browser is offline actions are off too, and coming back online
 * reads again before they return (specification section 11, amendment A-43). Nothing is cached
 * anywhere else.
 */

export type DispatchException = DispatchExceptionsResponse['exceptions'][number];
export type MatchCandidate = MatchCandidatesResponse['candidates'][number];

export const useDispatchDeps = (): DispatchDeps | undefined => useReviewDeps();

function useRefreshTriggers(refresh: () => void): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    const onOnline = (): void => {
      setOffline(false);
      refresh();
    };
    const onOffline = (): void => {
      setOffline(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refresh]);
  return offline;
}

export type Loaded<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly data: T; readonly stale?: DispatchRefusal }
  | { readonly phase: 'failed'; readonly refusal: DispatchRefusal };

export interface ReadState<T> {
  readonly state: Loaded<T>;
  readonly refresh: () => void;
  /** A read is in flight. */
  readonly busy: boolean;
  readonly offline: boolean;
}

/** One read that may be repeated; the latest answer wins, a failure after a success is `stale`. */
function useRead<T>(
  deps: DispatchDeps | undefined,
  read: ((deps: DispatchDeps) => Promise<DispatchResult<T>>) | undefined,
  onSuccess?: (data: T) => void,
): ReadState<T> {
  const { reporter } = useServices();
  const [state, setState] = useState<Loaded<T>>({ phase: 'loading' });
  const [tick, setTick] = useState(0);
  const [answered, setAnswered] = useState(-1);
  const latest = useRef(0);
  // the caller's success callback, kept current without restarting the read
  const succeeded = useRef(onSuccess);
  useEffect(() => {
    succeeded.current = onSuccess;
  }, [onSuccess]);
  const refresh = useCallback(() => {
    // review N-C: a read already in flight is superseded at once, not when the next one starts, so
    // a read started before a command can never answer (or judge the command's answer) after it
    latest.current += 1;
    setTick((value) => value + 1);
  }, []);
  const offline = useRefreshTriggers(refresh);

  useEffect(() => {
    if (deps === undefined || read === undefined) return;
    const run = ++latest.current;
    void read(deps).then((result) => {
      if (run !== latest.current) return;
      setAnswered(tick);
      if (result.ok) {
        setState({ phase: 'ready', data: result.data });
        succeeded.current?.(result.data);
        return;
      }
      const { refusal } = result;
      reporter.report({
        kind: 'error',
        name: 'dispatch_load_failed',
        route: '/ops/dispatch',
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setState((previous) =>
        previous.phase === 'ready'
          ? { phase: 'ready', data: previous.data, stale: refusal }
          : { phase: 'failed', refusal },
      );
    });
  }, [deps, read, tick, reporter]);

  return { state, refresh, busy: deps !== undefined && answered !== tick, offline };
}

/** The open exceptions, as the server listed them. */
export function useExceptions(): ReadState<readonly DispatchException[]> {
  const deps = useDispatchDeps();
  const read = useCallback(
    (d: DispatchDeps) =>
      readExceptions(d).then((result): DispatchResult<readonly DispatchException[]> =>
        result.ok ? { ok: true, replayed: false, data: result.data.exceptions } : result,
      ),
    [],
  );
  return useRead(deps, read);
}

export interface DispatchWorkbenchData {
  /** The request's entry in the open exceptions, or `undefined` when the server does not list it. */
  readonly entry: DispatchException | undefined;
  readonly candidates: readonly MatchCandidate[];
  readonly workOrders: readonly WorkOrderResponse[];
}

/** Every read of one request's workbench, all or nothing (D-3). */
export async function readDispatchWorkbench(
  deps: DispatchDeps,
  requestId: string,
): Promise<DispatchResult<DispatchWorkbenchData>> {
  const [exceptions, candidates, workOrders] = await Promise.all([
    readExceptions(deps),
    readCandidates(deps, requestId),
    readWorkOrders(deps, requestId),
  ]);
  // the first refusal wins, in a fixed order, so the screen names one cause
  if (!exceptions.ok) return exceptions;
  if (!candidates.ok) return candidates;
  if (!workOrders.ok) return workOrders;
  return {
    ok: true,
    replayed: false,
    data: {
      entry: exceptions.data.exceptions.find((e) => e.service_request_id === requestId),
      candidates: candidates.data.candidates,
      workOrders: workOrders.data.work_orders,
    },
  };
}

/**
 * `onSuccess` runs for every successful read of the latest run only (a read superseded by a refresh
 * reports nothing), so a command's answer is judged only by reads started after it (review I-1).
 */
export function useDispatchWorkbench(
  requestId: string | undefined,
  onSuccess?: (data: DispatchWorkbenchData) => void,
): ReadState<DispatchWorkbenchData> {
  const deps = useDispatchDeps();
  const read = useCallback(
    (d: DispatchDeps) =>
      requestId === undefined
        ? Promise.resolve<DispatchResult<DispatchWorkbenchData>>({
            ok: false,
            refusal: { id: 'request_not_found', effect: 'keep', reference: '' },
          })
        : readDispatchWorkbench(d, requestId),
    [requestId],
  );
  return useRead(deps, read, onSuccess);
}
