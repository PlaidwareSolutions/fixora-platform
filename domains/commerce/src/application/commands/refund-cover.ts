import { type Money, isZero, money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import type { EventOrder } from '@fixora/platform-payments';

import type {
  ProviderCallIntent,
  ReconciliationItem,
  Refund,
} from '../../domain/aggregates/model.js';
import { refundedAmount, replacedRefunds } from '../../domain/state-machines/payment-operations.js';
import type { NotPaid } from '../queries/dto.js';
import { refundsThatTookNothing } from './earlier-requests.js';
import { readRefundRecord } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/** A time in which every item that said that a refund is owed was closed; `until` one was opened again. */
export interface ClosedSpan {
  readonly from: Date;
  readonly until: Date | null;
}

/** The refunds that were not paid, and when each of them had no open item any more. */
export interface NotPaidNow {
  readonly notPaid: ReadonlyMap<string, NotPaid>;
  readonly closedSpans: ReadonlyMap<string, readonly ClosedSpan[]>;
}

/** An alert that two answers disagree tells of something else: it often stands under the same request. */
export const saysOwed = ({ kind }: Pick<ReconciliationItem, 'kind'>): boolean =>
  kind !== 'PROVIDER_ANSWER_CONFLICT';

type ItemTimes = Pick<
  ReconciliationItem,
  'openedOrder' | 'closedOrder' | 'detectedAt' | 'resolvedAt'
>;

/**
 * What came first is counted (G-COM-005-39). The amounts are worked out on the clock of the refunds, so an item is
 * placed there on the side of each refund made by hand on which it was closed or opened, whatever its own time says.
 */
function placed(order: EventOrder, at: Date, found: readonly Refund[]): Date {
  let place = at.getTime();
  for (const { recordedOrder, requestedAt } of found) {
    if (recordedOrder !== undefined && recordedOrder > order) {
      place = Math.min(place, requestedAt.getTime() - 1);
    }
  }
  for (const { recordedOrder, requestedAt } of found) {
    if (recordedOrder !== undefined && recordedOrder <= order) {
      place = Math.max(place, requestedAt.getTime());
    }
  }
  return new Date(place);
}

export function closedSpansOf(
  items: readonly ItemTimes[],
  refunds: readonly Refund[],
): readonly ClosedSpan[] {
  const found = refunds.filter((r) => r.isFound === true);
  const closings = items
    .flatMap(({ closedOrder: order, resolvedAt: at }) =>
      order === null || at === null ? [] : [{ order, at }],
    )
    .filter(
      ({ order }) =>
        !items.some(
          (item) =>
            item.openedOrder <= order && (item.closedOrder === null || item.closedOrder > order),
        ),
    )
    .sort((a, b) => a.order - b.order);
  const openings = items
    .map(({ openedOrder: order, detectedAt: at }) => ({ order, at }))
    .sort((a, b) => a.order - b.order);
  return closings.map(({ order, at }) => {
    const next = openings.find((one) => one.order > order);
    return {
      from: placed(order, at, found),
      until: next === undefined ? null : placed(next.order, next.at, found),
    };
  });
}

/**
 * The refunds whose requests ended while the provider paid nothing, a declined one included. Not one about which
 * two answers disagree now, or that the provider last showed as still on its way: nobody can say then that it is
 * still owed.
 */
export async function refundsNotPaidOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: readonly ProviderCallIntent[],
  /** Only for what another refund covers: such an alert may tell of a matter that is not about this one. */
  { despiteConflict = false } = {},
): Promise<NotPaidNow> {
  const [paymentId] = intents.map((i) => i.paymentId);
  const notPaid = new Map<string, NotPaid>();
  const closedSpans = new Map<string, readonly ClosedSpan[]>();
  if (paymentId === undefined) return { notPaid, closedSpans };
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const tookNothing = await refundsThatTookNothing(runtime, tx, paymentId, { andDeclined: true });
  for (const { refundId, operationId } of intents) {
    if (refundId === null || !tookNothing.has(refundId)) continue;
    if ((await readRefundRecord(runtime, tx, operationId)).mayStillBePaid) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    const open = items.filter((item) => item.status === 'OPEN');
    if (!despiteConflict && open.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')) continue;
    notPaid.set(refundId, open.length > 0 ? 'OWED' : 'CLOSED');
    closedSpans.set(refundId, closedSpansOf(items.filter(saysOwed), refunds));
  }
  return { notPaid, closedSpans };
}

/** The refunds of one payment, and those of them that were not paid. */
export interface RefundsNow extends NotPaidNow {
  readonly refunds: readonly Refund[];
}

/** One refund with every try of it: sending a declined one again makes a new row that replaces it. */
interface Line {
  /** The newest try, the one that people see. */
  readonly last: Refund;
  readonly askedAt: Date;
  /** Since when nothing is paid for it: from the start, or since two people took the record of it back. */
  readonly owedSince: Date;
  /** It is sent again for the same amount only. */
  readonly amount: bigint;
  /** Whether a try of it was declined and it was sent again, so it was owed for itself. */
  readonly isSentAgain: boolean;
  /** `TAKEN_OUT`: it counted as paid until it was taken back, and was never owed itself (G-COM-005-42). */
  readonly standing: 'UNPAID' | 'WITHDRAWN' | 'MOVED' | 'TAKEN_OUT';
  readonly gives: bigint;
  /** What two people recorded as given back for it outside the provider, and since when (G-COM-005-40). */
  readonly outside: readonly { readonly at: Date; readonly amount: bigint }[];
}

const standingOf = (last: Refund, isUnpaid: boolean): Line['standing'] => {
  if (last.isTakenOut === true) return 'TAKEN_OUT';
  if (isUnpaid) return 'UNPAID';
  return last.status === 'FAILED' ? 'WITHDRAWN' : 'MOVED';
};

function linesOf({ refunds, notPaid }: RefundsNow, paidOnly: boolean): readonly Line[] {
  const replaced = new Set(refunds.map((r) => r.replacesRefundId));
  return refunds
    .filter((r) => r.status !== 'FAILED' || !replaced.has(r.id))
    .map((last) => {
      // one that counts again although it was sent again, because it was said to be paid, stands by itself
      const tries = replacedRefunds(refunds, last.id);
      const paidAfterAll = tries.findIndex((r) => r.status !== 'FAILED');
      const declined = paidAfterAll < 0 ? tries : tries.slice(0, paidAfterAll);
      const first = declined.at(-1) ?? last;
      const isUnpaid = last.status === 'REQUESTED' && notPaid.has(last.id);
      const isMoved = !isUnpaid && last.status !== 'FAILED';
      const gives = isMoved && last.status !== 'COMPLETED' && paidOnly ? null : last;
      return {
        last,
        askedAt: first.requestedAt,
        // the record that was taken back may be that of an earlier try
        owedSince:
          [last, ...declined].map((r) => r.takenBackAt).find((d) => d !== undefined) ??
          first.requestedAt,
        amount: last.amount.amountMinor,
        isSentAgain: declined.length > 0 || replaced.has(last.id),
        standing: standingOf(last, isUnpaid),
        gives: gives === null ? 0n : refundedAmount(gives).amountMinor,
        outside: (last.outside ?? []).flatMap((o) =>
          o.confirmedAt === null ? [] : [{ at: o.confirmedAt, amount: o.amount.amountMinor }],
        ),
      };
    })
    .sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime());
}

