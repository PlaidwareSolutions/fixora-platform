import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import type { Refund } from '../../domain/aggregates/model.js';
import type { NotPaid } from '../queries/dto.js';
import {
  type RefundsNow,
  amountsStillOwed,
  closedSpansOf,
  coveredByHand,
  isRefundCovered,
  outsideRoom,
  owedAgainWithout,
} from './refund-cover.js';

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

type Closed = Readonly<Record<string, readonly (readonly [from: number, until?: number])[]>>;

/** `closed`: the minutes between which each refund had no open item. */
const nowOf = (
  refunds: readonly Refund[],
  notPaid: Readonly<Record<string, NotPaid>>,
  closed: Closed = {},
): RefundsNow => ({
  refunds,
  notPaid: new Map(Object.entries(notPaid)),
  closedSpans: new Map(
    Object.entries(closed).map(([id, spans]) => [
      id,
      spans.map(([from, until]) => ({
        from: at(from),
        until: until === undefined ? null : at(until),
      })),
    ]),
  ),
});

const owed = (
  refunds: readonly Refund[],
  notPaid: Readonly<Record<string, NotPaid>>,
  options?: { readonly asking?: bigint; readonly paidOnly?: boolean },
  closed?: Closed,
) =>
  Object.fromEntries(
    [...amountsStillOwed(nowOf(refunds, notPaid, closed), options)].map(([id, left]) => [
      id,
      Number(left.amountMinor),
    ]),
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

  test('G-COM-005-42: one that was taken out gives exactly what it covered back', () => {
    const out = (minor: number, until: number) =>
      refund('h', 3, minor, { ...failed(until), isTakenOut: true });
    // while it counted
    const counted = refund('h', 3, 6_000, { paid: 3 });
    expect(owed([A, B, counted], both)).toEqual({ a: 0, b: 1_000 });
    expect(owed([A, B, out(6_000, 5)], both)).toEqual({ a: 4_500, b: 2_500 });
    expect(owed([A, B, out(6_000, 5)], both, { paidOnly: true })).toEqual({ a: 4_500, b: 2_500 });
    // one asked for in between took only what was left then, and one asked for since takes what is owed now
    const between = refund('c', 4, 1_000, { paid: 4 });
    expect(owed([A, B, out(6_000, 5), between], both)).toEqual({ a: 4_500, b: 1_500 });
    const since = refund('d', 6, 5_000, { paid: 7 });
    expect(owed([A, B, out(6_000, 5), between, since], both)).toEqual({ a: 0, b: 1_000 });
    expect(owed([A, out(6_000, 5)], { a: 'OWED' }, { asking: 4_500n })).toEqual({ a: 0 });
    // it is never owed itself, and nobody asks for another one in its place
    expect(owed([out(6_000, 5), refund('e', 4, 1_000)], { e: 'OWED' })).toEqual({ e: 1_000 });
  });

  describe('G-COM-005-42: one that failed and another one made by hand in its place', () => {
    const found = { isFound: true as const };
    const out = (id: string, recorded: number, until: number) =>
      refund(id, recorded, 4_500, { ...found, ...failed(until), isTakenOut: true });
    const second = (recorded: number, minor = 4_500) =>
      refund('g', recorded, minor, { ...found, paid: recorded });

    test('whichever is settled first, the second one covers what the first one had covered', () => {
      // taken back, then the second one recorded; and the other way round
      expect(owed([A, out('f', 3, 5), second(6)], { a: 'OWED' })).toEqual({ a: 0 });
      expect(owed([A, out('f', 3, 5), second(4)], { a: 'OWED' })).toEqual({ a: 0 });
      expect(owed([A, out('f', 3, 5), second(4, 1_000)], { a: 'OWED' })).toEqual({ a: 3_500 });
    });

    test('what it covered when it was recorded is not there twice', () => {
      // the second one went against `b`; what is left of it against `a`
      const both5 = [A, B, out('f', 3, 5), second(4, 3_000)];
      expect(owed(both5, both)).toEqual({ a: 4_000, b: 0 });
      // two that failed one after the other: what it covers of the first is gone for the second
      const small = refund('h', 4, 2_500, { ...found, ...failed(7), isTakenOut: true });
      expect(owed([A, B, out('f', 3, 6), small, second(5)], both)).toEqual({ a: 0, b: 2_500 });
      // one that Fixora was asked for in between is still beside it
      const asked = refund('c', 4, 4_500, { paid: 4 });
      expect(owed([A, out('f', 3, 5), asked], { a: 'OWED' })).toEqual({ a: 4_500 });
    });

    test('the second one fails too: owed again since then, and what was asked for since goes against it', () => {
      expect(owed([A, out('f', 3, 5), out('g', 4, 7)], { a: 'OWED' })).toEqual({ a: 4_500 });
      expect(owed([A, out('f', 3, 7), out('g', 4, 5)], { a: 'OWED' })).toEqual({ a: 4_500 });
      const asked = refund('c', 6, 4_500, { paid: 6 });
      // while the second one stood for it, it was asked for beside that
      expect(owed([A, out('f', 3, 5), out('g', 4, 7), asked], { a: 'OWED' })).toEqual({ a: 4_500 });
      const since = refund('c', 8, 4_500, { paid: 8 });
      expect(owed([A, out('f', 3, 5), out('g', 4, 7), since], { a: 'OWED' })).toEqual({ a: 0 });
    });

    test('a refund that Fixora asked for failed after it was paid: the one made by hand before that was settled covers it', () => {
      const back = { ...A, takenBackAt: at(5) };
      expect(owed([back, second(4)], { a: 'OWED' })).toEqual({ a: 0 });
      // nor does it leave the one that it was recorded for: only what is left of it goes against this one
      expect(owed([back, B, second(4, 2_500)], both)).toEqual({ a: 4_500, b: 0 });
      expect(owed([back, B, second(4, 3_000)], both)).toEqual({ a: 4_000, b: 0 });
      const same = refund('b', 2, 4_500);
      expect(owed([back, same, second(4)], both)).toEqual({ a: 4_500, b: 0 });
      // one made by hand before it was asked for does not, whole or what is left of it
      const younger = { ...A, requestedAt: at(5), takenBackAt: at(9) };
      expect(owed([younger, second(4)], { a: 'OWED' })).toEqual({ a: 4_500 });
      expect(owed([B, second(4, 4_000), younger], both)).toEqual({ a: 4_500, b: 0 });
    });
  });

  test('the record is taken back, and it is sent again and declined: one that was paid beside it before is not for it', () => {
    const beside = refund('b', 3, 2_500, { paid: 4 });
    const old = { ...A, ...failed(6), takenBackAt: at(5) };
    const again = refund('a2', 6, 4_500, { replacesRefundId: 'a' });
    expect(owed([old, beside, again], { a2: 'OWED' })).toEqual({ a2: 4_500 });
    // sent again twice: the date still stands on the first try
    const declined = { ...again, ...failed(8) };
    const third = refund('a3', 8, 4_500, { replacesRefundId: 'a2' });
    expect(owed([old, beside, declined, third], { a3: 'OWED' })).toEqual({ a3: 4_500 });
  });

  /** `id` is sent again after it was declined, and paid. */
  const paidAgain = (refunds: readonly Refund[], id: string, more: Partial<Refund> = {}) => [
    ...refunds.map((r) => (r.id === id ? { ...r, ...failed(10) } : r)),
    refund(`${id}2`, 10, Number(refunds.find((r) => r.id === id)?.amount.amountMinor), {
      paid: 11,
      replacesRefundId: id,
      ...more,
    }),
  ];

  test('two are owed, the smaller one is sent again and paid: all of the other one is still owed', () => {
    expect(owed(paidAgain([A, B], 'b'), { a: 'OWED' })).toEqual({ a: 4_500 });
    // on its way it changes nothing either
    const onItsWay = { status: 'REQUESTED' as const, completedAt: null };
    expect(owed(paidAgain([A, B], 'b', onItsWay), { a: 'OWED' })).toEqual({ a: 4_500 });
  });

  test('the reverse order: the later and larger one had the place of the other one, and keeps it', () => {
    const small = refund('b', 1, 2_500);
    const large = refund('a', 2, 4_500);
    expect(owed([small, large], both)).toEqual({ a: 4_500, b: 0 });
    expect(owed(paidAgain([small, large], 'a'), { b: 'OWED' })).toEqual({ b: 0 });
  });

  test('three are owed: the one that is sent again pays for itself and for the one whose place it had', () => {
    const C = refund('c', 3, 3_000);
    const all = { a: 'OWED', b: 'OWED', c: 'OWED' } as const;
    // the third one took the place of the second one as a whole, and not of the first one
    expect(owed([A, B, C], all)).toEqual({ a: 4_500, b: 0, c: 3_000 });
    expect(owed(paidAgain([A, B, C], 'c'), all)).toEqual({ a: 4_500, b: 0 });
    const D = refund('d', 3, 1_000);
    expect(owed(paidAgain([A, B, D], 'd'), all)).toEqual({ a: 4_500, b: 2_500 });
    expect(owed(paidAgain(paidAgain([A, B, D], 'd'), 'b'), all)).toEqual({ a: 4_500 });
  });

  test('sent again and paid with another amount than asked', () => {
    const large = refund('c', 3, 4_500);
    const less = { confirmedAmount: money(4_000n, 'USD') };
    expect(owed(paidAgain([A, large], 'c', less), { a: 'OWED' })).toEqual({ a: 500 });
    // what the provider gave beyond the asked amount goes against the other one
    const extra = { confirmedAmount: money(3_500n, 'USD') };
    expect(owed(paidAgain([A, B], 'b', extra), { a: 'OWED' })).toEqual({ a: 3_500 });
  });

  test('four are owed, sent again: a later one that stood for others, and not for this one, is still owed whole', () => {
    const made = [2_500, 1_000, 2_500, 2_500].map((minor, i) => refund(`r${String(i)}`, i, minor));
    const all = { r0: 'OWED', r1: 'OWED', r2: 'OWED', r3: 'OWED' } as const;
    expect(owed(made, all)).toEqual({ r0: 0, r1: 0, r2: 2_500, r3: 2_500 });
    expect(owed(paidAgain(made, 'r2'), all)).toEqual({ r0: 0, r1: 0, r3: 2_500 });
  });

  test('paid after all although it was sent again, and that paid too: only the second payment is for the other one', () => {
    const paidLate = { ...B, status: 'COMPLETED' as const, completedAt: at(12) };
    const again = refund('b2', 10, 2_500, { paid: 11, replacesRefundId: 'b' });
    expect(owed([A, paidLate, again], { a: 'OWED' })).toEqual({ a: 2_000 });
  });

  test('two are paid after all, and a later one had the place of one of them only: its rest is owed', () => {
    const [one, two] = [refund('a', 1, 2_000, { paid: 8 }), refund('b', 2, 2_000, { paid: 9 })];
    expect(owed([one, two, refund('c', 3, 2_500)], { c: 'OWED' })).toEqual({ c: 500 });
  });

  test('whatever is owed: paying one that is sent again takes nothing from the others', () => {
    const amounts = [1_000, 2_500, 4_500];
    const kinds = amounts.flatMap((minor) => [{ minor }, { minor, paid: 5 }]);
    let compared = 0;
    for (const one of kinds) {
      for (const two of kinds) {
        for (const three of kinds) {
          for (const four of kinds) {
            const made = [one, two, three, four].map(({ minor, ...more }, i) =>
              refund(`r${String(i)}`, i, minor, 'paid' in more ? { paid: i + 0.5 } : {}),
            );
            const open = made.filter((r) => r.status === 'REQUESTED');
            const notPaid = Object.fromEntries(open.map((r) => [r.id, 'OWED' as const]));
            const before = owed(made, notPaid);
            for (const { id, amount } of open) {
              // only one that is still owed whole is sent again
              if (before[id] !== Number(amount.amountMinor)) continue;
              const others = Object.fromEntries(Object.entries(before).filter(([r]) => r !== id));
              expect(owed(paidAgain(made, id), notPaid)).toEqual(others);
              compared += 1;
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(900);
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
    const now = nowOf([A, B], { a: 'OWED' });
    expect(isRefundCovered(B, now)).toBe(false);
    expect(isRefundCovered(A, now)).toBe(false);
    expect(isRefundCovered(A, now, { asking: 4_500n })).toBe(true);
  });

  describe('given back another way than by the provider (RO-3)', () => {
    /** Confirmed at minute `on`, or still waiting for a second person. */
    const outside = (...records: readonly (readonly [minor: number, on: number | null])[]) => ({
      outside: records.map(([minor, on], index) => ({
        id: `o${String(index)}`,
        amount: money(BigInt(minor), 'USD'),
        givenBackOn: '2026-12-01',
        reference: 'test',
        proposedByUserId: 'one',
        proposedAt: at(0),
        confirmedByUserId: on === null ? null : 'two',
        confirmedAt: on === null ? null : at(on),
        withdrawnByUserId: null,
        withdrawnAt: null,
      })),
    });

    test('it is owed less from the confirmation on, not from the first person’s word', () => {
      expect(owed([refund('a', 1, 4_000, outside([4_000, null]))], { a: 'OWED' })).toEqual({
        a: 4_000,
      });
      expect(owed([refund('a', 1, 4_000, outside([1_500, 5]))], { a: 'OWED' })).toEqual({
        a: 2_500,
      });
      const whole = [refund('a', 1, 4_000, outside([1_500, 5], [2_500, 6]))];
      expect(owed(whole, { a: 'OWED' })).toEqual({ a: 0 });
      expect(owed(whole, { a: 'CLOSED' }, { paidOnly: true })).toEqual({ a: 0 });
    });

    test('a refund asked for afterwards is for the rest; one asked for before stands beside it', () => {
      const after = [refund('a', 1, 4_000, outside([2_000, 5])), refund('b', 6, 2_000)];
      expect(owed(after, { a: 'OWED', b: 'OWED' })).toEqual({ a: 0, b: 2_000 });
      const before = [refund('a', 1, 4_000, outside([2_000, 5])), refund('b', 3, 2_000)];
      expect(owed(before, { a: 'OWED', b: 'OWED' })).toEqual({ a: 2_000, b: 2_000 });
    });

    test('the rest is given back by the refund that is asked for now', () => {
      const rest = [refund('a', 1, 4_000, outside([2_500, 5]))];
      expect(owed(rest, { a: 'OWED' }, { asking: 1_500n })).toEqual({ a: 0 });
      expect(owed(rest, { a: 'OWED' }, { asking: 1_000n })).toEqual({ a: 500 });
    });

    test('one that took the place of an earlier refund: neither is owed once it is given back', () => {
      const both = [refund('a', 1, 2_500), refund('b', 3, 4_500, outside([4_500, 5]))];
      expect(owed(both, { a: 'CLOSED', b: 'CLOSED' })).toEqual({ a: 0, b: 0 });
    });

    test('G-COM-005-42: beside one made by hand that failed later: exactly what that one covered is owed again', () => {
      const taken = (recorded: number, until: number, minor: number) =>
        refund('f', recorded, minor, {
          isFound: true,
          status: 'FAILED',
          failedAt: at(until),
          isTakenOut: true,
        });
      const part = (...records: readonly (readonly [minor: number, on: number])[]) =>
        refund('a', 1, 4_500, outside(...records));
      // the part before it, the part after it was taken back, and both
      expect(owed([part([1_500, 2]), taken(3, 5, 3_000)], { a: 'OWED' })).toEqual({ a: 3_000 });
      expect(owed([part([1_500, 6]), taken(3, 5, 4_500)], { a: 'OWED' })).toEqual({ a: 3_000 });
      const all = [part([1_500, 2], [3_000, 6]), taken(3, 5, 3_000)];
      expect(owed(all, { a: 'OWED' })).toEqual({ a: 0 });
      // what was asked for since is for the rest
      const rest = refund('c', 8, 2_000, { paid: 8 });
      expect(owed([part([1_500, 2], [1_000, 6]), taken(3, 5, 3_000), rest], { a: 'OWED' })).toEqual(
        { a: 0 },
      );
    });

    describe('G-COM-005-47: written down after a refund made by hand that covered it was recorded', () => {
      const a = (minor: number, on?: number) =>
        refund('a', 1, 4_500, on === undefined ? {} : outside([minor, on]));
      const b = refund('b', 2, 2_500);
      const hand = (id: string, recorded: number, minor: number, until?: number) =>
        refund(id, recorded, minor, {
          isFound: true,
          ...(until === undefined ? { paid: recorded } : { ...failed(until), isTakenOut: true }),
        });
      const both = { a: 'OWED', b: 'OWED' } as const;
      /** `closed`: the minute at which the last item of a refund was closed. */
      const room = (
        refunds: readonly Refund[],
        notPaid: Readonly<Record<string, NotPaid>>,
        closed: Readonly<Record<string, number>> = {},
      ) =>
        Object.fromEntries(
          [
            ...outsideRoom(
              nowOf(
                refunds,
                notPaid,
                Object.fromEntries(Object.entries(closed).map(([id, minute]) => [id, [[minute]]])),
              ),
            ),
          ].map(([id, { owed: left, byHand }]) => [
            id,
            [Number(left.amountMinor), Number(byHand.amountMinor)],
          ]),
        );

      test.each([
        ['all of it, and nothing else is owed', 4_500, [4_500], { a: 0, b: 2_500 }, false],
        [
          'all of it: the one made by hand is for the other one',
          4_500,
          [4_500],
          { a: 0, b: 0 },
          true,
        ],
        ['a part of it', 1_000, [4_500], { a: 0, b: 1_500 }, true],
        ['a part, and the one made by hand covered both', 2_000, [6_000], { a: 0, b: 0 }, true],
        ['more than two made by hand leave', 4_500, [3_000, 1_500], { a: 0, b: 0 }, true],
      ] as const)('the order makes no difference: %s', (_name, minor, hands, wanted, withB) => {
        const beside = withB ? [b] : [];
        const by = (from: number) => hands.map((m, i) => hand(`h${String(i)}`, from + i, m));
        const want = withB ? wanted : { a: 0 };
        const states = withB ? both : ({ a: 'OWED' } as const);
        expect(owed([a(minor, 3), ...beside, ...by(5)], states)).toEqual(want);
        expect(owed([a(minor, 8), ...beside, ...by(5)], states)).toEqual(want);
      });

      // `a` is written down at minute 3 or 12, before or after two made by hand ones that stand, fail or are taken back
      const compare = (rest: readonly Refund[], states: Readonly<Record<string, NotPaid>>) => {
        const amounts = [1_000, 2_500, 4_500, 6_000];
        const ends = [undefined, 8, 14];
        const results: { first: number; last: number; given: number; which: unknown }[] = [];
        for (const minor of [1_000, 3_000, 4_500]) {
          for (const [f, g] of amounts.flatMap((x) => amounts.map((y) => [x, y] as const))) {
            for (const [x, y] of ends.flatMap((m) => ends.map((n) => [m, n] as const))) {
              const total = (on: number) =>
                Object.values(
                  owed([a(minor, on), ...rest, hand('f', 5, f, x), hand('g', 6, g, y)], states),
                ).reduce((all, one) => all + one, 0);
              results.push({
                first: total(3),
                last: total(12),
                given: minor + (x === undefined ? f : 0) + (y === undefined ? g : 0),
                which: [minor, f, g, x, y],
              });
            }
          }
        }
        return results;
      };
      const c = refund('c', 3, 2_000);
      const secondAt = (on: number) => refund('b', 2, 2_500, outside([1_500, on]));
      const back = { ...b, takenBackAt: at(7) };

      test.each([
        ['one other is owed', [b], both],
        ['the other is owed again since', [back], both],
        ['three are owed', [b, c], { ...both, c: 'OWED' }],
        ['a second one was written down before', [secondAt(4), c], { ...both, c: 'OWED' }],
        ['a second one was written down since', [secondAt(13), c], { ...both, c: 'OWED' }],
        ['a person closed one', [b, c], { a: 'OWED', b: 'CLOSED', c: 'OWED' }],
      ] as const)('nor for how much is owed in all: %s', (_name, rest, states) => {
        const results = compare(rest, states);
        expect(results.filter(({ first, last }) => first !== last).slice(0, 5)).toEqual([]);
        expect(results).toHaveLength(432);
      });

      // then the order can matter: which refund the paid one was sent instead of depends on what was known when
      test.each([1_000, 2_000, 4_500])(
        'a refund that Fixora asked for was paid in between: nothing that is owed is lost in either order (%i)',
        (minor) => {
          const paid = refund('d', 7, minor, { paid: 9 });
          const three = compare([b, c, paid], { ...both, c: 'OWED' });
          expect(three).toHaveLength(432);
          const lost = three.filter(
            ({ first, last, given }) => Math.min(first, last) < 9_000 - given - minor,
          );
          expect(lost).toEqual([]);
        },
      );

      test('failed after that: nothing comes back for money that the customer has another way', () => {
        expect(owed([a(4_500, 5), hand('h', 3, 4_500, 7)], { a: 'OWED' })).toEqual({ a: 0 });
        expect(owed([a(1_500, 5), hand('h', 3, 4_500, 7)], { a: 'OWED' })).toEqual({ a: 3_000 });
        // what it covered of the other one instead is owed again
        expect(owed([a(4_500, 5), b, hand('h', 3, 4_500, 7)], both)).toEqual({ a: 0, b: 2_500 });
      });

      test('what is free of it covers what is owed again later', () => {
        const back = { ...b, takenBackAt: at(7) };
        expect(owed([a(4_500, 5), back, hand('h', 3, 4_500)], both)).toEqual({ a: 0, b: 0 });
        expect(owed([a(1_000, 5), back, hand('h', 3, 4_500)], both)).toEqual({ a: 0, b: 1_500 });
      });

      test('what is free of it does not go against one that was sent again and paid meanwhile', () => {
        const refunds = [
          refund('a', 1, 3_000, outside([3_000, 9])),
          { ...refund('c', 2, 2_000), ...failed(3) },
          refund('d', 3, 1_000),
          refund('h', 4, 2_000, { isFound: true, paid: 4 }),
          refund('c2', 5, 2_000, { paid: 6, replacesRefundId: 'c' }),
        ];
        expect(owed(refunds, { a: 'OWED', d: 'OWED' })).toEqual({ a: 0, d: 0 });
      });

      test('it covers no refund that was asked for only after it', () => {
        const since = refund('c', 4, 2_000);
        expect(owed([a(4_500, 5), hand('h', 3, 4_500), since], { a: 'OWED', c: 'OWED' })).toEqual({
          a: 0,
          c: 2_000,
        });
      });

      test('how much can be written down: what is owed, and what only one made by hand covers', () => {
        expect(room([a(0), b], both)).toEqual({ a: [4_500, 0], b: [2_500, 0] });
        expect(room([a(0), hand('h', 3, 3_000)], { a: 'OWED' })).toEqual({ a: [1_500, 3_000] });
        expect(room([a(0), hand('h', 3, 4_500)], { a: 'CLOSED' })).toEqual({ a: [0, 4_500] });
        expect(room([a(1_500, 5), hand('h', 3, 4_500)], { a: 'CLOSED' })).toEqual({
          a: [0, 3_000],
        });
        expect(room([a(4_500, 5), hand('h', 3, 4_500)], { a: 'CLOSED' })).toEqual({});
      });

      test('never what a refund that Fixora asked for covers, nor one that a person closed, nor one taken back', () => {
        expect(room([a(0), refund('c', 3, 4_500, { paid: 4 })], { a: 'CLOSED' })).toEqual({});
        expect(
          room([a(0), hand('h', 3, 1_000), refund('c', 5, 3_500, { paid: 6 })], { a: 'CLOSED' }),
        ).toEqual({ a: [0, 1_000] });
        expect(room([a(0), hand('h', 3, 3_000)], { a: 'CLOSED' })).toEqual({});
        expect(room([a(0), hand('h', 3, 4_500, 5)], { a: 'OWED' })).toEqual({ a: [4_500, 0] });
      });

      test('RO-17: one that a person closed as not owed stays closed, also when made by hand ones cover it since', () => {
        const closed = { a: 'CLOSED' } as const;
        const whole = hand('h', 5, 4_500);
        expect(room([a(0), whole], closed, { a: 4 })).toEqual({});
        // its items were closed because it was covered
        expect(room([a(0), whole], closed, { a: 6 })).toEqual({ a: [0, 4_500] });
        // a part was covered, a person closed the rest, and that is covered since
        const rest = [hand('h', 3, 3_000), hand('i', 7, 1_500)];
        expect(room([a(0), ...rest], closed, { a: 5 })).toEqual({});
        expect(room([a(0), ...rest], closed, { a: 8 })).toEqual({ a: [0, 4_500] });
        // covered as a whole and closed; that one was taken back since, and another one covers it again
        expect(room([a(0), hand('h', 3, 4_500, 6), hand('i', 8, 4_500)], closed, { a: 4 })).toEqual(
          { a: [0, 4_500] },
        );
      });
    });

    describe('RO-21: a refund made by hand that covered a part of it is taken back after a person closed the rest', () => {
      const a = refund('a', 1, 5_000);
      const hand = (recorded: number, minor: number, until?: number, id = 'h') =>
        refund(id, recorded, minor, {
          isFound: true,
          ...(until === undefined ? { paid: recorded } : { ...failed(until), isTakenOut: true }),
        });
      const left = (
        refunds: readonly Refund[],
        closed: Closed,
        notPaid: Readonly<Record<string, NotPaid>> = { a: 'OWED' },
      ) => owed(refunds, notPaid, {}, closed);

      test('only what it covered is owed again, never what the person closed', () => {
        expect(left([a, hand(3, 3_000, 7)], { a: [[5, 7]] })).toEqual({ a: 3_000 });
        // before the item is opened it reads the same
        expect(left([a, hand(3, 3_000, 7)], { a: [[5]] }, { a: 'CLOSED' })).toEqual({ a: 3_000 });
        // closed before it was recorded: that stays closed, as a whole
        expect(
          coveredByHand(nowOf([a, hand(5, 3_000)], { a: 'CLOSED' }, { a: [[3]] }), 'h'),
        ).toEqual(new Map([['a', at(5)]]));
        // nobody closed anything
        expect(left([a, hand(3, 3_000, 7)], {})).toEqual({ a: 5_000 });
      });

      test('a second one that covered the closed rest: neither order brings that back', () => {
        const [first, second] = [hand(3, 3_000, 9), hand(7, 2_000, undefined, 'i')];
        expect(left([a, first, second], { a: [[5, 9]] })).toEqual({ a: 3_000 });
        expect(
          left([a, first, { ...second, ...hand(7, 2_000, 11, 'i') }], { a: [[5, 9]] }),
        ).toEqual({
          a: 3_000,
        });
        expect(left([a, hand(3, 3_000, 11), hand(7, 2_000, 9, 'i')], { a: [[5, 11]] })).toEqual({
          a: 3_000,
        });
        // nor can it be written down
        const room = outsideRoom(nowOf([a, first, second], { a: 'OWED' }, { a: [[5, 9]] }));
        expect(room.get('a')).toEqual({ owed: money(3_000n, 'USD'), byHand: money(0n, 'USD') });
      });

      test('two that covered parts of it fail one after the other: both parts, and the closed rest once', () => {
        const both = [hand(3, 3_000, 7), hand(4, 1_000, 9, 'i')];
        expect(left([a, ...both], { a: [[5, 7]] })).toEqual({ a: 4_000 });
        // closed once more in between: then the first part is given up as well
        expect(
          left([a, ...both], {
            a: [
              [5, 7],
              [8, 9],
            ],
          }),
        ).toEqual({ a: 1_000 });
      });

      test('what is asked for since goes against what is owed again, and the rest against the next one', () => {
        const next = refund('b', 2, 2_500);
        const since = refund('c', 8, 4_000, { paid: 9 });
        const states = { a: 'OWED', b: 'OWED' } as const;
        expect(left([a, next, hand(3, 3_000, 7), since], { a: [[5, 7]] }, states)).toEqual({
          a: 0,
          b: 1_500,
        });
      });

      test('one that had taken the place of the rest when it was closed gave nothing up, whatever became of it', () => {
        // `b` was asked for the 20.00 and declined; a person closed `a` then, and `b` only later
        const b = refund('b', 4, 2_000);
        const spans = { a: [[6, 9]], b: [[7]] } as const;
        const states = { a: 'OWED', b: 'CLOSED' } as const;
        expect(left([a, hand(3, 3_000, 9), b], spans, states)).toEqual({ a: 5_000, b: 2_000 });
        // `b` was closed first: then the person closed what was left of `a`
        expect(left([a, hand(3, 3_000, 9), b], { ...spans, b: [[5]] }, states)).toEqual({
          a: 3_000,
          b: 2_000,
        });
      });

      test('two made by hand that both fail, the second one stood in for the first: owed again, with an item', () => {
        const [first, second] = [hand(3, 5_000, 7), hand(4, 6_000, 9, 'i')];
        const again = (refunds: readonly [Refund, Refund], closed: Closed) => {
          const stands = refund('i', 4, 6_000, { isFound: true, paid: 4 });
          const before = nowOf([a, refunds[0], stands], { a: 'CLOSED' }, closed);
          const after = nowOf([a, ...refunds], { a: 'CLOSED' }, closed);
          expect(isRefundCovered(a, before)).toBe(true);
          return [
            [...owedAgainWithout('i', before, after)],
            Number(amountsStillOwed(after).get('a')?.amountMinor),
          ];
        };
        // the first one covered all of it, and its item was closed with that
        expect(again([first, second], { a: [[3]] })).toEqual([['a'], 5_000]);
        // it covered a part, and a person closed the rest
        const part = hand(3, 3_000, 7);
        const later = hand(6, 6_000, 9, 'i');
        expect(left([a, part, later], { a: [[5]] }, { a: 'CLOSED' })).toEqual({ a: 3_000 });
        const stands = refund('i', 6, 6_000, { isFound: true, paid: 6 });
        const before = nowOf([a, part, stands], { a: 'CLOSED' }, { a: [[5]] });
        const after = nowOf([a, part, later], { a: 'CLOSED' }, { a: [[5]] });
        expect([...owedAgainWithout('i', before, after)]).toEqual(['a']);
        // meanwhile the 30.00 could be written down: nobody gave them up. The 20.00 could not
        expect(outsideRoom(before).get('a')).toEqual({
          owed: money(0n, 'USD'),
          byHand: money(3_000n, 'USD'),
        });
      });

      test('the one asked anew was declined too, and one made by hand fails after Fixora paid the rest: nothing is lost', () => {
        // `c` was asked for the 40.00 of `a` and declined too: 40.00 and the 10.00 of `b` are owed
        const asked = [refund('a', 1, 4_000), refund('b', 2, 1_000), refund('c', 3, 4_000)];
        const paid = refund('d', 6, 2_000, { paid: 7 });
        // by hand 30.00: all of `b`, and 20.00 of `c`; what Fixora pays then is the rest of `c`
        const states = { a: 'CLOSED', b: 'CLOSED', c: 'CLOSED' } as const;
        const spans = { a: [[8]], b: [[4]], c: [[8]] } as const;
        const before = nowOf([...asked, hand(4, 3_000), paid], states, spans);
        const after = nowOf([...asked, hand(4, 3_000, 9), paid], states, spans);
        const again = owedAgainWithout('h', before, after);
        const shown = nowOf(
          [...asked, hand(4, 3_000, 9), paid],
          Object.fromEntries(
            Object.keys(states).map((id) => [id, again.has(id) ? 'OWED' : 'CLOSED']),
          ),
          Object.fromEntries(
            Object.entries(spans).map(([id, [[from]]]) => [
              id,
              again.has(id) ? [[from, 9] as const] : [[from] as const],
            ]),
          ),
        );
        const total = [...amountsStillOwed(shown)]
          .filter(([id]) => again.has(id))
          .reduce((all, [, one]) => all + one.amountMinor, 0n);
        expect(total).toBe(3_000n);
      });

      test('one asked anew was closed as not owed: whatever fails or is asked since, the first one stays owed', () => {
        // `c` stood for `b` and was declined; 10.00 of it were covered when a person closed it, so `b` is owed
        const refunds = [refund('b', 1, 3_000), refund('c', 3, 3_000), hand(4, 1_000, 7)];
        const closed = { b: [[2, 5]], c: [[5]] } as const;
        const states = { b: 'OWED', c: 'CLOSED' } as const;
        expect(left(refunds, closed, states)).toMatchObject({ b: 3_000 });
        const next = refund('d', 8, 2_000);
        expect(left([...refunds, next], closed, { ...states, d: 'OWED' })).toMatchObject({
          b: 3_000,
          d: 2_000,
        });
      });

      test('one asked anew, whose place was given back when a person closed it, is not opened by a refund that fails', () => {
        // `c` stood for `a`; one of two made by hand failed, a person closed `c`, and what it stood for is owed since
        const asked = [refund('a', 1, 4_000), refund('b', 2, 3_000), refund('c', 3, 4_000)];
        const paid = refund('d', 4, 3_000, { paid: 4 });
        const rest = [refund('e', 5, 1_000), hand(6, 3_000, 8)];
        const states = { a: 'OWED', b: 'OWED', c: 'CLOSED', e: 'OWED' } as const;
        const spans = { c: [[9]] } as const;
        const both = [...asked, paid, ...rest];
        const before = nowOf([...both, hand(7, 2_000, undefined, 'i')], states, spans);
        const after = [...both, hand(7, 2_000, 10, 'i')];
        expect(owedAgainWithout('i', before, nowOf(after, states, spans)).has('c')).toBe(false);
        // 70.00 less the 30.00 that were paid: `e` was declined and stands for the rest of `a`
        expect(left(after, spans, states)).toMatchObject({ a: 0, b: 3_000, e: 1_000 });
      });

      test('one that covered nothing of it leaves what a person closed', () => {
        const refunds = [refund('a', 1, 4_000), refund('b', 2, 3_000), hand(3, 1_000, 7)];
        const now = nowOf(refunds, { a: 'OWED', b: 'CLOSED' }, { b: [[5]] });
        expect(amountsStillOwed(now).get('a')).toEqual(money(4_000n, 'USD'));
        expect(isRefundCovered({ id: 'b' }, now)).toBe(false);
        expect(outsideRoom(now).has('b')).toBe(false);
      });

      test('an item stands on the side of a refund made by hand on which it was closed, whatever the clock says', () => {
        const one = { ...hand(10, 3_000), recordedOrder: 50 };
        const item = (closed: number, minute: number) => [
          { openedOrder: 1, closedOrder: closed, detectedAt: at(1), resolvedAt: at(minute) },
        ];
        // closed after the record, and the clock was set back in between
        expect(closedSpansOf(item(60, 5), [a, one])).toEqual([{ from: at(10), until: null }]);
        expect(closedSpansOf(item(60, 12), [a, one])).toEqual([{ from: at(12), until: null }]);
        // closed before it, and the clock says after
        const [before] = closedSpansOf(item(40, 12), [a, one]);
        expect(before?.from.getTime()).toBe(at(10).getTime() - 1);
        expect(closedSpansOf(item(40, 5), [a, one])).toEqual([{ from: at(5), until: null }]);
      });

      test('it was closed while no item was open: from the last closing until the next item', () => {
        const item = (detected: number, resolved?: number) => ({
          openedOrder: detected,
          closedOrder: resolved ?? null,
          detectedAt: at(detected),
          resolvedAt: resolved === undefined ? null : at(resolved),
        });
        expect(closedSpansOf([], [])).toEqual([]);
        expect(closedSpansOf([item(1)], [])).toEqual([]);
        expect(closedSpansOf([item(1, 5)], [])).toEqual([{ from: at(5), until: null }]);
        expect(closedSpansOf([item(1, 5), item(2, 6)], [])).toEqual([{ from: at(6), until: null }]);
        expect(closedSpansOf([item(1, 5), item(8)], [])).toEqual([{ from: at(5), until: at(8) }]);
        expect(closedSpansOf([item(1, 5), item(8, 9)], [])).toEqual([
          { from: at(5), until: at(8) },
          { from: at(9), until: null },
        ]);
      });
    });

    /**
     * RO-21 against a ledger of its own: it books each event when it happens, while `amountsStillOwed` works
     * everything out again from what is on record. The histories are drawn with a fixed seed.
     */
    describe('random histories of refunds made by hand, against a ledger', () => {
      interface Booked {
        readonly id: string;
        readonly asked: number;
        /** It was asked for in place of an earlier one that was owed. */
        readonly tookPlace: boolean;
        owed: number;
        /** What a person closed as not owed, as long as nothing of the rest is owed again. */
        givenUp: number;
        isOpen: boolean;
        /** How many times a person closed it: what covered a closing that has ended comes back to nothing. */
        closing: number;
        /** The rest was closed, and nothing is owed again since. */
        isEnded: boolean;
      }
      interface Hand {
        readonly id: string;
        readonly recorded: number;
        free: number;
        covers: {
          readonly of: Booked;
          readonly dollars: number;
          readonly closing: number | null;
        }[];
      }
      /** Drawn with a fixed seed. */
      const drawFrom = (seed: number) => {
        let state = seed;
        // mulberry32
        const next = (): number => {
          state = (state + 0x6d2b79f5) | 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
        };
        return <T>(from: readonly T[]): T | undefined => from[Math.floor(next() * from.length)];
      };

      const cover = (hand: Hand, of: Booked): void => {
        if (of.asked > hand.recorded) return;
        const isGivenUp = of.owed === 0;
        const amount = Math.min(hand.free, isGivenUp ? of.givenUp : of.owed);
        if (amount === 0) return;
        if (isGivenUp) of.givenUp -= amount;
        else of.owed -= amount;
        hand.free -= amount;
        hand.covers.push({ of, dollars: amount, closing: isGivenUp ? of.closing : null });
      };

      /** One history; what it says when the two differ, or whether they could be compared to the end. */
      const run = (
        seed: number,
        isAskedAnew: boolean,
      ): { readonly wrong?: string; readonly isWhole: boolean } => {
        const draw = drawFrom(seed);
        const events: string[] = [];
        // each is smaller than the one before, so none of these takes the place of an earlier one
        const amounts = draw([[50], [50, 30], [40, 30], [40, 10], [50, 40, 20]]) ?? [];
        const booked = amounts.map((owed, index): Booked => ({
          id: `r${String(index)}`,
          asked: index + 1,
          tookPlace: false,
          owed,
          givenUp: 0,
          isOpen: true,
          closing: 0,
          isEnded: false,
        }));
        let refunds: readonly Refund[] = amounts.map((amount, index) =>
          refund(`r${String(index)}`, index + 1, amount),
        );
        const items = new Map(
          booked.map(({ id }, index) => [
            id,
            [
              {
                openedOrder: index + 1,
                closedOrder: null as number | null,
                detectedAt: at(index + 1),
                resolvedAt: null as Date | null,
              },
            ],
          ]),
        );
        const hands: Hand[] = [];
        const read = (): RefundsNow => ({
          refunds,
          notPaid: new Map(booked.map(({ id, isOpen }) => [id, isOpen ? 'OWED' : 'CLOSED'])),
          closedSpans: new Map([...items].map(([id, own]) => [id, closedSpansOf(own, refunds)])),
        });
        const closeItem = (one: Booked, minute: number): void => {
          one.isOpen = false;
          for (const item of items.get(one.id) ?? []) {
            item.resolvedAt ??= at(minute);
            item.closedOrder ??= minute;
          }
        };
        for (let minute = 10; minute < 24; minute += 1) {
          const step = draw([
            'hand',
            'hand',
            'close',
            'back',
            'back',
            ...(isAskedAnew ? ['anew'] : []),
          ]);
          const standing = hands.filter((h) =>
            refunds.some((r) => r.id === h.id && r.isTakenOut !== true),
          );
          const before = read();
          if (step === 'hand' && hands.length < 4) {
            const hand: Hand = {
              id: `h${String(hands.length)}`,
              recorded: minute,
              free: draw([10, 20, 30, 50, 60]) ?? 0,
              covers: [],
            };
            events.push(`${hand.id} ${String(hand.free)}`);
            refunds = [
              ...refunds,
              refund(hand.id, minute, hand.free, { isFound: true, paid: minute }),
            ];
            for (const one of booked) cover(hand, one);
            hands.push(hand);
          } else if (step === 'close') {
            // closing one that took a place gives that back (RS-17): it has tests of its own
            const one = draw(booked.filter((b) => b.isOpen && !b.tookPlace));
            if (one === undefined) continue;
            events.push(`close ${one.id}`);
            one.closing += 1;
            one.isEnded = true;
            one.givenUp = one.owed;
            one.owed = 0;
            closeItem(one, minute);
          } else if (step === 'anew' && booked.length < 5) {
            // it is declined too, and takes the place of the earlier ones that it covers as a whole
            const amount = draw([10, 20, 30, 40]) ?? 0;
            let gives = amount;
            for (const one of booked) {
              const left = one.owed + one.givenUp;
              if (left === 0 || left > gives) continue;
              gives -= left;
              one.owed = 0;
              one.givenUp = 0;
            }
            const id = `r${String(booked.length)}`;
            events.push(`anew ${id} ${String(amount)}`);
            refunds = [...refunds, refund(id, minute, amount)];
            items.set(id, [
              { openedOrder: minute, closedOrder: null, detectedAt: at(minute), resolvedAt: null },
            ]);
            booked.push({
              id,
              asked: minute,
              tookPlace: gives < amount,
              owed: amount,
              givenUp: 0,
              isOpen: true,
              closing: 0,
              isEnded: false,
            });
          } else if (step === 'back') {
            const hand = draw(standing);
            if (hand === undefined) continue;
            events.push(`back ${hand.id}`);
            refunds = refunds.map((r) =>
              r.id === hand.id
                ? { ...r, ...failed(minute), completedAt: null, isTakenOut: true }
                : r,
            );
            const others = standing.filter((h) => h !== hand);
            for (const { of, dollars, closing } of hand.covers) {
              if (closing === null) {
                of.owed += dollars;
                of.givenUp = 0;
                of.closing += 1;
                of.isEnded = false;
              } else if (closing === of.closing) {
                of.givenUp += dollars;
              }
              for (const other of others) cover(other, of);
            }
          } else continue;
          const after = read();
          for (const id of step === 'back'
            ? owedAgainWithout(
                refunds.find((r) => !before.refunds.includes(r) && r.isTakenOut)?.id ?? '',
                before,
                after,
              )
            : []) {
            const one = booked.find((b) => b.id === id);
            if (one === undefined || one.isOpen) continue;
            one.isOpen = true;
            items.get(id)?.push({
              openedOrder: minute,
              closedOrder: null,
              detectedAt: at(minute),
              resolvedAt: null,
            });
          }
          for (const one of booked) {
            if (one.isOpen && isRefundCovered(one, read()) && step === 'hand')
              closeItem(one, minute);
          }
          const now = amountsStillOwed(read());
          const shown = (one: Booked) => (one.isOpen ? Number(now.get(one.id)?.amountMinor) : 0);
          const total = (of: (one: Booked) => number) =>
            booked.reduce((all, one) => all + of(one), 0);
          const want = total((one) => one.owed);
          if (total(shown) !== want) {
            return {
              wrong: `${String(seed)} [${amounts.join(' ')}] ${events.join(', ')}: ${booked.map((b) => `${b.id} ${String(shown(b))}/${String(b.owed)}`).join(' ')}`,
              isWhole: false,
            };
          }
          // what can be written down: what is owed, and what stands for money that nobody gave up
          const [only, second] = booked;
          if (only !== undefined && second === undefined) {
            const covers = hands
              .filter((h) => refunds.some((one) => one.id === h.id && one.isTakenOut !== true))
              .flatMap((h) => h.covers.filter((c) => c.closing === null));
            const wanted = only.isEnded ? 0 : covers.reduce((all, c) => all + c.dollars, only.owed);
            const room = outsideRoom(read()).get(only.id);
            const has =
              room === undefined ? 0 : Number(room.owed.amountMinor + room.byHand.amountMinor);
            if (has !== wanted) {
              return {
                wrong: `${String(seed)} ${events.join(', ')}: room ${String(has)}/${String(wanted)}`,
                isWhole: false,
              };
            }
          }
          // and each refund for itself
          if (booked.some((one) => shown(one) !== one.owed)) return { isWhole: false };
        }
        return { isWhole: true };
      };

      /** The same 500 seeds for each kind, a few at a time: on a busy machine all of them take longer than one test may. */
      const BATCH = 25;
      const batches = [
        { name: 'made by hand only', isAskedAnew: false },
        { name: 'and some asked anew and declined too', isAskedAnew: true },
      ].flatMap((kind) =>
        Array.from({ length: 500 / BATCH }, (_, index) => ({ ...kind, from: index * BATCH })),
      );
      test.each(batches)(
        'nothing owed is lost, and nothing closed comes back: $name, from seed $from',
        ({ isAskedAnew, from }) => {
          const results = Array.from({ length: BATCH }, (_, index) =>
            run(from + index, isAskedAnew),
          );
          expect(results.flatMap(({ wrong }) => wrong ?? []).slice(0, 5)).toEqual([]);
          expect(results.filter(({ isWhole }) => !isWhole)).toEqual([]);
        },
      );

      /** What Fixora asked for, in that order. `late`: it was declined, and the provider said then that it was paid. */
      interface Ask {
        readonly id: string;
        readonly dollars: number;
        readonly isPaid: boolean;
        late?: number;
      }
      /** What is owed for each one that is not paid, by the rules in words: RS-14, and the two for "paid after all". */
      const ledger = (asked: readonly Ask[]): Readonly<Record<string, number>> => {
        const left = new Map<Ask, number>();
        for (const [minute, one] of asked.entries()) {
          // one that the provider paid before this one was asked for has no part in it
          const earlier = [...left.keys()].filter(({ late = 100 }) => late > minute);
          let gives = one.dollars;
          let own = one.dollars;
          for (const other of earlier) {
            const rest = left.get(other) ?? 0;
            if (one.isPaid || one.late !== undefined) {
              // paid, or paid after all: it is for the earlier ones, the oldest first
              const goes = Math.min(rest, gives);
              left.set(other, rest - goes);
              gives -= goes;
            } else if (other.late === undefined) {
              if (rest > gives) continue;
              left.set(other, 0);
              gives -= rest;
            } else if (other.dollars <= gives) {
              // it stood in for one that was paid after all, so as much less is owed
              own -= other.dollars;
              gives -= other.dollars;
            }
          }
          if (!one.isPaid) left.set(one, own);
        }
        return Object.fromEntries(
          [...left].flatMap(([one, rest]) => (one.late === undefined ? [[one.id, rest]] : [])),
        );
      };

      test('some turn out paid after all, none was made by hand: owed as before, at every step', () => {
        for (let seed = 0; seed < 500; seed += 1) {
          const draw = drawFrom(seed);
          const asked: Ask[] = [];
          for (let minute = 0; minute < 10; minute += 1) {
            const step = draw(['declined', 'declined', 'paid', 'late']);
            const one = draw(asked.filter((a) => !a.isPaid && a.late === undefined));
            // each step has a minute of its own, so one that says nothing new is a payment
            if (step === 'late' && one !== undefined) one.late = asked.length;
            const id = `r${String(minute)}`;
            const isPaid = step !== 'declined';
            asked.push({ id, dollars: draw([10, 20, 30, 40, 50]) ?? 0, isPaid });
            const refunds = asked.map((a, index) => {
              const paid = a.isPaid ? index : a.late;
              return refund(a.id, index, a.dollars, paid === undefined ? {} : { paid });
            });
            const want = ledger(asked);
            const open = Object.fromEntries(Object.keys(want).map((key) => [key, 'OWED' as const]));
            expect({ seed, ...owed(refunds, open) }).toEqual({ seed, ...want });
          }
        }
      });
    });

    test('two of three turn out paid after all: the third one is still owed whole', () => {
      const refunds = [
        refund('a', 1, 5_000, { paid: 8 }),
        refund('b', 2, 4_000, { paid: 9 }),
        refund('c', 3, 2_000),
      ];
      expect(owed(refunds, { c: 'OWED' })).toEqual({ c: 2_000 });
    });

    test('paid in its place, asked anew, and then the first one turns out paid after all: nothing is owed', () => {
      const refunds = [
        refund('a', 1, 2_000, { paid: 9 }),
        refund('b', 2, 2_000, { paid: 3 }),
        refund('c', 4, 2_000),
      ];
      expect(owed(refunds, { c: 'OWED' })).toEqual({ c: 0 });
    });

    test('sent again and paid: one asked for while a refund made by hand covered it stood beside it', () => {
      const refunds = [
        { ...refund('a', 1, 1_000), ...failed(8) },
        refund('h', 3, 1_000, { isFound: true, ...failed(7), isTakenOut: true }),
        refund('c', 5, 3_000),
        refund('a2', 8, 1_000, { paid: 9, replacesRefundId: 'a' }),
      ];
      expect(owed(refunds, { c: 'OWED' })).toEqual({ c: 3_000 });
    });

    test('RO-21: what is written down does not go against what a person had closed', () => {
      const back = (id: string, recorded: number, minor: number, until: number) =>
        refund(id, recorded, minor, { isFound: true, ...failed(until), isTakenOut: true });
      const refunds = [
        refund('a', 1, 5_000, outside([1_000, 8])),
        back('h', 2, 1_000, 7),
        back('i', 4, 6_000, 11),
        back('j', 5, 2_000, 10),
      ];
      // 40.00 were closed as not owed, and the 10.00 went out another way
      expect(owed(refunds, { a: 'OWED' }, {}, { a: [[3, 11]] })).toEqual({ a: 0 });
    });

    test('paid after all: what went out another way covers no other refund', () => {
      const late = [
        refund('a', 1, 4_000, { paid: 7, ...outside([4_000, 5]) }),
        refund('b', 6, 3_000),
      ];
      expect(owed(late, { b: 'OWED' })).toEqual({ b: 3_000 });
    });
  });
});
