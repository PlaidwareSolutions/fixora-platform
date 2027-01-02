import type { EventOrder } from '@fixora/platform-payments';

import type { Refund } from '../../domain/aggregates/model.js';
import { refundedAmount, replacedRefunds } from '../../domain/state-machines/payment-operations.js';

/** When something happened: its number, or only its time when it was written before it was numbered. */
export interface Moment {
  readonly order?: EventOrder | undefined;
  readonly at: Date;
}

/** An item that says that a refund is owed was closed, or was opened. */
export interface ItemEvent extends Moment {
  readonly kind: 'CLOSED' | 'OPENED';
}

/** What is known of one refund besides its own record. */
export interface RefundItems {
  /** Since when no item said any more that it is owed, and since when one did again. */
  readonly events: readonly ItemEvent[];
  /** Since when it is known that it was not paid; left out when no item ever said so. */
  readonly unpaidSince?: Moment;
}

export interface ReplayInput {
  readonly refunds: readonly Refund[];
  /** The refunds that were not paid, as far as is known now. */
  readonly isUnpaid: (refundId: string) => boolean;
  readonly itemsOf: (refundId: string) => RefundItems | undefined;
  /** Those that a person closed, and nothing says when. */
  readonly isClosedNow: (refundId: string) => boolean;
  /** Only what was paid counts, not what is still on its way. */
  readonly paidOnly: boolean;
}

/** One refund with every try of it: sending a declined one again makes a new row that replaces it. */
export interface Line {
  /** The newest try, the one that people see. */
  readonly last: Refund;
  /** `BY_HAND`: made at the provider without a request of Fixora, so it was never owed itself. */
  readonly standing: 'UNPAID' | 'WITHDRAWN' | 'PAID' | 'BY_HAND';
  /** It is sent again for the same amount only. */
  readonly amount: bigint;
  readonly gives: bigint;
  /** Whether a try of it was declined and it was sent again, so it was owed for itself. */
  readonly isSentAgain: boolean;
  /** The one that it was sent again for, when that one was paid after all and so stands by itself. */
  readonly sentAgainFor: string | null;
  readonly asked: Place;
  /** Whether it counted as paid from when it was asked for: nobody knew yet that it would not be. */
  readonly isPaidAtOnce: boolean;
  /** When money came for it after it had been owed. */
  readonly arrived: Place | null;
  /** When its record was taken back: it is owed since then, or, made by hand, covers nothing any more. */
  readonly takenBack: Place | null;
}

/** A place in the order of events. What was not numbered stands behind the last number before its time. */
interface Place {
  readonly order: number;
  readonly at: number;
}
const NEVER: Place = { order: Number.POSITIVE_INFINITY, at: 0 };
const compare = (a: Place, b: Place): number =>
  a.order === b.order ? a.at - b.at : a.order < b.order ? -1 : 1;
const isBefore = (a: Place, b: Place): boolean => compare(a, b) < 0;

const isNumbered = (moment: Moment): moment is Moment & { readonly order: EventOrder } =>
  moment.order !== undefined && moment.order > 0;

/**
 * Places everything of one payment. Rows from before the counter have only their times, and so have the ends of
 * refunds that were written after the counter began and before it numbered them: they stand behind the last number
 * that was given out until then.
 */
function placer(numbered: readonly Moment[]): (moment: Moment) => Place {
  return (moment) => {
    if (isNumbered(moment)) return { order: moment.order, at: 0 };
    const at = moment.at.getTime();
    // a number below zero says itself that it is older than the counter
    if (moment.order !== undefined) return { order: 0, at };
    const known = numbered.filter((one) => isNumbered(one) && one.at.getTime() <= at);
    return { order: known.reduce((last, { order = 0 }) => Math.max(last, order), 0), at };
  };
}

const requestedMoment = (r: Refund): Moment => ({
  order: r.requestedOrder ?? r.recordedOrder,
  at: r.requestedAt,
});
const endedMoment = (r: Refund): Moment | null => {
  const at = r.failedAt ?? r.completedAt;
  return at === null ? null : { order: r.endedOrder, at };
};

type Fact = { readonly at: Place; readonly line: Line } & (
  | { readonly kind: 'ASKED' | 'ARRIVED' | 'WITHDRAWN' | 'TAKEN_BACK' | 'CLOSED' | 'OPENED' }
  /** Two people confirmed that so much was given back for it outside the provider (G-COM-005-40). */
  | { readonly kind: 'OUTSIDE'; readonly amount: bigint }
);