const smaller = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/** What one that Fixora never asked for covers of another one, `until` it failed; `null` while it stands. */
interface Cover {
  readonly until: Date | null;
  readonly of: Line;
  /** Which one covers it; `null` for one whose own record was taken back: nothing covered that. */
  readonly by: Line | null;
  /** Since when it covers this one. */
  readonly since: Date;
  readonly amount: bigint;
}

/** What was left of one when a person closed it as not owed (RO-21). */
interface GivenUp extends ClosedSpan {
  readonly of: Line;
  readonly amount: bigint;
}

/** For each line what is left to give back, and what refunds that Fixora never asked for cover of it now. */
interface Allocation {
  readonly left: ReadonlyMap<Line, bigint>;
  readonly byHand: readonly Cover[];
  /** What was left of it at that moment, after everything that had happened until then. */
  readonly leftAt: (line: Line, at: Date) => bigint;
  /** Whether what was closed then is given up, and what the same refund lost since is owed again (RO-21). */
  readonly isOwedAgainSince: (line: Line, closed: Date) => boolean;
  /** Whether a person closed a part of it as not owed, and its item is still closed: `at` is the moment asked about. */
  readonly isPartGivenUp: (line: Line, at?: Date) => boolean;
  /** Those in `setAside` that had the place of an earlier one: that one is owed instead (RS-17). */
  readonly gaveWay: ReadonlySet<Line>;
}

