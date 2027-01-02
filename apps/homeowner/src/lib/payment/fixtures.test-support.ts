/**
 * Wire bodies of the payment reads, shaped as the published contract (`PaymentStatusResponse`,
 * `PaymentResponse`, `CurrentScopeResponse`), for the payment lane's unit tests.
 */
export const REQUEST = '33333333-3333-4333-8333-333333333333';
export const WO = '55555555-5555-4555-8555-555555555555';
export const OTHER = '66666666-6666-4666-8666-666666666666';
export const PAY = '99999999-9999-4999-8999-999999999999';
export const V1 = '77777777-7777-4777-8777-777777777771';
export const AT = '2030-03-01T15:30:00.000Z';

export const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });

export const PRICE = {
  total: usd(18550),
  lines: [
    { kind: 'MATERIALS', amount: usd(6050) },
    { kind: 'LABOR', amount: usd(12500) },
  ],
};

export function statusBody(
  payment: {
    state: string;
    id?: string;
    raise?: unknown;
    newHold?: unknown;
    release?: string;
    /** Earlier payments of the same work that were found charged; absent as an older API sends it. */
    beside?: unknown;
  } | null,
  workOrderId = WO,
  /** `payment_available`; absent as an older API sends it. */
  available?: boolean,
) {
  return {
    work_order_id: workOrderId,
    ...(available === undefined ? {} : { payment_available: available }),
    ...(payment?.beside === undefined ? {} : { charged_beside: payment.beside }),
    payment:
      payment === null
        ? null
        : {
            id: payment.id ?? PAY,
            state: payment.state,
            version: 2,
            state_changed_at: AT,
            hold_raise: payment.raise ?? null,
            hold_replacement: payment.newHold ?? null,
            hold_release: payment.release ?? null,
          },
  };
}

export interface PaymentOptions {
  readonly state?: string;
  readonly release?: string | null;
  readonly holds?: readonly number[];
  /** Every hold after the first took the place of the one before it; else each is a raise. */
  readonly newHolds?: boolean;
  readonly capture?: number | null;
  readonly refunds?: readonly {
    minor: number;
    completed: boolean;
    notPaid?: 'OWED' | 'CLOSED';
    inQuestion?: boolean;
    covered?: boolean;
    stillOwed?: number;
    /** Given back another way than to the card, on 2026-12-22. */
    otherWay?: number;
  }[];
  /** The minor units charged for work that was not completed; `for` is WORK unless given, `null` when nobody decided it. */
  readonly unfinished?: { readonly minor: number; readonly for?: unknown } | null;
  /** `dispute_return`: what the bank gave back, in minor units, or `undecided`. */
  readonly bankReturn?: number | 'undecided';
  /** `charge_difference`: why, and the minor units authorized and still owed back. */
  readonly difference?: {
    readonly reason: string;
    readonly authorized: number;
    readonly owed: number;
    readonly undecided?: boolean;
    readonly otherCharged?: boolean;
  };
  readonly inDoubt?: boolean;
  /** The card provider keeps the hold no longer (`hold_ended`). */
  readonly holdEnded?: boolean;
  readonly requests?: readonly ('WAITING' | 'RESOLVED')[];
  readonly id?: string;
  readonly workOrderId?: string;
}

export function paymentBody(o: PaymentOptions = {}) {
  const id = o.id ?? PAY;
  return {
    id,
    work_order_id: o.workOrderId ?? WO,
    state: o.state ?? 'CREATED',
    hold_release: o.release ?? null,
    version: 2,
    currency: 'USD',
    state_changed_at: AT,
    created_at: AT,
    authorizations: (o.holds ?? []).map((minor, i) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${String(i)}`,
      sequence_number: i + 1,
      scope_version_id: V1,
      amount: usd(minor),
      authorized_at: AT,
      ...(o.newHolds === true && i > 0 ? { replaces_hold: true } : {}),
    })),
    capture:
      o.capture === undefined || o.capture === null
        ? null
        : { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', amount: usd(o.capture), captured_at: AT },
    refunds: (o.refunds ?? []).map((r, i) => ({
      id: `cccccccc-cccc-4ccc-8ccc-cccccccccc${String(i).padStart(2, '0')}`,
      payment_id: id,
      amount: usd(r.minor),
      status: r.completed ? 'COMPLETED' : 'REQUESTED',
      requested_at: AT,
      completed_at: r.completed ? AT : null,
      ...(r.notPaid === undefined ? {} : { not_paid: r.notPaid }),
      ...(r.covered === undefined ? {} : { covered: r.covered }),
      ...(r.inQuestion === undefined ? {} : { in_question: r.inQuestion }),
      ...(r.stillOwed === undefined ? {} : { still_owed_amount: usd(r.stillOwed) }),
      ...(r.otherWay === undefined
        ? {}
        : { given_back_outside: [{ amount: usd(r.otherWay), given_back_on: '2026-12-22' }] }),
    })),
    unfinished_work_charge:
      o.unfinished === undefined || o.unfinished === null
        ? null
        : {
            amount: usd(o.unfinished.minor),
            charged_for: o.unfinished.for === undefined ? 'WORK' : o.unfinished.for,
            decided_at: AT,
          },
    charge_difference:
      o.difference === undefined
        ? null
        : {
            reason: o.difference.reason,
            authorized: usd(o.difference.authorized),
            owed_back: usd(o.difference.owed),
            dispute_undecided: o.difference.undecided ?? false,
            other_payment_charged: o.difference.otherCharged ?? false,
          },
    charge_in_doubt: o.inDoubt ?? false,
    ...(o.holdEnded === true ? { hold_ended: true } : {}),
    dispute_return:
      o.bankReturn === undefined
        ? null
        : {
            undecided: o.bankReturn === 'undecided',
            amount: usd(o.bankReturn === 'undecided' ? 0 : o.bankReturn),
          },
    requests: (o.requests ?? []).map((status, i) => ({
      operation_id: `dddddddd-dddd-4ddd-8ddd-dddddddddd${String(i).padStart(2, '0')}`,
      command: 'AuthorizePayment',
      asked_at: AT,
      status,
    })),
  };
}

export function scopeBody(
  options: {
    priced?: boolean;
    current?: boolean;
    workOrderId?: string;
    changeWaits?: boolean;
  } = {},
) {
  const workOrderId = options.workOrderId ?? WO;
  return {
    work_order_id: workOrderId,
    work_order_state: 'SCOPE_CONFIRMED',
    current:
      options.current === false
        ? null
        : {
            id: V1,
            work_order_id: workOrderId,
            version_number: 1,
            based_on_scope_version_id: null,
            work_description: 'Clear the condensate line',
            created_at: AT,
            price: options.priced === false ? null : PRICE,
          },
    pending_change: options.changeWaits
      ? {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          work_order_id: workOrderId,
          status: 'PENDING',
        }
      : null,
    work_order_version: 3,
    can_confirm_scope: false,
    can_start_work: false,
    can_request_scope_change: false,
    can_record_rejection_path: false,
    rejection_path: null,
    can_confirm_scope_with_price: false,
    can_request_scope_change_with_price: false,
  };
}
