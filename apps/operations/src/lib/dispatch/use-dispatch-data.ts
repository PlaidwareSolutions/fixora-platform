'use client';

import type {
  DispatchRequestResponse,
  MatchCandidatesResponse,
  WorkOrderResponse,
} from '@fixora/api-client';
import { useCallback } from 'react';

import { WORK_ORDER_STAFF_READ_PERMISSION, holdsAny } from '../access';
import { useReviewDeps } from '../review/use-review-data';
import { useShell } from '../shell-context';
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
  readRequest,
  readWorkOrders,
} from './dispatch-api';
import type { DispatchRefusal } from './refusals';

/**
 * The reads of the dispatch screens (FIX-OPSW-006 D-3), through the shared `useRead` (`../use-read`,
 * moved there unchanged by FIX-OPSW-002 for the queue screens): read on open, on visibility, when
 * back online and on a refresh, with no timer (OD-W8-20); a failed re-read is `stale` and switches
 * actions off. Nothing is cached anywhere else.
 */

export type DispatchException = DispatchRequestResponse;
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
): ReadState<T> {
  return useSharedRead(deps, read, DISPATCH_READ_REPORT);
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
  /** The request as the server read it now, whatever its state and whether or not it is listed. */
  readonly request: DispatchRequestResponse;
  readonly candidates: readonly MatchCandidate[];
  /** The work orders, or `not_permitted` when this account may not see them. */
  readonly workOrders: readonly WorkOrderResponse[] | 'not_permitted';
}

/**
 * Every read of one request's workbench, all or nothing (D-3), with one exception (G-OPSW-006-6, A):
 * an account without `work-order.staff-read` still gets the request and the candidates, and is told
 * that the work orders are hidden. Without the key they are not asked for: a request known to be
 * refused would count among the server's denials. The server still decides: its refusal for exactly the
 * missing permission is taken the same way, for a key withdrawn meanwhile. Any other failed read, a
 * refusal of the other two included, still fails the workbench.
 */
export async function readDispatchWorkbench(
  deps: DispatchDeps,
  requestId: string,
  /** Whether the server's list for this session holds `work-order.staff-read`. */
  mayReadWorkOrders: boolean,
): Promise<DispatchResult<DispatchWorkbenchData>> {
  const [request, candidates, workOrders] = await Promise.all([
    readRequest(deps, requestId),
    readCandidates(deps, requestId),
    mayReadWorkOrders ? readWorkOrders(deps, requestId) : undefined,
  ]);
  // the first refusal wins, in a fixed order, so the screen names one cause
  if (!request.ok) return request;
  if (!candidates.ok) return candidates;
  if (workOrders?.ok === false && workOrders.refusal.permissionMissing !== true) return workOrders;
  return {
    ok: true,
    replayed: false,
    data: {
      request: request.data,
      candidates: candidates.data.candidates,
      workOrders: workOrders?.ok === true ? workOrders.data.work_orders : 'not_permitted',
    },
  };
}

/** The latest run's answer only: a read superseded by a refresh is discarded (`useRead`). */
export function useDispatchWorkbench(
  requestId: string | undefined,
): ReadState<DispatchWorkbenchData> {
  const deps = useDispatchDeps();
  const { permissions = [] } = useShell();
  const mayReadWorkOrders = holdsAny(permissions, WORK_ORDER_STAFF_READ_PERMISSION);
  const read = useCallback(
    (d: DispatchDeps) =>
      requestId === undefined
        ? Promise.resolve<DispatchResult<DispatchWorkbenchData>>({
            ok: false,
            refusal: { id: 'request_not_found', effect: 'keep', reference: '' },
          })
        : readDispatchWorkbench(d, requestId, mayReadWorkOrders),
    [requestId, mayReadWorkOrders],
  );
  return useRead(deps, read);
}