/** What is left to give back for each line, when those in `setAside` took no other one's place. */
function allocate(
  lines: readonly Line[],
  asking: bigint,
  setAside: ReadonlySet<Line>,
  givenUp: readonly GivenUp[],
): Allocation {
  const left = new Map(lines.map((l) => [l, l.amount]));
  const gaveWay = new Set<Line>();
  // everything below happens in the order of time; `moment` is when
  let moment = new Date(0);
  const history: { readonly line: Line; readonly at: Date; readonly left: bigint }[] = [];
  const setLeft = (line: Line, amount: bigint): void => {
    left.set(line, amount);
    history.push({ line, at: moment, left: amount });
  };
  const take = (line: Line, upTo: bigint): bigint => {
    const has = left.get(line) ?? 0n;
    const goes = smaller(has, upTo);
    setLeft(line, has - goes);
    return goes;
  };
  // Whether nothing had been paid for it when another one was asked for at `at`. Two are never on their way at
  // once (`requireNoEarlierRequest`), so an earlier one that is not decided now had ended then
  const wasOwed = ({ last }: Line, since: Date, at: Date): boolean => {
    const endedAt = last.failedAt ?? last.completedAt;
    return since < at && (endedAt === null || endedAt > at);
  };
  // what one that was taken back covered while it counted. It is owed again since, whole: what was asked for in
  // between was asked for beside it. One whose own record was taken back is owed since then too: nothing comes
  // back to it, but what is left of a found one can go against it from there
  let held: readonly Cover[] = lines
    .filter(({ askedAt, owedSince }) => owedSince > askedAt)
    .map((of) => ({ until: of.owedSince, of, by: null, since: of.askedAt, amount: 0n }));
  // Since when a refund is owed again of which a person had closed the rest: only what it lost is owed from there
  const owedAgainAt = new Map<GivenUp, Date>();
  /** Whether it covers only what a person had closed as not owed: that is never owed again. */
  const isForGivenUp = ({ of, since }: Cover): boolean =>
    givenUp.some((g) => {
      const again = owedAgainAt.get(g);
      return g.of === of && g.from < since && again !== undefined && since < again;
    });
  /** What is owed again of one once `cover` failed. */
  const lose = (cover: Cover, until: Date): void => {
    const { of, by, since, amount } = cover;
    if (by !== null) {
      if (amount === 0n || isForGivenUp(cover)) return;
      // closed while this one covered a part of it: a person said that the rest is not owed, and only that
      const closed = givenUp.find(
        (g) =>
          g.of === of &&
          !owedAgainAt.has(g) &&
          g.from >= since &&
          g.from <= until &&
          (g.until === null || until <= g.until),
      );
      if (closed !== undefined) {
        owedAgainAt.set(closed, until);
        take(of, closed.amount);
      }
    }
    setLeft(of, (left.get(of) ?? 0n) + amount);
  };
  // what each found one gave beyond what was owed when it was recorded. It covers what is owed again after that: so it
  // makes no difference which of two is settled first, the one that failed or the one that was made in its place
  const free = new Map<Line, bigint>();
  const giveBack = (at?: Date): void => {
    for (;;) {
      const [next] = held
        .flatMap((one) =>
          one.until === null || (at !== undefined && one.until > at)
            ? []
            : [{ one, until: one.until }],
        )
        .sort((a, b) => a.until.getTime() - b.until.getTime());
      if (next === undefined) return;
      const { one, until } = next;
      const { of } = one;
      held = held.filter((other) => other !== one);
      moment = until;
      lose(one, until);
      for (const [found, has] of free) {
        const failedAt = found.last.failedAt;
        // nobody asked Fixora for one that was found, so nobody can say that it was made beside this one, unless
        // this one was asked for only after it
        if (of.askedAt >= found.askedAt || (failedAt !== null && failedAt <= until)) continue;
        if (!wasOwed(of, of.askedAt, until)) continue;
        const amount = take(of, has);
        free.set(found, has - amount);
        // it stands in for the one that failed, so nobody has said since that this money is not owed
        const since = one.by === null ? until : one.since;
        held = [...held, { until: failedAt, of, by: found, since, amount }];
      }
    }
  };
  // Money of `of` went out another way as well, although one made by hand covered it (G-COM-005-47). So that one was
  // never for this money: it goes against the others that were owed when it was recorded, or owed again since, as if
  // the record had come first, and the rest of it is free. The newest one gives way first, as it would have found the
  // least left then
  const giveWay = (of: Line, amount: bigint, at: Date): void => {
    let rest = amount;
    for (const by of lines.toReversed()) {
      // what stands for money that a person had closed as not owed is not what went out twice
      for (const cover of held.filter(
        (one) => one.of === of && one.by === by && !isForGivenUp(one),
      )) {
        let freed = smaller(rest, cover.amount);
        if (freed === 0n) continue;
        rest -= freed;
        held = held.map((one) =>
          one === cover ? { ...cover, amount: cover.amount - freed } : one,
        );
        for (const other of lines) {
          if (other === by || other === of || other.standing === 'TAKEN_OUT') continue;
          const isOwedAgain =
            other.askedAt < by.askedAt &&
            other.owedSince <= at &&
            wasOwed(other, other.askedAt, at);
          // owed when it was recorded, and still now: not one that was sent again and paid in between
          const isStillOwed =
            wasOwed(other, other.owedSince, by.askedAt) && wasOwed(other, other.owedSince, at);
          if (!isOwedAgain && !isStillOwed) continue;
          const goes = take(other, freed);
          if (goes === 0n) continue;
          freed -= goes;
          held = [...held, { until: cover.until, of: other, by, since: at, amount: goes }];
        }
        free.set(by, (free.get(by) ?? 0n) + freed);
      }
    }
  };
  // in the order in which it happened: one that was asked for afterwards is for what was left then
  const outside = lines
    .filter((l) => l.standing !== 'MOVED')
    .flatMap((line) => line.outside.map((o) => ({ line, ...o })))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  /** Everything that happened until then, in the order in which it did. */
  const settle = (until?: Date): void => {
    while (outside[0] !== undefined && (until === undefined || outside[0].at < until)) {
      giveBack(outside[0].at);
      const { line, amount, at } = outside[0];
      moment = at;
      giveWay(line, amount - take(line, amount), at);
      outside.shift();
    }
    giveBack(until);
  };
  for (const later of lines) {
    settle(later.askedAt);
    moment = later.askedAt;
    let { gives, amount: place } = later;
    // one that was not paid either, or was withdrawn once it was given back, only passes the place on
    const passesOn = later.standing === 'UNPAID' || later.standing === 'WITHDRAWN';
    for (const earlier of lines) {
      if (earlier === later || earlier.standing === 'TAKEN_OUT') continue;
      if (!wasOwed(earlier, earlier.owedSince, later.askedAt)) continue;
      const isMoved = earlier.standing === 'MOVED';
      if (passesOn) {
        // that one was paid after all, so as much less is owed for the one that was to replace it. It replaced it
        // only as a whole, with what is left of it beside the others that it replaced: not what was covered then
        if (isMoved) {
          // `left` knows already what turned out later, so it is not asked here
          const byHandThen = held.reduce(
            (all, one) => (one.of === earlier && one.by !== null ? all + one.amount : all),
            0n,
          );
          const replaced = earlier.amount - byHandThen;
          if (later.standing === 'UNPAID' && replaced <= gives) {
            take(later, smaller(replaced, earlier.gives));
            gives -= replaced;
          }
          continue;
        }
        // it takes the place of an earlier one only as a whole
        const isWhole = gives >= (left.get(earlier) ?? 0n);
        if (setAside.has(later) && isWhole && (left.get(earlier) ?? 0n) > 0n) gaveWay.add(later);
        if (setAside.has(later) || !isWhole) continue;
        gives -= take(earlier, gives);
        continue;
      }
      if (later.isSentAgain) {
        // it was owed beside the earlier one, or had its place as a whole (above), and being paid changes
        // neither: what is paid for it is for itself. Only what the provider gave beyond the asked amount is free
        const whole = left.get(earlier) ?? 0n;
        if (place < whole) {
          if (gives > place) gives -= take(earlier, gives - place);
          continue;
        }
        place -= whole;
      }
      const amount = take(earlier, gives);
      gives -= amount;
      if (later.standing === 'TAKEN_OUT' || later.last.isFound === true) {
        const since = later.askedAt;
        held = [...held, { until: later.last.failedAt, of: earlier, by: later, since, amount }];
      }
    }
    if (later.last.isFound === true) free.set(later, gives);
  }
  settle();
  let rest = asking;
  for (const line of lines) if (line.standing === 'UNPAID') rest -= take(line, rest);
  // whatever is still in `held` now was made by hand and stands
  const byHand = held.filter((cover) => cover.amount > 0n && !isForGivenUp(cover));
  const leftAt = (line: Line, at: Date): bigint =>
    history.findLast((one) => one.line === line && one.at <= at)?.left ?? line.amount;
  const isOwedAgainSince = (line: Line, closed: Date): boolean =>
    [...owedAgainAt.keys()].some((g) => g.of === line && g.from.getTime() === closed.getTime());
  const isPartGivenUp = (line: Line, at?: Date): boolean =>
    [...owedAgainAt].some(
      ([g, since]) => g.of === line && g.until === null && (at === undefined || since <= at),
    );
  return { left, byHand, leftAt, isOwedAgainSince, isPartGivenUp, gaveWay };
}