/** Only for rows without a number, of which two can have the same time. */
function rank({ kind, at, line }: Fact): number {
  if (kind === 'ARRIVED') return compare(at, line.asked) === 0 ? 5 : 1;
  if (kind === 'CLOSED') return line.standing === 'WITHDRAWN' ? 2 : 7;
  return { TAKEN_BACK: 0, WITHDRAWN: 3, ASKED: 4, OUTSIDE: 6, OPENED: 8 }[kind];
}

function linesOf(input: ReplayInput, placeOf: (moment: Moment) => Place): readonly Line[] {
  const { refunds, isUnpaid, itemsOf, paidOnly } = input;
  const replaced = new Set(refunds.map((r) => r.replacesRefundId));
  const isByHand = (r: Refund): boolean => r.isFound === true || r.isTakenOut === true;
  const lines = refunds
    .filter((r) => r.status !== 'FAILED' || !replaced.has(r.id))
    .map((last): Line => {
      // one that counts again although it was sent again, because it was said to be paid, stands by itself
      const tries = replacedRefunds(refunds, last.id);
      const paidAfterAll = tries.findIndex((r) => r.status !== 'FAILED');
      const declined = paidAfterAll < 0 ? tries : tries.slice(0, paidAfterAll);
      const first = declined.at(-1) ?? last;
      const standing = isByHand(last)
        ? 'BY_HAND'
        : last.status === 'REQUESTED' && isUnpaid(last.id)
          ? 'UNPAID'
          : last.status === 'FAILED'
            ? 'WITHDRAWN'
            : 'PAID';
      const ended = endedMoment(last);
      const paidSince = ended === null || last.status !== 'COMPLETED' ? NEVER : placeOf(ended);
      const sent = placeOf(requestedMoment(last));
      // two are never on their way at once: when another one was asked for, this one was known not to be paid
      const isPassed =
        last.status === 'COMPLETED' &&
        refunds.some((r) => {
          if (r === last || tries.includes(r) || isByHand(r)) return false;
          const other = placeOf(requestedMoment(r));
          return isBefore(sent, other) && isBefore(other, paidSince);
        });
      // the record that was taken back may be that of an earlier try
      const back = [last, ...declined].find((r) => r.takenBackAt !== undefined);
      const wasUnpaid =
        itemsOf(last.id)?.unpaidSince !== undefined || isPassed || last.takenBackAt !== undefined;
      const isOnItsWay = standing === 'PAID' && last.status !== 'COMPLETED';
      const isPaidAtOnce =
        standing !== 'BY_HAND' &&
        (back !== undefined || (standing === 'PAID' && declined.length === 0 && !wasUnpaid));
      return {
        last,
        standing,
        amount: last.amount.amountMinor,
        gives: isOnItsWay && paidOnly ? 0n : refundedAmount(last).amountMinor,
        isSentAgain: declined.length > 0 || replaced.has(last.id),
        sentAgainFor: tries[paidAfterAll]?.id ?? null,
        asked: placeOf(requestedMoment(first)),
        isPaidAtOnce,
        arrived:
          standing !== 'PAID' || (isPaidAtOnce && back === undefined)
            ? null
            : wasUnpaid
              ? paidSince
              : sent,
        takenBack:
          standing === 'BY_HAND'
            ? last.status === 'FAILED' && ended !== null
              ? placeOf(ended)
              : null
            : back?.takenBackAt === undefined
              ? null
              : placeOf({ order: back.takenBackOrder, at: back.takenBackAt }),
      };
    });
  return lines.sort((a, b) => compare(a.asked, b.asked));
}

