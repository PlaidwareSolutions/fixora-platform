import type { ApiClient } from '@fixora/api-client';

import { readRequest } from '../booking/request-view';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { isActive, loadServiceWork } from '../service-work/load';
import { workChanges } from '../service-work/work-status';
import {
  type AuthorizedScopeView,
  type PaymentView,
  type RaiseView,
  parseAuthorizedScope,
  parsePayment,
  parsePaymentStatus,
} from './read';

/**
 * The payment page's read (FIX-HO-013 D-2): the request (the FIX-HO-009 gating), its current work
 * order (FIX-HO-011 D-1), the newest payment's status; then, only when the server answered the
 * status (the payer, OD-W6-18 A), the current scope and, when a payment exists, the payment. A 403 on
 * the status ends the read as the server's refusal: nothing else is asked. FOUR calls per refresh
 * with no payment, FIVE with one (pinned by `load.test.ts`). Nothing here decides anything.
 */
type Caller = Pick<ApiClient, 'call'>;

export type ServicePayment =
  /** The request has no technician on it now (not assigned or scheduled). */
  | { readonly kind: 'inactive' }
  /** The server lists no work order for the request yet. */
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'payment';
      readonly workOrderId: string;
      /** Whether the work order can still move (FIX-HO-011's rule; polls while no payment exists). */
      readonly workMoves: boolean;
      /** The scope being authorized, or null while no version is current. */
      readonly scope: AuthorizedScopeView | null;
      /** The newest payment, or null while none exists. */
      readonly payment: PaymentView | null;
      /** Whether the hold can be raised to a newly approved price, as the server states it (H-5). */
      readonly raise: RaiseView | null;
    };

export async function loadServicePayment(
  api: Caller,
  requestId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<ServicePayment>> {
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
  const params = { workOrderId };
  // the payer's own read first: anyone else is refused here and learns nothing more
  const status = await api.call('getPaymentStatus', { params, correlationId, ...extra });
  if (!status.ok) return status;
  const parsedStatus = parsePaymentStatus(status.data, workOrderId);
  if (parsedStatus.kind === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  const [scope, payment] = await Promise.all([
    api.call('getCurrentScope', { params, correlationId, ...extra }),
    parsedStatus.kind === 'payment'
      ? api.call('getPayment', {
          params: { paymentId: parsedStatus.id },
          correlationId,
          ...extra,
        })
      : Promise.resolve(undefined),
  ]);
  if (!scope.ok) return scope;
  const parsedScope = parseAuthorizedScope(scope.data, workOrderId);
  if (parsedScope.kind === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  let view: PaymentView | null = null;
  if (payment !== undefined && parsedStatus.kind === 'payment') {
    if (!payment.ok) return payment;
    const parsed = parsePayment(payment.data, parsedStatus.id, workOrderId);
    if (parsed.kind === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
    view = parsed.view;
  }
  return {
    ok: true,
    data: Object.freeze({
      kind: 'payment',
      workOrderId,
      workMoves: workChanges(work.data.outcome),
      scope: parsedScope.view,
      payment: view,
      raise: parsedStatus.kind === 'payment' ? parsedStatus.raise : null,
    }),
  };
}