/** `allocate`, when those that are closed by `isClosed` without being given back until `at` stand in for nothing. */
function allocateWith(
  lines: readonly Line[],
  asking: bigint,
  givenUp: readonly GivenUp[],
  isClosed: (line: Line) => boolean,
  at?: Date,
): Allocation {
  const setAside = new Set<Line>();
  for (;;) {
    const allocation = allocate(lines, asking, setAside, givenUp);
    const leftOf = (l: Line): bigint =>
      at === undefined ? (allocation.left.get(l) ?? 0n) : allocation.leftAt(l, at);
    // what a person gave up of it is not in `leftOf` any more once it lost what had covered the rest
    const next = lines.findLast(
      (l) => isClosed(l) && !setAside.has(l) && (leftOf(l) > 0n || allocation.isPartGivenUp(l, at)),
    );
    if (next === undefined) return allocation;
    setAside.add(next);
  }
}

/** What was left of each refund when a person closed it, as everything stood then. */
function givenUpOf(now: RefundsNow): readonly GivenUp[] {
  const lines = linesOf(now, false);
  // it matters only once a refund made by hand was taken back
  if (!lines.some((l) => l.standing === 'TAKEN_OUT')) return [];
  const spansOf = (l: Line): readonly ClosedSpan[] =>
    l.standing === 'UNPAID' ? (now.closedSpans.get(l.last.id) ?? []) : [];
  const isClosedAt =
    (at: Date) =>
    (l: Line): boolean =>
      l.standing === 'WITHDRAWN'
        ? l.last.failedAt !== null && l.last.failedAt <= at
        : spansOf(l).some(({ from, until }) => from <= at && (until === null || until > at));
  return lines
    .flatMap((of) => spansOf(of).map((span) => ({ of, ...span })))
    .sort((a, b) => a.from.getTime() - b.from.getTime())
    .reduce<readonly GivenUp[]>((before, span) => {
      const then = allocateWith(lines, 0n, before, isClosedAt(span.from), span.from);
      const amount = then.leftAt(span.of, span.from);
      return amount === 0n ? before : [...before, { ...span, amount }];
    }, []);
}

