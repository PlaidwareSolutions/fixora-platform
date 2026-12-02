import type { ApiClient } from '@fixora/api-client';

import { readRequest } from '../booking/request-view';
import { type ChangePrices, changePricesOf } from '../payment/change-price';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { type CompletedWorkView, parseCompletedWork } from './completion';
import { type WorkOutcome, workChanges, workCompleted } from './work-status';
import {
  type ChangeView,
  type CurrentWorkOrder,
  type ScopeView,
  parseApprovalStatus,
  parseServiceScope,
  readCurrentWorkOrder,
} from './read';

/**
 * The loads of the homeowner's service screens (FIX-HO-011 D-4, D-10; FIX-HO-012 D-9). Each is one
 * function of the API client so its calls per refresh are pinned by `load.test.ts` (lesson 8): the
 * request page adds ONE call (the work-order list); the scope screen makes FOUR (the request, the
 * list, the scope, the history); the change page THREE (the request, the list, the approval status; FIX-HO-022 adds no call);
 * the completion page (FIX-HO-014 D-4) TWO before completion and FIVE once the work is completed (the
 * request, the list, the findings, the parts, the outcome).
 * Nothing here decides anything the server did not say.
 */
type Caller = Pick<ApiClient, 'call'>;

/** The request states in which a technician is on the request (the FIX-HO-009 gating, unchanged). */
export const isActive = (outcome: string): boolean =>
  outcome === 'assigned' || outcome === 'scheduled';

