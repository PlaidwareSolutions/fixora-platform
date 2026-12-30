import { type ApiClient, classifyFailure, isRetryable } from '@fixora/api-client';

import { readRequest } from '../booking/request-view';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { isActive, loadServiceWork } from '../service-work/load';
import { workChanges } from '../service-work/work-status';
import {
  type AuthorizedScopeView,
  type PaymentView,
  type RaiseView,
  type StatusAnswer,
  parseAuthorizedScope,
  parsePayment,
  parsePaymentStatus,
} from './read';
import { pastStanding } from './status';

/**
 * The payment page's read (FIX-HO-013 D-2): the request (the FIX-HO-009 gating), its current work
 * order (FIX-HO-011 D-1), the newest payment's status; then, only when the server answered the
 * status (the payer, OD-W6-18 A), the current scope and, when a payment exists, the payment. A 403 on
 * the status ends the read as the server's refusal: nothing else is asked. FOUR calls per refresh
 * with no payment, FIVE with one (pinned by `load.test.ts`), and one more for each earlier payment of the same work
 * that was found charged (G-COM-005-16). THREE more, once, when the payment moved after a status that says a new
 * hold is awaited. Nothing here decides anything.
 *
 * FIX-COM-005 box 4: a job that ended may have been charged, and then nobody is on the request or a new work
 * order took its place. The person is told all the same, and goes on being told when what Fixora records of it
 * changes, so every ended work order's status is asked for too, and its payment where a card was used.
 */
type Caller = Pick<ApiClient, 'call'>;

export type ServicePayment =
  /** The request has no technician on it now (not assigned or scheduled), and nothing below applies. */
  | { readonly kind: 'inactive' }
  /** The same, but a card was used for its work: what became of each hold and charge. */
  | { readonly kind: 'ended'; readonly past: readonly PaymentView[] }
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
      /** The payments of this request's earlier work orders whose card was used, oldest first. */
      readonly earlier: readonly PaymentView[];
      /** Payments of this same work that had ended and were found charged (G-COM-005-16), oldest first. */
      readonly beside: readonly PaymentView[];
    };

/** The payments of ended work orders whose card was held or charged, or that a person checks (`pastStanding`). */
async function pastPayments(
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
    if (parsed.kind === 'none') continue;
    const views = await readPayments(api, workOrderId, [...parsed.chargedBeside, parsed.id], extra);
    if (views === 'pending' || !views.ok || views.data === 'unreadable') return views;
    found.push(...views.data.filter((view) => pastStanding(view) !== null));
  }
  return { ok: true, data: Object.freeze(found) };
}

/** The payments of one work order by their ids, in that order. */
async function readPayments(
  api: Caller,
  workOrderId: string,
  paymentIds: readonly string[],
  extra: { readonly correlationId: string; readonly signal?: AbortSignal },
): Promise<LoadAnswer<readonly PaymentView[] | 'unreadable'>> {
  const views: PaymentView[] = [];
  for (const paymentId of paymentIds) {
    const payment = await api.call('getPayment', { params: { paymentId }, ...extra });
    if (!payment.ok) return payment;
    const read = parsePayment(payment.data, paymentId, workOrderId);
    if (read.kind === 'unreadable') return { ok: true, data: 'unreadable' };
    views.push(read.view);
  }
  return { ok: true, data: Object.freeze(views) };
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
  let now = await readCurrent(api, workOrderId, { correlationId, ...extra });
  // the provider answered between the two reads: once more, so "waiting" never stands beside the new hold
  if (now !== 'pending' && now.ok && now.data !== 'unreadable' && movedWhileWaiting(now.data)) {
    const again = await readCurrent(api, workOrderId, { correlationId, ...extra });
    // a second read that failed takes nothing away: the first one is shown. A refusal or a sign-out stands
    const failed =
      again !== 'pending' && (again.ok ? again.data === 'unreadable' : isRetryable(again.failure));
    if (!failed) now = again;
  }
  if (now === 'pending' || !now.ok) return now;
  if (now.data === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  const { status, scope, payment } = now.data;
  const earlier = await pastPayments(api, work.data.earlierIds, { correlationId, ...extra });
  if (earlier === 'pending' || !earlier.ok) return earlier;
  if (earlier.data === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  const besideIds = status.kind === 'payment' ? status.chargedBeside : [];
  const beside = await readPayments(api, workOrderId, besideIds, { correlationId, ...extra });
  if (beside === 'pending' || !beside.ok) return beside;
  if (beside.data === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  return {
    ok: true,
    data: Object.freeze({
      kind: 'payment',
      workOrderId,
      workMoves: workChanges(work.data.outcome),
      scope,
      payment,
      raise: status.kind === 'payment' ? status.raise : null,
      earlier: earlier.data,
      beside: beside.data,
    }),
  };
}

interface CurrentPayment {
  readonly status: Exclude<StatusAnswer, { readonly kind: 'unreadable' }>;
  readonly scope: AuthorizedScopeView | null;
  readonly payment: PaymentView | null;
}

const movedWhileWaiting = ({ status, payment }: CurrentPayment): boolean =>
  status.kind === 'payment' &&
  status.raise?.standing === 'WAITING' &&
  payment !== null &&
  payment.version !== status.raise.version;

/** The status of the newest payment, then the scope and that payment. */
async function readCurrent(
  api: Caller,
  workOrderId: string,
  extra: { readonly correlationId: string; readonly signal?: AbortSignal },
): Promise<LoadAnswer<CurrentPayment | 'unreadable'>> {
  const params = { workOrderId };
  // the payer's own read first: anyone else is refused here and learns nothing more
  const status = await api.call('getPaymentStatus', { params, ...extra });
  if (!status.ok) return status;
  const parsedStatus = parsePaymentStatus(status.data, workOrderId);
  if (parsedStatus.kind === 'unreadable') return { ok: true, data: 'unreadable' };
  const [scope, payment] = await Promise.all([
    api.call('getCurrentScope', { params, ...extra }),
    parsedStatus.kind === 'payment'
      ? api.call('getPayment', {
          params: { paymentId: parsedStatus.id },
          ...extra,
        })
      : Promise.resolve(undefined),
  ]);
  if (!scope.ok) return scope;
  const parsedScope = parseAuthorizedScope(scope.data, workOrderId);
  if (parsedScope.kind === 'unreadable') return { ok: true, data: 'unreadable' };
  let view: PaymentView | null = null;
  if (payment !== undefined && parsedStatus.kind === 'payment') {
    if (!payment.ok) return payment;
    const parsed = parsePayment(payment.data, parsedStatus.id, workOrderId);
    if (parsed.kind === 'unreadable') return { ok: true, data: 'unreadable' };
    view = parsed.view;
  }
  return { ok: true, data: { status: parsedStatus, scope: parsedScope.view, payment: view } };
}

/** Nobody is on the request now: only what became of a card that was used is still shown. */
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
  const past = await pastPayments(api, [...work.data.earlierIds, work.data.id], extra);
  if (refused(past)) return inactive;
  if (past === 'pending' || !past.ok) return past;
  if (past.data === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
  return past.data.length === 0
    ? inactive
    : { ok: true, data: Object.freeze({ kind: 'ended', past: past.data }) };
}