/** `allocate`, once every one that a person closed or withdrew without it being given back stands in for nothing. */
function allocateNow(
  now: RefundsNow,
  { asking = 0n, paidOnly = false }: { readonly asking?: bigint; readonly paidOnly?: boolean },
): Allocation & { readonly lines: readonly Line[] } {
  const lines = linesOf(now, paidOnly);
  const isClosed = (l: Line): boolean =>
    l.standing === 'WITHDRAWN' ||
    (l.standing === 'UNPAID' && (paidOnly || now.notPaid.get(l.last.id) === 'CLOSED'));
  const here = new Map(lines.map((l) => [l.last.id, l]));
  const givenUp = givenUpOf(now).flatMap((g) => {
    const of = here.get(g.of.last.id);
    return of === undefined ? [] : [{ ...g, of }];
  });
  return { ...allocateWith(lines, asking, givenUp, isClosed), lines };
}

/**
 * The one rule for money that is still owed for refunds that were not paid (RS-14): the payer's page, the staff
 * page, the items and the commands all ask it. The answer is what is left to give back for each of them. A
 * refund that is asked for while others are owed goes against them, the oldest first, and what goes against one
 * is not there for the next. One that is sent again is paid for itself, and takes the place of an earlier one only
 * as a whole, as it did while it was owed. So one is owed no more when
 *
 * - refunds that were asked for since, and are paid or on their way, give back all of it, together with `asking`,
 *   the one that is asked for now;
 * - or at least as much was asked for again and that one was not paid either: then that one is owed, until a
 *   person closes it as not owed;
 * - or it was asked for in place of an earlier one that turned out to be paid after all.
 *
 * A refund that failed after it was recorded as paid (G-COM-005-37) is owed since two people took the record back.
 * One that was asked for before that was asked for beside it, not in its place. What two people recorded as given
 * back for it outside the provider (G-COM-005-40) is owed no more from then on.
 *
 * One that Fixora never asked for and that was taken back (G-COM-005-42) gives nothing: exactly what it covered is
 * owed again. What was asked for while it counted was asked for beside that, not in its place. But another one that
 * Fixora never asked for may have been made by hand in the place of the one that failed, so what is left of it goes
 * against that too, whichever of the two staff settled first. Otherwise the money could go back twice.
 *
 * When a person had closed the rest of what it covered as not owed, that rest stays given up (RO-21).
 *
 * A refund that was withdrawn keeps what went against it before, so that never moves to another one. With
 * `paidOnly`, only what was paid counts: not one that is still on its way, nor one that is owed instead.
 */
