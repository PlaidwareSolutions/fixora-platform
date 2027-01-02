import { type ApiClient, type ApiFailure, classifyFailure, isRetryable } from '@fixora/api-client';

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
  saysPaymentOff,
} from './read';
import { pastStanding } from './status';

/**
 * The payment page's read (FIX-HO-013 D-2): the request (the FIX-HO-009 gating), its current work
 * order (FIX-HO-011 D-1), the newest payment's status; then, only when the server answered the
 * status (the payer, OD-W6-18 A), the current scope and, when a payment exists, the payment. A 403 on
 * the status ends the read as the server's refusal: nothing else is asked. FOUR calls per refresh
 * with no payment, FIVE with one (pinned by `load.test.ts`), and one more for each earlier payment of the same work
 * that was found charged (G-COM-005-16). THREE more, at most twice, when the payment or its request moved between its
 * status and itself (`readOneMoment`). Nothing here decides anything.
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
      /** The server takes no payment at all, so no card is asked for. */
      readonly paymentOff?: true;
      /** The payment kept moving between the reads: they do not show one moment, so the page reads again soon. */
      readonly moving?: true;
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
  const now = await readOneMoment(api, workOrderId, { correlationId, ...extra });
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
      ...(now.data.paymentOff ? { paymentOff: true as const } : {}),
      ...(isOfTwoMoments(now.data) ? { moving: true as const } : {}),
    }),
  };
}

interface CurrentPayment {
  readonly status: Exclude<StatusAnswer, { readonly kind: 'unreadable' }>;
  readonly scope: AuthorizedScopeView | null;
  readonly payment: PaymentView | null;
  readonly paymentOff: boolean;
}

/** The status and the payment are two reads: their versions say whether the payment moved in between. */
const isOfTwoMoments = ({ status, payment }: CurrentPayment): boolean =>
  status.kind === 'payment' && payment !== null && payment.version !== status.version;

/**
 * A request can end without moving the payment (a new hold that was refused), and then the versions say nothing:
 * the status and the payment's own requests must agree that something waits. With a person (`CHECKING`) either can be.
 */
const isRequestOutOfStep = ({ status, payment }: CurrentPayment): boolean => {
  const standing = status.kind === 'payment' ? status.raise?.standing : undefined;
  if (payment === null || standing === undefined || standing === 'CHECKING') return false;
  return (standing === 'WAITING') !== payment.waiting;
};

/** How often both are read again at once. After that the page shows the last answer and reads again soon. */
const READS_AGAIN = 2;

/**
 * The status and the payment as of one moment, so an offer to hold a total never stands beside the hold of it.
 * When the payment moved in between, both are read again at once. For a request alone they are read again once: another
 * request of the payment may be the one that waits, and then the second answer says the same.
 */
async function readOneMoment(
  api: Caller,
  workOrderId: string,
  extra: { readonly correlationId: string; readonly signal?: AbortSignal },
): Promise<LoadAnswer<CurrentPayment | 'unreadable'>> {
  let shown = await readCurrent(api, workOrderId, extra);
  for (let again = 0; again < READS_AGAIN; again += 1) {
    if (shown === 'pending' || !shown.ok || shown.data === 'unreadable') return shown;
    const moved = isOfTwoMoments(shown.data) || (again === 0 && isRequestOutOfStep(shown.data));
    if (!moved) return shown;
    const next = await readCurrent(api, workOrderId, extra);
    // a read that failed takes nothing away: the one before is shown. A refusal or a sign-out stands
    if (next !== 'pending' && (next.ok ? next.data === 'unreadable' : isRetryable(next.failure))) {
      return shown;
    }
    shown = next;
  }
  return shown;
}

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
  return {
    ok: true,
    data: {
      status: parsedStatus,
      scope: parsedScope.view,
      payment: view,
      paymentOff: saysPaymentOff(status.data),
    },
  };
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

/** What the payment page would ask of the person now, for the pages of the work that lead there. */
export type PaymentAsk = 'card' | 'another_card' | 'new_total' | 'hold_again';

/** A failed read asks for nothing; a refusal says that this reader does not pay. An ended session stays one. */
function quiet(answer: { readonly ok: false; readonly failure: ApiFailure }) {
  const kind = classifyFailure(answer.failure);
  if (kind === 'session_expired') return answer;
  const data = kind === 'forbidden' || kind === 'not_found' ? 'refused' : 'none';
  return { ok: true, data } as const;
}

/** Whether this reader is refused at the payment, where no card can be asked for (the work ended). ONE call. */
export async function loadPaymentReader(
  api: Caller,
  workOrderId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<'none' | 'refused'>> {
  const status = await api.call('getPaymentStatus', {
    params: { workOrderId },
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
  return status.ok ? { ok: true, data: 'none' } : quiet(status);
}

/**
 * What the payer is asked for on the payment page now, or `none`. ONE call, two while no card was authorized (a
 * confirmed price must exist then). Anything but a clear answer is `none`: the plain way to the payment page stays,
 * and that page says what went wrong. `refused`: this reader does not pay for the work, so nobody asks again.
 * `off`: something would be asked for, but the server takes no payment.
 */
export async function loadPaymentAsk(
  api: Caller,
  workOrderId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<PaymentAsk | 'off' | 'none' | 'refused'>> {
  const extra = {
    params: { workOrderId },
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  };
  const status = await api.call('getPaymentStatus', extra);
  if (!status.ok) return quiet(status);
  const parsed = parsePaymentStatus(status.data, workOrderId);
  if (parsed.kind === 'unreadable') return { ok: true, data: 'none' };
  const isOff = saysPaymentOff(status.data);
  if (parsed.kind === 'payment') {
    // an earlier payment of the same work was charged, or the job ended: the payment page takes no card then
    if (parsed.chargedBeside.length > 0 || parsed.ended === true) return { ok: true, data: 'none' };
    const { raise, state } = parsed;
    if (raise?.standing === 'NEEDED' || raise?.standing === 'NOT_RAISED') {
      if (isOff) return { ok: true, data: 'off' };
      return {
        ok: true,
        data: raise.newHold?.reason === 'HOLD_RAN_OUT' ? 'hold_again' : 'new_total',
      };
    }
    if (state !== 'CREATED' && state !== 'AUTH_FAILED') return { ok: true, data: 'none' };
  }
  const scope = await api.call('getCurrentScope', extra);
  if (!scope.ok) return quiet(scope);
  const read = parseAuthorizedScope(scope.data, workOrderId);
  if (read.kind === 'unreadable' || !read.view?.price || read.view.changeWaits === true) {
    return { ok: true, data: 'none' };
  }
  if (isOff) return { ok: true, data: 'off' };
  const isRefusedCard = parsed.kind === 'payment' && parsed.state === 'AUTH_FAILED';
  return { ok: true, data: isRefusedCard ? 'another_card' : 'card' };
}
