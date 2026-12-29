import { type ApiClient, classifyFailure } from '@fixora/api-client';

import { readRequest } from '../booking/request-view';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { isActive, loadServiceWork } from '../service-work/load';
import { workChanges } from '../service-work/work-status';
import {
  type AuthorizedScopeView,
  type PaymentState,
  type PaymentView,
  type RaiseView,
  parseAuthorizedScope,
  parsePayment,
  parsePaymentStatus,
} from './read';
import { copyKey } from './status';

/**
 * The payment page's read (FIX-HO-013 D-2): the request (the FIX-HO-009 gating), its current work
 * order (FIX-HO-011 D-1), the newest payment's status; then, only when the server answered the
 * status (the payer, OD-W6-18 A), the current scope and, when a payment exists, the payment. A 403 on
 * the status ends the read as the server's refusal: nothing else is asked. FOUR calls per refresh
 * with no payment, FIVE with one (pinned by `load.test.ts`). Nothing here decides anything.
 *
 * FIX-COM-005 box 4: a job that ended unfinished may have been charged, and then nobody is on the request
 * or a new work order took its place. The person is told all the same, so every ended work order's status is
 * asked for too, and its payment where the card was, or is being, charged.
 */
type Caller = Pick<ApiClient, 'call'>;

export type ServicePayment =
  /** The request has no technician on it now (not assigned or scheduled), and nothing below applies. */
  | { readonly kind: 'inactive' }
  /** The same, but the card was, or is being, charged for work on it that was not completed. */
  | { readonly kind: 'ended'; readonly charges: readonly PaymentView[] }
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
      /** The charges for unfinished work of this request's earlier work orders, oldest first. */
      readonly earlier: readonly PaymentView[];
    };

/** The states a payment can have once its card was asked to be charged. */
const CHARGED: ReadonlySet<PaymentState> = new Set<PaymentState>([
  'CAPTURE_PENDING',
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
]);

/** The payments of ended work orders that carry a charge for unfinished work, or one that a person checks. */
async function unfinishedCharges(
  api: Caller,
  workOrderIds: readonly string[],
  extra: { readonly correlationId: string; readonly signal?: AbortSignal },
): Promise<LoadAnswer<readonly PaymentView[] | 'unreadable'>> {
  const found: PaymentView[] = [];
  for (const workOrderId of workOrderIds) {
    const status = await api.call('getPaymentStatus', { params: { workOrderId }, ...extra });
    if (!status.ok) return status;
    const parsed = parsePaymentStatus(status.data, workOrderId);
    if (parsed.kind === 'unreadable') return { ok: true, data: 'unreadable' };
    if (parsed.kind === 'none' || !CHARGED.has(parsed.state)) continue;
    const payment = await api.call('getPayment', { params: { paymentId: parsed.id }, ...extra });
    if (!payment.ok) return payment;
    const read = parsePayment(payment.data, parsed.id, workOrderId);
    if (read.kind === 'unreadable') return { ok: true, data: 'unreadable' };
    // a charge that a person checks has no amount yet, and is told all the same
    if (read.view.unfinishedCharge !== null || copyKey(read.view) === 'chargeChecking') {
      found.push(read.view);
    }
  }
  return { ok: true, data: Object.freeze(found) };
}

const refused = (answer: LoadAnswer<unknown>): boolean =>
  answer !== 'pending' &&
  !answer.ok &&
  ['forbidden', 'not_found'].includes(classifyFailure(answer.failure));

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
  if (!isActive(read.outcome)) return loadEndedWork(api, requestId, { correlationId, ...extra });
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
  const earlier = await unfinishedCharges(api, work.data.earlierIds, { correlationId, ...extra });
  if (earlier === 'pending' || !earlier.ok) return earlier;
  if (earlier.data === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  return {
    ok: true,
    data: Object.freeze({
      kind: 'payment',
      workOrderId,
      workMoves: workChanges(work.data.outcome),
      scope: parsedScope.view,
      payment: view,
      raise: parsedStatus.kind === 'payment' ? parsedStatus.raise : null,
      earlier: earlier.data,
    }),
  };
}

/** Nobody is on the request now: only a charge for work that was not completed is still shown. */
async function loadEndedWork(
  api: Caller,
  requestId: string,
  extra: { readonly correlationId: string; readonly signal?: AbortSignal },
): Promise<LoadAnswer<ServicePayment>> {
  const inactive = { ok: true, data: { kind: 'inactive' } } as const;
  const work = await loadServiceWork(api, requestId, extra.correlationId, extra.signal);
  // somebody who may not read the work or its payment learns nothing about a charge
  if (refused(work)) return inactive;
  if (work === 'pending' || !work.ok) return work;
  if (work.data.kind === 'none') return inactive;
  if (work.data.kind === 'unreadable') return { ok: true, data: work.data };
  const charges = await unfinishedCharges(api, [...work.data.earlierIds, work.data.id], extra);
  if (refused(charges)) return inactive;
  if (charges === 'pending' || !charges.ok) return charges;
  if (charges.data === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  return charges.data.length === 0
    ? inactive
    : { ok: true, data: Object.freeze({ kind: 'ended', charges: charges.data }) };
}