function factsOf(
  { itemsOf }: ReplayInput,
  lines: readonly Line[],
  placeOf: (moment: Moment) => Place,
): readonly Fact[] {
  return lines
    .flatMap((line): Fact[] => {
      const { last, standing } = line;
      const ended = endedMoment(last);
      return [
        { kind: 'ASKED', at: line.asked, line },
        ...(line.takenBack === null
          ? []
          : [{ kind: 'TAKEN_BACK' as const, at: line.takenBack, line }]),
        ...(line.arrived === null ? [] : [{ kind: 'ARRIVED' as const, at: line.arrived, line }]),
        // withdrawn: whoever did that says that it is not owed
        ...(standing === 'WITHDRAWN' && ended !== null
          ? (['CLOSED', 'WITHDRAWN'] as const).map((kind) => ({ kind, at: placeOf(ended), line }))
          : []),
        ...(last.outside ?? []).flatMap((o): Fact[] =>
          o.confirmedAt === null
            ? []
            : [
                {
                  kind: 'OUTSIDE',
                  at: placeOf({ order: o.confirmedOrder, at: o.confirmedAt }),
                  line,
                  amount: o.amount.amountMinor,
                },
              ],
        ),
        ...(itemsOf(last.id)?.events ?? []).map((e): Fact => ({
          kind: e.kind,
          at: placeOf(e),
          line,
        })),
      ];
    })
    .sort((a, b) => compare(a.at, b.at) || rank(a) - rank(b))
    .filter((fact, index, all) => !isTakenBackAtOnce(fact, all[index + 1], all[index - 1]));
}

/**
 * A step that ends a request closes the item and opens another one. Whenever the next thing that happened to the payment
 * was that the same refund got an item again, nobody had said for good that it is not owed: neither counts.
 */
const isTakenBackAtOnce = (fact: Fact, next?: Fact, before?: Fact): boolean => {
  const isPair = (closed?: Fact, opened?: Fact): boolean =>
    closed?.kind === 'CLOSED' && opened?.kind === 'OPENED' && closed.line === opened.line;
  return isPair(fact, next) || isPair(before, fact);
};

/** What is owed for one refund at one point of the replay. */
export interface Debt {
  readonly line: Line;
  owed: bigint;
  /** What a person closed as not owed. Money can still go against it, as it did before it was closed. */
  givenUp: bigint;
  /** It was closed as not owed, so the ones whose place it had are owed instead, each for so much. */
  instead: readonly { readonly of: Debt; readonly amount: bigint }[];
  /** How often its item was opened and closed: what covered it before stands for something else since. */
  closing: number;
  /** So much of it needs nothing any more: the one whose place it had was paid after all. */
  notNeeded: bigint;
  /** Paid or withdrawn: nothing goes against it any more. */
  isOver: boolean;
  /** Whether a person said last that it is not owed. */
  isGivenUp: boolean;
}

/** Why a part of a refund is not owed any more. */
export interface Cover {
  /**
   * `MONEY`: this refund gave it back. `PLACE`: this one was asked for in its place, and is owed instead. `OUTSIDE`:
   * it was given back another way, for this refund only.
   */
  readonly kind: 'MONEY' | 'PLACE' | 'OUTSIDE';
  readonly by: Line;
  of: Debt;
  amount: bigint;
  /** It covers what a person had closed as not owed, since this closing; `null`: what was owed. */
  closing: number | null;
}

export interface Replayed {
  readonly debts: readonly Debt[];
  readonly covers: readonly Cover[];
  /** What the customer got beyond all that was owed: it stands for no refund, and is taken off none by itself. */
  readonly overpaid: bigint;
}

/** What is left of a refund, also when a person closed it, until the ones that are owed instead are given back. */
export const leftOf = (debt: Debt): bigint =>
  debt.instead.reduce(
    (all, { of, amount }) => all + smaller(amount, leftOf(of)),
    debt.owed + debt.givenUp,
  );

const smaller = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const whole = (debt: Debt): bigint => debt.owed + debt.givenUp;

/**
 * What is owed for each refund of one payment. Everything that happened is gone through once, in the order in which it
 * did (G-COM-005-49), so whatever people decided is judged by what was known then, never by what came out later. Each
 * amount of money covers one refund at a time, and is taken back from exactly that one when it fails.
 */
class Ledger {
  readonly #debts = new Map<Line, Debt>();
  #covers: Cover[] = [];
  /** What is left of the ones made by hand, and what came free of the others. */
  readonly #free = new Map<Line, bigint>();
  /** Confirmed as given back another way while something else still covered that: for this one only, once it is owed. */
  readonly #outsideRest = new Map<Debt, bigint>();
  /** For one that counts as paid: whose place it had taken if it had not been, and what was left of each then. */
  readonly #places = new Map<Line, ReadonlyMap<Debt, bigint>>();
  /** What was left of each earlier one when a refund was asked for. */
  readonly #leftThen = new Map<Line, ReadonlyMap<Debt, Pick<Debt, 'owed' | 'givenUp'>>>();

