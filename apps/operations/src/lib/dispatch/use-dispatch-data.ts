'use client';

import type {
  DispatchExceptionsResponse,
  MatchCandidatesResponse,
  WorkOrderResponse,
} from '@fixora/api-client';
import { useCallback } from 'react';

import { useReviewDeps } from '../review/use-review-data';
import {
  type Loaded as SharedLoaded,
  type ReadState as SharedReadState,
  useRead as useSharedRead,
} from '../use-read';
import {
  type DispatchDeps,
  type DispatchResult,
  readCandidates,
  readExceptions,
  readWorkOrders,
} from './dispatch-api';
import type { DispatchRefusal } from './refusals';

/**
 * The reads of the dispatch screens (FIX-OPSW-006 D-3), through the shared `useRead` (`../use-read`,
 * moved there unchanged by FIX-OPSW-002 for the queue screens): read on open, on visibility, when
 * back online and on a refresh, with no timer (OD-W8-20); a failed re-read is `stale` and switches
 * actions off. Nothing is cached anywhere else.
 */

export type DispatchException = DispatchExceptionsResponse['exceptions'][number];
export type MatchCandidate = MatchCandidatesResponse['candidates'][number];

export const useDispatchDeps = (): DispatchDeps | undefined => useReviewDeps();

export type Loaded<T> = SharedLoaded<T, DispatchRefusal>;
export type ReadState<T> = SharedReadState<T, DispatchRefusal>;

/** The error report of a failed dispatch read (unchanged by the move to `useRead`). */
const DISPATCH_READ_REPORT = Object.freeze({
  name: 'dispatch_load_failed',
  route: '/ops/dispatch',
});

function useRead<T>(
  deps: DispatchDeps | undefined,
  read: ((deps: DispatchDeps) => Promise<DispatchResult<T>>) | undefined,
  onSuccess?: (data: T) => void,
): ReadState<T> {
  return useSharedRead(deps, read, DISPATCH_READ_REPORT, onSuccess);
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
