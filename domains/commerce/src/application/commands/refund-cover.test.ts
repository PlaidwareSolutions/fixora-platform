import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import type { Refund } from '../../domain/aggregates/model.js';
import type { NotPaid } from '../queries/dto.js';
import { amountsStillOwed, isRefundCovered } from './refund-cover.js';

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

/** A refund of `minor`, asked for at minute `asked`. */
const refund = (
  id: string,
  asked: number,
  minor: number,
  more: Partial<Refund> & { readonly paid?: number } = {},
): Refund => {
  const { paid, ...rest } = more;
  return {
    id,
    paymentId: 'p',
    amount: money(BigInt(minor), 'USD'),
    confirmedAmount: null,
    status: paid === undefined ? 'REQUESTED' : 'COMPLETED',
    providerReference: null,
    requestedAt: at(asked),
    completedAt: paid === undefined ? null : at(paid),
    failedAt: null,
    replacesRefundId: null,
    createdAt: at(asked),
    updatedAt: at(asked),
    ...rest,
  };
};
const failed = (minute: number) => ({ status: 'FAILED' as const, failedAt: at(minute) });

const owed = (
  refunds: readonly Refund[],
  notPaid: Readonly<Record<string, NotPaid>>,
  options?: { readonly asking?: bigint; readonly paidOnly?: boolean },
) =>
  Object.fromEntries(
    [...amountsStillOwed({ refunds, notPaid: new Map(Object.entries(notPaid)) }, options)].map(
      ([id, left]) => [id, Number(left.amountMinor)],
    ),
  );