  get replayed(): Replayed {
    return {
      debts: [...this.#debts.values()].sort((a, b) => compare(a.line.asked, b.line.asked)),
      covers: this.#covers,
      overpaid: this.#overpaid,
    };
  }

  get #overpaid(): bigint {
    // what is still on its way is nothing that the customer has
    const free = [...this.#free].filter(([by]) => by.last.status === 'COMPLETED');
    // given back another way for one that was paid after all: the customer has that twice, less what was paid too little
    const twice = [...this.#debts.values()].map((debt) => {
      const { line } = debt;
      if (!debt.isOver || line.last.status !== 'COMPLETED') return 0n;
      const outside = this.#of(debt)
        .filter((c) => c.kind === 'OUTSIDE')
        .reduce((all, c) => all + c.amount, this.#outsideRest.get(debt) ?? 0n);
      const beyond = outside + line.gives - line.amount;
      return beyond < 0n ? 0n : smaller(beyond, outside);
    });
    return [...free.map(([, amount]) => amount), ...twice].reduce((all, one) => all + one, 0n);
  }

  add(fact: Fact): void {
    const { line } = fact;
    const debt = this.#debts.get(line);
    if (fact.kind === 'ASKED') this.#ask(line);
    else if (fact.kind === 'TAKEN_BACK') this.#takeBack(line);
    else if (debt === undefined) return;
    else if (fact.kind === 'ARRIVED') this.#arrive(debt);
    else if (fact.kind === 'WITHDRAWN') debt.isOver = true;
    else if (fact.kind === 'OUTSIDE') this.#giveOutside(debt, fact.amount);
    else if (fact.kind === 'CLOSED') this.close(debt);
    else this.#open(debt);
    this.#coverWithRest();
  }

  /** The ones asked for before `line` that something can go against, the oldest first. */
  #before(line: Line): readonly Debt[] {
    return [...this.#debts.values()]
      .filter((d) => !d.isOver && isBefore(d.line.asked, line.asked))
      .sort((a, b) => compare(a.line.asked, b.line.asked));
  }

  #of(debt: Debt): readonly Cover[] {
    return this.#covers.filter((c) => c.of === debt && c.amount > 0n);
  }