export function amountsStillOwed(
  now: RefundsNow,
  options: { readonly asking?: bigint; readonly paidOnly?: boolean } = {},
): ReadonlyMap<string, Money> {
  const { lines, left } = allocateNow(now, options);
  return new Map(
    lines
      .filter((l) => l.standing === 'UNPAID')
      .map((l) => [l.last.id, money(left.get(l) ?? 0n, l.last.amount.currency)]),
  );
}

/** What two people can still write down as given back another way for one refund that was not paid. */
export interface OutsideRoom {
  /** What is still owed for it. */
  readonly owed: Money;
  /** What only refunds made by hand, which Fixora never asked for, cover of it. */
  readonly byHand: Money;
}

/**
 * The refunds of which money can have been given back another way (G-COM-005-40), and how much. A refund made by hand
 * that was recorded first does not tell for which refund it was made, so what it covers can still be written down for
 * this one (G-COM-005-47): whichever of the two staff settle first, the end is the same. Never what a refund that
 * Fixora asked for covers. One that a person closed while something was left of it is not owed, also when a refund made
 * by hand was recorded since.
 */
export function outsideRoom(now: RefundsNow): ReadonlyMap<string, OutsideRoom> {
  const { lines, left, byHand, leftAt, isOwedAgainSince } = allocateNow(now, {});
  return new Map(
    lines.flatMap((l): [string, OutsideRoom][] => {
      const standing = l.standing === 'UNPAID' ? now.notPaid.get(l.last.id) : undefined;
      const owed = left.get(l) ?? 0n;
      const covered = byHand.reduce((all, one) => (one.of === l ? all + one.amount : all), 0n);
      if (standing === undefined || owed + covered === 0n) return [];
      // its items are closed once it is covered as a whole; before that a person said that it is not owed
      const closed = now.closedSpans.get(l.last.id)?.at(-1)?.from;
      const isGivenUp =
        owed > 0n ||
        (closed !== undefined && !isOwedAgainSince(l, closed) && leftAt(l, closed) > 0n);
      if (standing === 'CLOSED' && isGivenUp) return [];
      const { currency } = l.last.amount;
      return [[l.last.id, { owed: money(owed, currency), byHand: money(covered, currency) }]];
    }),
  );
}