describe('RS-14: what is still owed for refunds that were not paid', () => {
  const A = refund('a', 1, 4_500);
  const B = refund('b', 2, 2_500);
  const both = { a: 'OWED', b: 'OWED' } as const;

  test('one paid amount counts once, for the oldest first', () => {
    expect(owed([A, B], both)).toEqual({ a: 4_500, b: 2_500 });
    expect(owed([A, B, refund('c', 3, 4_500, { paid: 4 })], both)).toEqual({ a: 0, b: 2_500 });
    expect(owed([A, B, refund('c', 3, 5_500, { paid: 4 })], both)).toEqual({ a: 0, b: 1_500 });
    expect(owed([A, B, refund('c', 3, 7_000, { paid: 4 })], both)).toEqual({ a: 0, b: 0 });
    // the order of the list does not matter
    expect(owed([refund('c', 3, 4_500, { paid: 4 }), B, A], both)).toEqual({ a: 0, b: 2_500 });
  });

  test('the one that is asked for now goes against them the same way', () => {
    expect(owed([A, B], both, { asking: 4_500n })).toEqual({ a: 0, b: 2_500 });
    expect(owed([A, B], both, { asking: 1_000n })).toEqual({ a: 3_500, b: 2_500 });
  });

  test('withdrawn or not, what was paid never moves to another one', () => {
    const C = refund('c', 3, 4_500, { paid: 4 });
    expect(owed([{ ...A, ...failed(5) }, B, C], { b: 'OWED' })).toEqual({ b: 2_500 });
    // withdrawn before it was asked for: then it is for the other one
    expect(owed([{ ...A, ...failed(2) }, B, C], { b: 'OWED' })).toEqual({ b: 0 });
  });

  test('sent again: what is paid for it is for itself, not for another one', () => {
    const again = refund('a2', 3, 4_500, { paid: 4, replacesRefundId: 'a' });
    expect(owed([{ ...A, ...failed(3) }, B, again], { b: 'OWED' })).toEqual({ b: 2_500 });
    const older = refund('z', 0, 1_000);
    expect(owed([older, { ...A, ...failed(3) }, again], { z: 'OWED' })).toEqual({ z: 0 });
  });

  test('a later one that was not paid either takes the place of an earlier one, only as a whole', () => {
    const C = refund('c', 3, 4_500);
    expect(owed([A, C], { a: 'OWED', c: 'OWED' })).toEqual({ a: 0, c: 4_500 });
    expect(owed([A, refund('c', 3, 4_499)], { a: 'OWED', c: 'OWED' })).toEqual({
      a: 4_500,
      c: 4_499,
    });
    // both given back by one amount
    const D = refund('d', 5, 4_500, { paid: 6 });
    expect(owed([A, C, D], { a: 'OWED', c: 'OWED' })).toEqual({ a: 0, c: 0 });
  });

  test('closed as not owed, it takes no place any more; closed because it was given back, it does', () => {
    const C = refund('c', 3, 4_500);
    const E = refund('e', 4, 4_500);
    expect(owed([A, C], { a: 'CLOSED', c: 'CLOSED' })).toEqual({ a: 4_500, c: 4_500 });
    expect(owed([A, C, E], { a: 'OWED', c: 'CLOSED', e: 'CLOSED' })).toMatchObject({ a: 4_500 });
    const D = refund('d', 5, 4_500, { paid: 6 });
    expect(owed([A, C, D], { a: 'CLOSED', c: 'CLOSED' })).toEqual({ a: 0, c: 0 });
    // sent again after that one was closed: that one is not owed beside it
    const again = refund('a2', 6, 4_500, { paid: 7, replacesRefundId: 'a' });
    expect(owed([{ ...A, ...failed(6) }, C, again], { c: 'CLOSED' })).toEqual({ c: 0 });
    // or the other way round
    const other = refund('c2', 6, 4_500, { paid: 7, replacesRefundId: 'c' });
    expect(owed([A, { ...C, ...failed(6) }, other], { a: 'CLOSED' })).toEqual({ a: 0 });
  });

  test('both sent again and declined: one amount is owed', () => {
    const again = refund('a2', 5, 4_500, { replacesRefundId: 'a' });
    const other = refund('c2', 6, 4_500, { replacesRefundId: 'c' });
    const all = [{ ...A, ...failed(5) }, again, refund('c', 3, 4_500, failed(6)), other];
    expect(owed(all, { a2: 'OWED', c2: 'OWED' })).toEqual({ a2: 0, c2: 4_500 });
    // one was closed, and a new one gave the money back: neither can be sent again
    const closed = refund('c', 3, 4_500);
    const paid = refund('d', 7, 4_500, { paid: 8 });
    expect(
      owed([{ ...A, ...failed(5) }, again, closed, paid], { a2: 'OWED', c: 'CLOSED' }),
    ).toEqual({ a2: 0, c: 0 });
  });

  test('withdrawn once it was given back, it still stands for the earlier one', () => {
    const C = refund('c', 3, 4_500, failed(7));
    const D = refund('d', 5, 7_000, { paid: 6 });
    const between = refund('b', 4, 2_500);
    expect(owed([A, C, between, D], { a: 'OWED', b: 'OWED' })).toEqual({ a: 0, b: 0 });
    // withdrawn while nothing gave it back, it stands for nothing
    expect(owed([A, C], { a: 'OWED' })).toEqual({ a: 4_500 });
  });

  test('paid after all: what was asked for in its place is owed less by what was paid', () => {
    const paidLate = refund('a', 1, 4_500, { paid: 5 });
    expect(owed([paidLate, refund('c', 3, 4_500)], { c: 'OWED' })).toEqual({ c: 0 });
    // another amount than asked (RS-6)
    const less = { ...paidLate, confirmedAmount: money(4_000n, 'USD') };
    expect(owed([less, refund('c', 3, 4_500)], { c: 'OWED' })).toEqual({ c: 500 });
    // a smaller one was not asked for in its place, and one paid before was not replaced
    expect(owed([paidLate, refund('c', 3, 3_000)], { c: 'OWED' })).toEqual({ c: 3_000 });
    expect(
      owed([refund('a', 1, 4_500, { paid: 2 }), refund('c', 3, 4_500)], { c: 'OWED' }),
    ).toEqual({ c: 4_500 });
    // it was sent again meanwhile, and that one was declined
    const again = refund('a2', 3, 4_500, { replacesRefundId: 'a' });
    expect(owed([paidLate, again], { a2: 'OWED' })).toEqual({ a2: 0 });
  });

  test('on its way it covers, but nothing is withdrawn for it yet', () => {
    const C = refund('c', 3, 4_500);
    expect(owed([A, B, C], both)).toEqual({ a: 0, b: 2_500 });
    expect(owed([A, B, C], both, { paidOnly: true })).toEqual({ a: 4_500, b: 2_500 });
    // nor when that one is owed instead, until it is given back
    const declined = { a: 'OWED', c: 'OWED' } as const;
    expect(owed([A, C], declined, { paidOnly: true })).toEqual({ a: 4_500, c: 4_500 });
    const D = refund('d', 5, 4_500, { paid: 6 });
    expect(owed([A, C, D], declined, { paidOnly: true })).toEqual({ a: 0, c: 0 });
    // and what is on its way for one frees nothing for the next
    const again = refund('a2', 5, 4_500, { replacesRefundId: 'a' });
    const now = [{ ...A, ...failed(5) }, B, again];
    expect(owed(now, { b: 'OWED' }, { paidOnly: true })).toEqual({ b: 2_500 });
  });

  test('covered is said only of one that was not paid', () => {
    const now = { refunds: [A, B], notPaid: new Map([['a', 'OWED' as const]]) };
    expect(isRefundCovered(B, now)).toBe(false);
    expect(isRefundCovered(A, now)).toBe(false);
    expect(isRefundCovered(A, now, { asking: 4_500n })).toBe(true);
  });
});