  /** Takes up to `upTo` off what is owed, or, once nothing is, off what a person gave up. */
  #take(debt: Debt, upTo: bigint, by: Pick<Cover, 'kind' | 'by'>): bigint {
    const isOwed = debt.owed > 0n;
    const amount = smaller(upTo, isOwed ? debt.owed : debt.givenUp);
    if (amount <= 0n) return 0n;
    if (isOwed) debt.owed -= amount;
    else debt.givenUp -= amount;
    this.#covers.push({ ...by, of: debt, amount, closing: isOwed ? null : debt.closing });
    return amount;
  }

  #takeWhole(debt: Debt, upTo: bigint, by: Pick<Cover, 'kind' | 'by'>): bigint {
    const amount = this.#take(debt, upTo, by);
    return amount + this.#take(debt, upTo - amount, by);
  }

  #owe(line: Line, owed: bigint): Debt {
    const debt = {
      line,
      owed,
      givenUp: 0n,
      instead: [],
      notNeeded: 0n,
      closing: 0,
      isOver: false,
      isGivenUp: false,
    };
    this.#debts.set(line, debt);
    return debt;
  }

  /** Money that is free goes only against what was asked for before it (RS-14, RO-18). */
  #coverWithRest(): void {
    for (const [debt, rest] of this.#outsideRest) {
      if (debt.isOver || debt.owed === 0n) continue;
      const goes = this.#take(debt, rest, { kind: 'OUTSIDE', by: debt.line });
      this.#outsideRest.set(debt, rest - goes);
    }
    for (const by of this.#free.keys()) {
      for (const debt of this.#before(by)) {
        const has = this.#free.get(by) ?? 0n;
        this.#free.set(by, has - this.#take(debt, has, { kind: 'MONEY', by }));
      }
    }
  }

  #ask(line: Line): void {
    if (line.standing === 'BY_HAND') {
      this.#free.set(line, line.gives);
      return;
    }
    this.#leftThen.set(line, new Map(this.#before(line).map((d) => [d, { ...d }])));
    const places = this.#choosePlaces(line);
    if (line.isPaidAtOnce) {
      this.#places.set(line, places);
      // one that was taken back since had been paid whole
      this.#pay(line, line.takenBack === null ? line.gives : line.amount);
      return;
    }
    this.#owe(line, line.amount);
    for (const [debt, left] of places) this.#takeWhole(debt, left, { kind: 'PLACE', by: line });
  }

  /** One that is not paid takes the place of earlier ones, each only as a whole (RS-14). */
  #choosePlaces(line: Line): ReadonlyMap<Debt, bigint> {
    let rest = line.amount;
    const chosen = new Map<Debt, bigint>();
    for (const debt of this.#inTurn(line)) {
      const left = whole(debt);
      if (left === 0n || left > rest) continue;
      rest -= left;
      chosen.set(debt, left);
    }
    return chosen;
  }

  /** The oldest first, but the one that it was sent again for before all others. */
  #inTurn(line: Line): readonly Debt[] {
    const isFor = (d: Debt): boolean => d.line.last.id === line.sentAgainFor;
    const before = this.#before(line);
    return [...before.filter(isFor), ...before.filter((d) => !isFor(d))];
  }

  /**
   * The rule for money that Fixora paid (RS-14): for the ones that were owed when it was asked for, the oldest first.
   * OPEN RULE (G-COM-005-38), here only: also when it was paid after all, as if it had been paid at once.
   * The answer: what is left of it.
   */
  #pay(line: Line, gives: bigint, own: readonly Cover[] = []): bigint {
    const by = { kind: 'MONEY', by: line } as const;
    const then = this.#leftThen.get(line);
    const goesTo = this.#inTurn(line).map((debt) => {
      const { owed = 0n, givenUp = 0n } = then?.get(debt) ?? {};
      // at least what it stood for: it can have got the place of a later one that was closed since
      const stood = own.reduce((all, c) => (c.of === debt ? all + c.amount : all), 0n);
      return { debt, left: { owed: owed > stood ? owed : stood, givenUp } };
    });
    let rest = gives;
    if (!line.isPaidAtOnce) {
      // what a person gave up comes after what is owed
      for (const { debt, left } of goesTo) {
        if (debt.owed === 0n) continue;
        const goes = this.#take(debt, smaller(rest, left.owed), by);
        left.owed -= goes;
        rest -= goes;
      }
    }
    for (const { debt, left } of goesTo) {
      if (!line.isPaidAtOnce && debt.owed > 0n) continue;
      const upTo = left.owed + left.givenUp;
      rest -= this.#takeWhole(debt, smaller(rest, upTo), by);
    }
    return rest;
  }

  /** Money came for one that was owed. */
  #arrive(debt: Debt): void {
    const { line } = debt;
    const freeBefore = new Map(this.#free);
    const own = this.#covers.filter((c) => c.kind === 'PLACE' && c.by === line);
    const outside = this.#of(debt).filter((c) => c.kind === 'OUTSIDE');
    debt.isOver = true;
    // what it stood for is paid by it now
    this.#giveBack(own);
    let rest = line.gives;
    if (line.isSentAgain) {
      // it is paid for itself and for the ones whose place it had. Only what came beyond that is for others
      for (const { of, amount, closing } of own) {
        // it stood for what a person had given up, and that is not there any more
        if (closing !== null && closing !== of.closing) continue;
        rest -= this.#takeWhole(of, smaller(rest, amount), { kind: 'MONEY', by: line });
      }
      rest = line.gives > line.amount ? smaller(rest, line.gives - line.amount) : 0n;
    }
    const beyond = line.isSentAgain ? line.gives - rest : 0n;
    const left =
      this.#pay(
        line,
        rest,
        own.filter((c) => c.closing === null),
      ) +
      beyond -
      (line.amount - debt.notNeeded);
    if (left > 0n) this.#free.set(line, left);
    // less came than it stood for: what had been given back for it another way was for the rest
    let short = own.reduce((all, c) => all + c.amount, 0n) - line.gives;
    for (const one of outside) {
      for (const { of } of own) {
        if (short <= 0n) break;
        const goes = this.#take(of, smaller(short, one.amount), { kind: 'OUTSIDE', by: line });
        one.amount -= goes;
        short -= goes;
      }
    }
    // paid with less than was asked for: only so much less is needed
    const missing = line.amount - line.gives - whole(debt);
    for (const { of } of own) this.#stayGivenUp(of);
    this.#relieve(debt, line.amount - (missing > 0n ? missing : 0n));
    this.#spendFreed(freeBefore);
  }

  /**
   * What came free goes against what was asked for before it, also where another one was asked for in its place since:
   * that one is owed less then.
   */
  #spendFreed(before: ReadonlyMap<Line, bigint>): void {
    this.#coverWithRest();
    for (const by of [...this.#free.keys()]) {
      for (const debt of this.#before(by)) {
        for (const place of this.#of(debt)) {
          const has = this.#free.get(by) ?? 0n;
          const freed = has - (before.get(by) ?? 0n);
          if (place.kind !== 'PLACE' || place.closing !== null || freed <= 0n) continue;
          const goes = smaller(freed, place.amount);
          this.#free.set(by, has - goes);
          this.#covers.push({ kind: 'MONEY', by, of: debt, amount: goes, closing: place.closing });
          this.#release(place, goes);
          this.#coverWithRest();
        }
      }
    }
  }

  /**
   * So much less is needed for it, because it was paid after all, or the one whose place it had was. What had covered
   * that is free: money for the others, and one that was asked for in its place is owed that much less.
   * Not what was given back another way: two people confirmed it for this one (G-COM-005-49).
   */
  #relieve(debt: Debt, amount: bigint): void {
    let rest = amount;
    debt.notNeeded += amount;
    const less = smaller(rest, debt.owed);
    debt.owed -= less;
    rest -= less;
    const lessGivenUp = smaller(rest, debt.givenUp);
    debt.givenUp -= lessGivenUp;
    rest -= lessGivenUp;
    for (const one of this.#of(debt).toReversed()) {
      if (one.kind === 'OUTSIDE') continue;
      const freed = smaller(rest, one.amount);
      rest -= freed;
      this.#release(one, freed);
    }
  }

  #release(one: Cover, freed: bigint): void {
    if (freed === 0n) return;
    one.amount -= freed;
    if (one.kind === 'MONEY') this.#free.set(one.by, (this.#free.get(one.by) ?? 0n) + freed);
    const instead = this.#debts.get(one.by);
    if (one.kind === 'PLACE' && instead !== undefined) this.#relieve(instead, freed);
  }

  /** What these covered is owed, or was given up, as before. */
  #giveBack(lost: readonly Cover[]): void {
    this.#covers = this.#covers.filter((c) => !lost.includes(c));
    for (const { of, amount, closing } of lost) {
      if (amount === 0n) continue;
      if (closing === null) of.owed += amount;
      else if (closing === of.closing) of.givenUp += amount;
    }
  }

  /** A part of it is owed again: what a person closed beside that stays closed for good (RO-21). */
  #stayGivenUp(debt: Debt): void {
    if (debt.owed === 0n || !debt.isGivenUp) return;
    debt.givenUp = 0n;
    debt.closing += 1;
    debt.isGivenUp = false;
  }

  #takeBack(line: Line): void {
    this.#free.delete(line);
    const lost = this.#covers.filter((c) => c.by === line && c.kind === 'MONEY');
    this.#giveBack(lost);
    for (const { of, amount, closing } of lost) {
      if (closing !== null || amount === 0n) continue;
      // exactly what it covered is owed again; what a person closed beside it stays closed for good (RO-21)
      of.givenUp = 0n;
      of.closing += 1;
      of.isGivenUp = false;
    }
    if (line.standing === 'BY_HAND') return;
    // it was paid, and is owed since now, in the place of those whose place it would have had
    const debt = this.#owe(line, line.amount);
    for (const [earlier, left] of this.#places.get(line) ?? []) {
      const takes = this.#takeWhole(earlier, left, { kind: 'PLACE', by: line });
      this.#relieve(debt, left - takes);
    }
  }

  /**
   * Two people wrote down that money of it went out another way, although one made by hand covered it (G-COM-005-47):
   * so that one was never for this money, and is free for the others. The newest one gives way first.
   */
  #giveOutside(debt: Debt, amount: bigint): void {
    if (debt.isOver) return;
    const by = { kind: 'OUTSIDE', by: debt.line } as const;
    let rest = amount - this.#take(debt, amount, by);
    for (const one of this.#of(debt).toReversed()) {
      if (one.by.standing !== 'BY_HAND' || one.closing !== null) continue;
      const freed = smaller(rest, one.amount);
      if (freed === 0n) continue;
      rest -= freed;
      this.#release(one, freed);
      this.#covers.push({ ...by, of: debt, amount: freed, closing: null });
    }
    this.#outsideRest.set(debt, (this.#outsideRest.get(debt) ?? 0n) + rest);
  }

  /**
   * A person says that it is not owed. What it stood for is owed again (RS-17), less what was given back for it
   * meanwhile. What is left beyond that is given up. Nothing was left: it was closed because others covered it.
   */
  close(debt: Debt): void {
    debt.closing += 1;
    if (debt.owed === 0n) return;
    debt.isGivenUp = true;
    const places = this.#placesOf(debt);
    for (const place of places) if (place.closing === null) this.#returnPlace(debt, place);
    // a person had given that one up already: it stays so, for what nothing covered since
    for (const place of places) {
      const { of, closing } = place;
      if (closing === null || closing !== of.closing) continue;
      const amount = smaller(place.amount, debt.owed);
      place.amount -= amount;
      of.givenUp += amount;
      debt.owed -= amount;
      debt.instead = [...debt.instead, { of, amount }];
    }
    debt.givenUp += debt.owed;
    debt.owed = 0n;
  }

  #placesOf(debt: Debt): readonly Cover[] {
    return this.#covers.filter((c) => c.kind === 'PLACE' && c.by === debt.line && c.amount > 0n);
  }

  /** `debt` was closed as not owed, so the one whose place it had stands again, less what was given back for `debt`. */
  #returnPlace(debt: Debt, place: Cover): void {
    const { of } = place;
    this.#giveBack([place]);
    let room = place.amount;
    for (const one of this.#of(debt)) {
      const goes = one.closing === null ? smaller(room, one.amount) : 0n;
      if (goes === 0n) continue;
      one.amount -= goes;
      room -= goes;
      of.owed -= goes;
      this.#covers.push({ ...one, of, amount: goes });
    }
    const instead = smaller(room, debt.owed);
    debt.owed -= instead;
    debt.instead = [...debt.instead, { of, amount: instead }];
    const rest = this.#outsideRest.get(debt) ?? 0n;
    this.#outsideRest.set(of, (this.#outsideRest.get(of) ?? 0n) + rest);
    this.#outsideRest.delete(debt);
    this.#stayGivenUp(of);
  }

  /**
   * Somebody says again that it is owed: all of it, also what had covered the closed part, and in the place of the ones
   * whose place it had.
   */
  #open(debt: Debt): void {
    for (const one of this.#of(debt)) if (one.closing === debt.closing) one.closing = null;
    // not when only what it lost since is owed again: what a person closed beside that stays so (RO-21)
    if (debt.isGivenUp) {
      for (const { of, amount } of debt.instead) {
        if (!of.isOver) debt.owed += this.#takeWhole(of, amount, { kind: 'PLACE', by: debt.line });
      }
    }
    debt.isGivenUp = false;
    debt.instead = [];
    debt.owed += debt.givenUp;
    debt.givenUp = 0n;
    debt.closing += 1;
    for (const place of this.#of(debt)) {
      // the one that was asked for in its place was closed as not owed before
      const later = place.kind === 'PLACE' ? this.#debts.get(place.by) : undefined;
      if (later?.isGivenUp === true && place.closing === null) this.#returnPlace(later, place);
    }
  }

  settle(): void {
    this.#coverWithRest();
  }
}

/** What is owed for each refund of one payment, worked out from everything that happened to it (G-COM-005-49). */
export function replayRefunds(input: ReplayInput): Replayed {
  const placeOf = placer(
    input.refunds.flatMap((r): readonly Moment[] =>
      [
        requestedMoment(r),
        endedMoment(r) ?? [],
        r.takenBackAt === undefined ? [] : { order: r.takenBackOrder, at: r.takenBackAt },
        ...(input.itemsOf(r.id)?.events ?? []),
        input.itemsOf(r.id)?.unpaidSince ?? [],
      ].flat(),
    ),
  );
  const ledger = new Ledger();
  for (const fact of factsOf(input, linesOf(input, placeOf), placeOf)) ledger.add(fact);
  // the newest first: what it stood for is owed again, and may be closed as well
  for (const debt of ledger.replayed.debts.toReversed()) {
    if (debt.line.standing !== 'UNPAID' || !input.isClosedNow(debt.line.last.id)) continue;
    ledger.close(debt);
    ledger.settle();
  }
  return ledger.replayed;
}