/** The request page's read of the current work order (one call). */
export async function loadServiceWork(
  api: Caller,
  requestId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<CurrentWorkOrder>> {
  const answer = await api.call('listWorkOrdersForServiceRequest', {
    params: { requestId },
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!answer.ok) return answer;
  return { ok: true, data: readCurrentWorkOrder(answer.data, requestId) };
}

export type ServiceScope =
  /** The request has no technician on it now (not assigned or scheduled): no work order is shown. */
  | { readonly kind: 'inactive' }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'scope'; readonly workOrderId: string; readonly view: ScopeView };

/** The scope screen's read: the request, its current work order, then that work order's scope and history. */
export async function loadServiceScope(
  api: Caller,
  requestId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<ServiceScope>> {
  const extra = signal === undefined ? {} : { signal };
  const request = await api.call('getServiceRequest', {
    params: { requestId },
    correlationId,
    ...extra,
  });
  if (!request.ok) return request;
  const read = readRequest(request.data);
  if (read?.id.toLowerCase() !== requestId.toLowerCase()) {
    return { ok: true, data: { kind: 'unreadable' } };
  }
  if (!isActive(read.outcome)) return { ok: true, data: { kind: 'inactive' } };
  const work = await loadServiceWork(api, requestId, correlationId, signal);
  if (work === 'pending' || !work.ok) return work;
  if (work.data.kind !== 'work') return { ok: true, data: work.data };
  const workOrderId = work.data.id;
  const [current, history] = await Promise.all([
    api.call('getCurrentScope', { params: { workOrderId }, correlationId, ...extra }),
    api.call('getScopeHistory', { params: { workOrderId }, correlationId, ...extra }),
  ]);
  if (!current.ok) return current;
  if (!history.ok) return history;
  const parsed = parseServiceScope(current.data, history.data, workOrderId);
  return {
    ok: true,
    data: parsed.kind === 'scope' ? { kind: 'scope', workOrderId, view: parsed.view } : parsed,
  };
}

/**
 * Review N4: whether the scope screen keeps asking: while no work order exists yet, and while the
 * work order can still move (not closed or cancelled). An inactive request or an unreadable answer
 * starts no timer (the person's "Try again" reads it again).
 */
export function scopeRefreshes(data: ServiceScope): boolean {
  return data.kind === 'none' || (data.kind === 'scope' && workChanges(data.view.outcome));
}

export type ServiceChange =
  /** The request has no technician on it now (not assigned or scheduled): no work order is shown. */
  | { readonly kind: 'inactive' }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'change';
      readonly workOrderId: string;
      readonly view: ChangeView;
      /** FIX-HO-022: what the server sent of the waiting change's money; null while none waits. */
      readonly changePrices: ChangePrices | null;
    };

/** FIX-HO-012: the change page's read: the request, its current work order, then its approval status. */
export async function loadServiceChange(
  api: Caller,
  requestId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<ServiceChange>> {
  const extra = signal === undefined ? {} : { signal };
  const request = await api.call('getServiceRequest', {
    params: { requestId },
    correlationId,
    ...extra,
  });
  if (!request.ok) return request;
  const read = readRequest(request.data);
  if (read?.id.toLowerCase() !== requestId.toLowerCase()) {
    return { ok: true, data: { kind: 'unreadable' } };
  }
  if (!isActive(read.outcome)) return { ok: true, data: { kind: 'inactive' } };
  const work = await loadServiceWork(api, requestId, correlationId, signal);
  if (work === 'pending' || !work.ok) return work;
  if (work.data.kind !== 'work') return { ok: true, data: work.data };
  const workOrderId = work.data.id;
  const status = await api.call('getCustomerApprovalStatus', {
    params: { workOrderId },
    correlationId,
    ...extra,
  });
  if (!status.ok) return status;
  const parsed = parseApprovalStatus(status.data, workOrderId);
  if (parsed.kind !== 'change') return { ok: true, data: parsed };
  // FIX-HO-022 D-2: the same body through the money lane's allowlist; a body it cannot read whole,
  // or one that speaks of another change than the page shows, is unreadable as a whole
  const changePrices = changePricesOf(status.data, parsed.view.pending?.id ?? null);
  if (changePrices === undefined) return { ok: true, data: { kind: 'unreadable' } };
  return { ok: true, data: { kind: 'change', workOrderId, view: parsed.view, changePrices } };
}

/** D-9: the change page keeps asking while a work order may appear or can still move. */
export function changeRefreshes(data: ServiceChange): boolean {
  return data.kind === 'none' || (data.kind === 'change' && workChanges(data.view.outcome));
}

export type ServiceCompletion =
  /** The request has no technician on it now (not assigned or scheduled): no work order is shown. */
  | { readonly kind: 'inactive' }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' }
  /** The work order's state does not say the work is completed: the record is not read. */
  | { readonly kind: 'not_complete'; readonly workOrderId: string; readonly outcome: WorkOutcome }
  | {
      readonly kind: 'completed';
      readonly workOrderId: string;
      readonly outcome: WorkOutcome;
      readonly view: CompletedWorkView;
    };

/**
 * FIX-HO-014 D-4: the completion page's read: the request, its current work order, then, only once
 * the server's state says the work is completed, the creator's three reads of the technician's record
 * (a 403 from any of them is the server's refusal and is shown as such, never retried as another read).
 */
export async function loadServiceCompletion(
  api: Caller,
  requestId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<ServiceCompletion>> {
  const extra = signal === undefined ? {} : { signal };
  const request = await api.call('getServiceRequest', {
    params: { requestId },
    correlationId,
    ...extra,
  });
  if (!request.ok) return request;
  const read = readRequest(request.data);
  if (read?.id.toLowerCase() !== requestId.toLowerCase()) {
    return { ok: true, data: { kind: 'unreadable' } };
  }
  if (!isActive(read.outcome)) return { ok: true, data: { kind: 'inactive' } };
  const work = await loadServiceWork(api, requestId, correlationId, signal);
  if (work === 'pending' || !work.ok) return work;
  if (work.data.kind !== 'work') return { ok: true, data: work.data };
  const { id: workOrderId, outcome } = work.data;
  if (!workCompleted(outcome)) {
    return { ok: true, data: { kind: 'not_complete', workOrderId, outcome } };
  }
  const params = { workOrderId };
  const [findings, parts, recorded] = await Promise.all([
    api.call('getTechnicianFindingsAsHomeowner', { params, correlationId, ...extra }),
    api.call('getInstalledPartsAsHomeowner', { params, correlationId, ...extra }),
    api.call('getServiceOutcome', { params, correlationId, ...extra }),
  ]);
  if (!findings.ok) return findings;
  if (!parts.ok) return parts;
  if (!recorded.ok) return recorded;
  const parsed = parseCompletedWork(findings.data, parts.data, recorded.data, workOrderId);
  return {
    ok: true,
    data:
      parsed.kind === 'completed'
        ? { kind: 'completed', workOrderId, outcome, view: parsed.view }
        : { kind: 'unreadable' },
  };
}

/** D-8: the completion page keeps asking while a work order may appear or the work can still move. */
export function completionRefreshes(data: ServiceCompletion): boolean {
  if (data.kind === 'none') return true;
  if (data.kind === 'not_complete' || data.kind === 'completed') return workChanges(data.outcome);
  return false;
}