/** The refunds that were not paid and that this one, made by hand, covers in whole or in part, and since when. */
export function coveredByHand(now: RefundsNow, refundId: string): ReadonlyMap<string, Date> {
  const since = new Map<string, Date>();
  for (const cover of allocateNow(now, {}).byHand) {
    if (cover.by?.last.id !== refundId || cover.of.standing !== 'UNPAID') continue;
    const first = since.get(cover.of.last.id);
    if (first === undefined || cover.since < first) since.set(cover.of.last.id, cover.since);
  }
  return since;
}

/**
 * The refunds that need an item that says that they are owed again, once `refundId`, made by hand, was taken out
 * between `before` and `after` (G-COM-005-42): what it covered, whole or in part, and what others had covered because
 * of it. Not one that a person had closed before it was covered, and not one that is covered in another way now.
 */
export function owedAgainWithout(
  refundId: string,
  before: RefundsNow,
  after: RefundsNow,
): ReadonlySet<string> {
  const lost = coveredByHand(before, refundId);
  const recorded = before.refunds.find((r) => r.id === refundId)?.requestedAt;
  const { gaveWay } = allocateNow(before, {});
  const instead = new Set([...gaveWay].map((l) => l.last.id));
  const candidates = [...amountsStillOwed(before)].flatMap(([id, left]) => {
    // closed as not owed, so the earlier one whose place it had is owed: opening it would take that place again
    if (instead.has(id)) return [];
    const since = lost.get(id);
    if (since === undefined && !isZero(left)) return [];
    const last = before.closedSpans.get(id)?.at(-1);
    const covered = since ?? recorded;
    const isClosedBefore = last?.until === null && covered !== undefined && last.from < covered;
    return isClosedBefore || !after.notPaid.has(id) ? [] : [id];
  });
  // The items of these were closed because nothing was owed. Each counts as open from the moment on which the record
  // was taken back: otherwise one with something left would read as closed by a person, and would stand in for nothing
  const takenBack = after.refunds.find((r) => r.id === refundId)?.failedAt ?? null;
  const left = amountsStillOwed({
    refunds: after.refunds,
    notPaid: new Map([...after.notPaid, ...candidates.map((id) => [id, 'OWED'] as const)]),
    closedSpans: new Map(
      [...after.closedSpans].map(([id, spans]) => [
        id,
        candidates.includes(id)
          ? spans.map((span) => (span.until === null ? { ...span, until: takenBack } : span))
          : spans,
      ]),
    ),
  });
  return new Set(
    candidates.filter((id) => {
      const owed = left.get(id);
      return owed !== undefined && !isZero(owed);
    }),
  );
}

/** Whether nothing is owed any more for this refund that was not paid (`amountsStillOwed`). */
export const isRefundCovered = (
  owed: Pick<Refund, 'id'>,
  now: RefundsNow,
  options?: { readonly asking?: bigint; readonly paidOnly?: boolean },
): boolean => {
  const left = amountsStillOwed(now, options).get(owed.id);
  return left !== undefined && isZero(left);
};
