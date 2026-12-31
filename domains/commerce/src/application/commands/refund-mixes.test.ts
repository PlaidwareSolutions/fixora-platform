import { createHash } from 'node:crypto';
import { env } from 'node:process';

import type { Money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import { type RefundsNow, amountsStillOwed, outsideRoom, owedWithoutItem } from './refund-cover.js';
import {
  type Asked,
  type Clock,
  RefundHistory,
  drawFrom,
  inDollars,
} from './refund-history.test-support.js';

/**
 * What is owed after any mix of events, against sums that do not use the replay (G-COM-005-49). The histories are drawn
 * with a fixed seed. The suite runs a small set; `MIX_HISTORIES` makes a long run, `MIX_SHOW` prints what was counted.
 */

/** What can happen beside refunds that were asked for and declined, and items that people close. */
const EXTRAS = ['outside', 'paid', 'anew', 'again', 'late'] as const;
const BY_HAND = ['hand', 'hand', 'close', 'back', 'back'] as const;
type Step = 'hand' | 'back' | 'close' | (typeof EXTRAS)[number];

/** What the sums know of one that was asked for. */
interface Sums {
  /** What it was asked for beyond the earlier ones whose place it took. */
  readonly beyond: number;
  /** Others were still owed beside it when it was asked for. */
  readonly isBeside: boolean;
  /** What was left of it when others were asked for in its place, by them. */
  readonly placed: {
    readonly by: Asked;
    readonly dollars: number;
    /** A person had closed it before. */
    readonly wasClosed: boolean;
  }[];
  /** The ones whose place it had, and are owed instead since a person closed it, each for so much. */
  instead: readonly { readonly of: Asked; readonly dollars: number }[];
}
interface ByHand {
  readonly id: string;
  readonly dollars: number;
  /** More than was owed then. */
  readonly tooMuch: number;
  isGone: boolean;
}

interface MixResult {
  readonly events: readonly string[];
  /** What is owed after each event, for every refund. */
  readonly shown: readonly string[];
  readonly wrong: string | null;
}

export function runMix(
  seed: number,
  steps: readonly Step[],
  {
    clock = 'steady',
    length = 14,
    isClosing = true,
    observe,
  }: {
    readonly clock?: Clock;
    readonly length?: number;
    readonly isClosing?: boolean;
    readonly observe?: (now: RefundsNow, event: string) => void;
  } = {},
): MixResult {
  const draw = drawFrom(seed);
  const history = new RefundHistory(clock, seed + 1, isClosing);
  const hands: ByHand[] = [];
  const sums = new Map<Asked, Sums>();
  const sumsOf = (one: Asked): Sums => {
    const own = sums.get(one);
    if (own === undefined) throw new Error('not asked for');
    return own;
  };

  const insteadOf = (one: Asked, now: RefundsNow): number =>
    sumsOf(one).instead.reduce(
      (all, { of, dollars }) => all + Math.min(dollars, history.leftOf(of, now)),
      0,
    );

  // Owed is at least what was asked for less what the customer got and what a person gave up. And at most that, and
  // what the rules say of money that came when less than it was owed: it goes against nothing that is asked for later
  let wanted = 0;
  /** Paid after all, one counts for the ones owed when it was asked for, and not for itself (G-COM-005-38). */
  let forEarlier = 0;
  let got = 0;
  let spare = 0;
  let givenUp = 0;
  const receive = (dollars: number, owedBefore: number, more = 0): number => {
    got += dollars;
    const tooMuch = Math.min(dollars, Math.max(0, dollars - owedBefore) + more);
    spare += tooMuch;
    return tooMuch;
  };

  const ask = (key: string, dollars: number): void => {
    const now = history.read();
    const others = history.total(now);
    const takes: { one: Asked; left: number }[] = [];
    let rest = dollars;
    let stoodFor = 0;
    for (const one of history.unpaid) {
      // of one that was closed only what was given up: the ones whose place it had are owed themselves
      const left = history.leftOf(one, now) - (one.isOpen ? 0 : insteadOf(one, now));
      if (left === 0 || left > rest) continue;
      rest -= left;
      if (one.isOpen) stoodFor += left;
      takes.push({ one, left });
    }
    const by = history.ask(key, dollars);
    for (const { one, left } of takes)
      sumsOf(one).placed.push({ by, dollars: left, wasClosed: !one.isOpen });
    const beyond = dollars - stoodFor;
    sums.set(by, { beyond, isBeside: others > stoodFor, placed: [], instead: [] });
    wanted += beyond;
  };
  const amounts = draw([[50], [50, 30], [40, 30], [50, 40, 20], [40, 10]]) ?? [];
  // each is smaller than the one before, so none of these takes the place of an earlier one
  amounts.forEach((dollars, index) => {
    ask(`r${String(index)}`, dollars);
  });

  const events: string[] = [];
  const shown: string[] = [];
  let made = 0;
  const nextName = (kind: string): string => `${kind}${String((made += 1))}`;
  for (let index = 0; index < length; index += 1) {
    const step = draw(steps);
    const before = history.read();
    const owedBefore = history.total(before);
    /** Money that comes and an item that is closed never add to what is owed. */
    let mayRise = 0;
    if (step === 'hand') {
      const dollars = draw([10, 20, 30, 50, 60]) ?? 0;
      if (hands.length >= 4) continue;
      const id = nextName('h');
      events.push(`${id} ${String(dollars)} by hand`);
      history.hand(id, dollars);
      hands.push({ id, dollars, tooMuch: receive(dollars, owedBefore), isGone: false });
    } else if (step === 'back') {
      const one = draw(hands.filter((h) => !h.isGone));
      if (one === undefined) continue;
      events.push(`${one.id} taken back`);
      one.isGone = true;
      history.takeBack(one.id);
      got -= one.dollars;
      spare = Math.max(0, spare - one.tooMuch);
      mayRise = one.dollars;
    } else if (step === 'paid') {
      const dollars = draw([10, 20, 30, 40]) ?? 0;
      events.push(`${String(dollars)} paid`);
      history.pay(nextName('d'), dollars);
      receive(dollars, owedBefore);
    } else if (step === 'anew') {
      if (history.asked.length > 4) continue;
      const dollars = draw([10, 20, 30, 40]) ?? 0;
      const key = nextName('c');
      events.push(`${key} ${String(dollars)} asked anew`);
      ask(key, dollars);
      mayRise = dollars;
    } else if (step === 'again') {
      const one = draw(
        history.unpaid.filter(
          (o) =>
            o.isOpen &&
            history.leftOf(o, before) === o.dollars &&
            before.refunds.find((r) => r.id === o.id)?.outside === undefined,
        ),
      );
      if (one === undefined) continue;
      const isPaid = draw([true, false]) === true;
      events.push(`${one.key} sent again, ${isPaid ? 'paid' : 'declined'}`);
      history.sendAgain(one, isPaid);
      if (isPaid) receive(one.dollars, owedBefore);
    } else if (step === 'late') {
      const one = draw(history.unpaid);
      if (one === undefined) continue;
      events.push(`${one.key} paid after all`);
      const own = sumsOf(one);
      // whatever had been given back for it can be more than the others may be paid with: what was asked for only after
      // that money is not (RS-14), and what went out another way is for this one only
      const stands = own.placed
        .filter(({ by }) => !by.isPaid && by.isOpen)
        .reduce((all, { by, dollars }) => all + Math.min(dollars, history.leftOf(by, before)), 0);
      const left = one.isOpen ? history.leftOf(one, before) : 0;
      history.payAfterAll(one);
      if (own.isBeside) forEarlier += own.beyond;
      receive(one.dollars, owedBefore, Math.max(0, one.dollars - left - stands));
    } else if (step === 'outside') {
      const room = outsideRoom(before);
      const roomOf = (one: Asked): number => {
        const { owed, byHand } = room.get(one.id) ?? {};
        return inDollars(owed) + inDollars(byHand);
      };
      const one = draw(history.unpaid.filter((o) => room.has(o.id)));
      if (one === undefined) continue;
      const dollars = draw([10, 20, 30, 40, 50].filter((x) => x <= roomOf(one)));
      if (dollars === undefined) continue;
      events.push(`${String(dollars)} of ${one.key} another way`);
      history.giveAnotherWay(one, dollars);
      // one made by hand that had covered it is for the others that were asked for before it, and for no later one
      receive(dollars, owedBefore, Math.max(0, dollars - history.leftOf(one, before)));
    } else {
      const one = draw(history.unpaid.filter((o) => o.isOpen));
      if (one === undefined) continue;
      events.push(`${one.key} closed`);
      const left = history.leftOf(one, before);
      // what it stood for is owed again, so only what it was for beyond that is given up (RS-17)
      const gaveUp = Math.min(left, sumsOf(one).beyond);
      wanted -= gaveUp;
      givenUp += gaveUp;
      const returns = { owed: left - gaveUp, closed: gaveUp };
      sumsOf(one).instead = [...sums]
        .flatMap(([of, { placed }]) =>
          placed
            // one that is owed again meanwhile is not given up any more
            .filter(({ by, wasClosed }) => by === one && !(wasClosed && of.isOpen))
            .map(({ dollars, wasClosed }) => ({ of, dollars, wasClosed })),
        )
        .reverse()
        .map(({ of, dollars, wasClosed }) => {
          const part = wasClosed ? 'closed' : 'owed';
          const goes = Math.min(returns[part], dollars);
          returns[part] -= goes;
          return { of, dollars: goes };
        });
      history.close(one);
    }
    history.settle(before, step === 'hand' || step === 'outside');
    for (const one of history.unpaid) if (one.isOpen) sumsOf(one).instead = [];

    const lineOf = (records: RefundsNow): string =>
      history.unpaid
        .map((o) => `${o.key} ${o.isOpen ? String(history.leftOf(o, records)) : 'closed'}`)
        .join(', ');
    const line = lineOf(history.read());
    const renewed = history.unpaid.filter((o) => o.isOpen).at(index % 2 === 0 ? -1 : 0);
    if (renewed !== undefined) history.renew(renewed);
    const now = history.read();
    shown.push(line);
    observe?.(now, events.at(-1) ?? '');
    const owed = history.total(now);
    const least = wanted - forEarlier - got;
    // money still goes against what a person gave up, the oldest first
    const most = Math.max(0, wanted - got) + Math.min(givenUp, got) + spare;
    // what is told as too much is in no way taken off what is owed, and only these can make it
    const overpaid = history.overpaid(now);
    const canBeTooMuch = steps.includes('late') || steps.includes('hand') ? owed - least : 0;
    const problem =
      line !== lineOf(now)
        ? `other than before ${String(renewed?.key)} got a new item, ${lineOf(now)}`
        : owedWithoutItem(now).size > 0
          ? 'owed without an item'
          : owed < least
            ? `less than ${String(least)}`
            : owed > most
              ? `more than ${String(most)}`
              : owed > owedBefore + mayRise
                ? `rises from ${String(owedBefore)}`
                : overpaid > canBeTooMuch
                  ? `too much told: ${String(overpaid)}, at most ${String(canBeTooMuch)}`
                  : null;
    if (problem !== null) {
      const start = `${String(seed)} [${amounts.join(' ')}] ${events.join('; ')}`;
      return { events, shown, wrong: `${problem}: ${start} => ${line}` };
    }
  }
  return { events, shown, wrong: null };
}

/** One mark for all that is owed at every step of these histories. */
export function markOf(
  steps: readonly Step[],
  owedNow: (now: RefundsNow) => ReadonlyMap<string, Money>,
): string {
  const hash = createHash('sha256');
  for (let seed = 0; seed < 15; seed += 1) {
    runMix(seed, steps, {
      observe: (now) => {
        const owed = [...owedNow(now)].map(([id, { amountMinor }]) => ({ id, amountMinor }));
        const all = owed.reduce((sum, one) => sum + one.amountMinor, 0n);
        const each = owed.map(({ id, amountMinor }) => `${id} ${String(amountMinor)}`).sort();
        hash.update(steps.includes('hand') ? `${String(all)};` : `${each.join(',')};`);
      },
    });
  }
  return hash.digest('hex').slice(0, 12);
}

export const mixes = [['close'] as const, BY_HAND].flatMap((base) =>
  Array.from({ length: 2 ** EXTRAS.length }, (_, bits) => {
    const extras = EXTRAS.filter((_one, index) => (bits & (2 ** index)) !== 0);
    return {
      name: `${base === BY_HAND ? 'with' : 'without'} refunds by hand, ${extras.join(', ') || 'nothing else'}`,
      steps: [...base, ...extras, ...extras] as readonly Step[],
    };
  }),
);
const HISTORIES = Number(env.MIX_HISTORIES ?? 15);
const LONG = { timeout: Math.max(5_000, HISTORIES * 60) };

describe('what is owed after any mix of events', () => {
  test.each(mixes)('$name', LONG, ({ name, steps }) => {
    const results = Array.from({ length: HISTORIES }, (_, seed) => runMix(seed, steps));
    const wrong = results
      .filter((r) => r.wrong !== null)
      .sort((a, b) => a.events.length - b.events.length)
      .map((r) => r.wrong);
    if (env.MIX_SHOW !== undefined) {
      const count = (what: string) => wrong.filter((w) => w?.startsWith(what)).length;
      // eslint-disable-next-line no-console -- only in a long run by hand
      console.log(
        `${name}: ${String(HISTORIES)} histories, without item ${String(count('owed'))}, less ${String(count('less'))}, more ${String(count('more'))}, rises ${String(count('rises'))}, too much told ${String(count('too much'))}, other ${String(count('other'))}`,
      );
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  test.each(
    mixes
      .filter((_mix, index) => env.MIX_CLOCKS !== undefined || index % 8 === 7)
      .flatMap(({ name, steps }) =>
        (['set back', 'only times', 'numbered later'] as const).map((clock) => ({
          name,
          steps,
          clock,
        })),
      ),
  )('the same whatever the clock says, $clock: $name', LONG, ({ steps, clock }) => {
    for (let seed = 0; seed < HISTORIES; seed += 1) {
      const { events, shown } = runMix(seed, steps);
      expect({ seed, ...runMix(seed, steps, { clock }) }).toMatchObject({ seed, events, shown });
    }
  });
});

/** One event: `a` and `b` are asked for by Fixora and declined, `h` is made by hand, and `d` is asked for and paid. */
type Event =
  | readonly ['asked' | 'by hand' | 'paid' | 'another way', key: string, dollars: number]
  | readonly [
      'closed' | 'gets another item' | 'taken back' | 'paid after all' | 'sent again, paid',
      key: string,
    ];

const play = (events: readonly Event[]): RefundHistory => {
  const history = new RefundHistory();
  for (const [what, key, dollars = 0] of events) {
    const before = history.read();
    if (what === 'asked') history.ask(key, dollars);
    else if (what === 'by hand') history.hand(key, dollars);
    else if (what === 'paid') history.pay(key, dollars);
    else if (what === 'taken back') history.takeBack(key);
    else if (what === 'closed') history.close(history.named(key));
    else if (what === 'gets another item') history.renew(history.named(key));
    else if (what === 'paid after all') history.payAfterAll(history.named(key));
    else if (what === 'sent again, paid') history.sendAgain(history.named(key), true);
    else history.giveAnotherWay(history.named(key), dollars);
    history.settle(before, what === 'by hand' || what === 'another way');
  }
  return history;
};
/** What has an open item, and so what staff see. */
const owedAfter = (events: readonly Event[]): Readonly<Record<string, number>> =>
  Object.fromEntries(Object.entries(play(events).owed()).filter(([, dollars]) => dollars > 0));

describe('what is owed after these events, and has an item', () => {
  test.each<
    readonly [name: string, events: readonly Event[], owed: Readonly<Record<string, number>>]
  >([
    [
      'closed: what was given back for it another way is for the one whose place it had',
      [
        ['asked', 'a', 50],
        ['another way', 'a', 20],
        ['asked', 'c', 30],
        ['another way', 'c', 10],
        ['closed', 'c'],
      ],
      { a: 20 },
    ],
    [
      'the same beside another one',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 30],
        ['asked', 'c', 30],
        ['another way', 'c', 20],
        ['closed', 'c'],
      ],
      { a: 50, b: 10 },
    ],
    [
      'two were asked for in the place of two: closing one gives back its own place only',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['another way', 'a', 20],
        ['asked', 'c', 20],
        ['asked', 'd', 30],
        ['closed', 'c'],
      ],
      { a: 20, d: 30 },
    ],
    [
      'closed, and paid after all: what a person gave up beside it stays given up',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 30],
        ['by hand', 'h', 20],
        ['closed', 'b'],
        ['taken back', 'h'],
        ['closed', 'a'],
        ['paid after all', 'a'],
      ],
      {},
    ],
    [
      'what was paid stays where it went, and is not lost when others fail',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 30],
        ['closed', 'a'],
        ['by hand', 'h', 50],
        ['paid', 'd', 10],
        ['taken back', 'h'],
        ['by hand', 'i', 20],
        ['paid', 'e', 20],
        ['paid', 'f', 30],
        ['taken back', 'i'],
        ['paid after all', 'a'],
      ],
      {},
    ],
    [
      'given back another way, and paid after all: that is for no other refund',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['another way', 'a', 40],
        ['paid after all', 'a'],
      ],
      { b: 30 },
    ],
    [
      'the smaller one is paid after all: as if it had been paid at once, for the oldest first',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 30],
        ['paid after all', 'b'],
      ],
      { a: 20 },
    ],
    [
      'paid meanwhile, and paid after all: what was paid is free for the other one, which was asked for before it',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 30],
        ['paid', 'd', 30],
        ['paid after all', 'a'],
      ],
      {},
    ],
    [
      'made by hand for two, one of them and then the other one paid after all',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 40],
        ['asked', 'c', 20],
        ['by hand', 'h', 60],
        ['paid after all', 'b'],
        ['taken back', 'h'],
        ['paid after all', 'a'],
      ],
      { c: 20 },
    ],
    [
      'one asked for the rest of another one stays owed when a third one is paid after all',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['by hand', 'h', 30],
        ['asked', 'c', 10],
        ['paid after all', 'b'],
      ],
      { c: 10 },
    ],
    [
      'given back another way, by hand and by the provider',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['another way', 'a', 30],
        ['by hand', 'h', 60],
        ['paid after all', 'a'],
        ['taken back', 'h'],
      ],
      { b: 30 },
    ],
    [
      'RS-17: closed with a part covered, and that fails: both earlier ones are owed',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['asked', 'c', 40],
        ['by hand', 'h', 60],
        ['closed', 'c'],
        ['taken back', 'h'],
      ],
      { a: 40, b: 30 },
    ],
    [
      'covered and closed, and the one in its place is paid after all for the older one: owed, with an item',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['asked', 'c', 30],
        ['closed', 'b'],
        ['paid after all', 'c'],
      ],
      { a: 10, b: 30 },
    ],
    [
      'three times asked for, and the second one closed: the first one is owed, and the third one',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['asked', 'c', 40],
        ['asked', 'd', 40],
        ['closed', 'c'],
      ],
      { a: 40, d: 40 },
    ],
    [
      'its item is closed and another one opened in one step: it still has the place of the first one',
      [
        ['asked', 'a', 50],
        ['asked', 'c', 50],
        ['gets another item', 'c'],
      ],
      { c: 50 },
    ],
    [
      'the same, when a person had closed the first one before',
      [
        ['asked', 'a', 50],
        ['closed', 'a'],
        ['asked', 'c', 50],
        ['gets another item', 'c'],
      ],
      { c: 50 },
    ],
    [
      'closed, so the first one is owed again, and then said to be owed all the same: in the place of the first one',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 20],
        ['asked', 'c', 60],
        ['closed', 'c'],
        ['closed', 'b'],
        ['gets another item', 'c'],
      ],
      { c: 60 },
    ],
    [
      'one asked for while only a hand refund covered the first one stays owed beside what fails',
      [
        ['asked', 'a', 40],
        ['by hand', 'h', 10],
        ['asked', 'c', 40],
        ['taken back', 'h'],
        ['sent again, paid', 'c'],
      ],
      { a: 10 },
    ],
  ])('%s', (_name, events, owed) => {
    expect(owedAfter(events)).toEqual(owed);
  });
});

describe('what the customer has beyond all that was owed is told', () => {
  test.each<
    readonly [
      name: string,
      events: readonly Event[],
      owed: Readonly<Record<string, number>>,
      overpaid: number,
    ]
  >([
    [
      'given back another way, then paid after all',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['another way', 'a', 40],
        ['paid after all', 'a'],
      ],
      { b: 30 },
      40,
    ],
    [
      'only a part of it was given back another way',
      [
        ['asked', 'a', 40],
        ['asked', 'b', 30],
        ['another way', 'a', 10],
        ['paid after all', 'a'],
      ],
      { b: 30 },
      10,
    ],
    [
      'paid with another refund, a later one is declined, then paid after all',
      [
        ['asked', 'a', 20],
        ['paid', 'd', 20],
        ['asked', 'c', 20],
        ['paid after all', 'a'],
      ],
      { c: 20 },
      20,
    ],
    [
      'what is free is told only as far as it covered nothing older',
      [
        ['asked', 'a', 50],
        ['asked', 'b', 30],
        ['paid', 'd', 50],
        ['asked', 'c', 10],
        ['paid after all', 'a'],
      ],
      { c: 10 },
      20,
    ],
    [
      'more was made by hand than was owed',
      [
        ['asked', 'a', 20],
        ['by hand', 'h', 50],
        ['asked', 'c', 10],
      ],
      { c: 10 },
      30,
    ],
    [
      'made by hand, and that failed',
      [
        ['asked', 'a', 20],
        ['by hand', 'h', 50],
        ['asked', 'c', 10],
        ['taken back', 'h'],
      ],
      { a: 20, c: 10 },
      0,
    ],
    [
      'asked for in the place of the first one, which was paid after all: nothing is too much',
      [
        ['asked', 'a', 40],
        ['asked', 'c', 40],
        ['paid after all', 'a'],
      ],
      {},
      0,
    ],
  ])('%s', (_name, events, owed, overpaid) => {
    expect(owedAfter(events)).toEqual(owed);
    expect(play(events).overpaid()).toBe(overpaid);
  });
});

/**
 * Where nobody closes an item as not owed and nothing is paid after all, what is owed is what it was before the replay:
 * for each refund, and in all when some were made by hand (then it can be left on another one of them). The marks were
 * made with the rules as they were before (G-COM-005-49).
 */
describe('what is owed stays what it was', () => {
  const MARKS: Readonly<Record<string, string>> = {
    'without refunds by hand, outside': '8487a2628eab',
    'without refunds by hand, paid': 'eae0a3c8f683',
    'without refunds by hand, outside, paid': 'd754e917b051',
    'without refunds by hand, anew': '3536a85b8078',
    'without refunds by hand, outside, anew': '594899be1e0f',
    'without refunds by hand, paid, anew': '172e0918b71c',
    'without refunds by hand, outside, paid, anew': '9cc2d85248ea',
    'without refunds by hand, again': '67af2935971e',
    'without refunds by hand, outside, again': 'f0b2c24d8e2e',
    'without refunds by hand, paid, again': '87cd18d74352',
    'without refunds by hand, outside, paid, again': '248859d82ce2',
    'without refunds by hand, anew, again': 'f2894617c416',
    'without refunds by hand, outside, anew, again': '7b68d1690f98',
    'without refunds by hand, paid, anew, again': 'a8d3f584c1e0',
    'without refunds by hand, outside, paid, anew, again': '1ff5e4765b4a',
    'with refunds by hand, nothing else': 'a17b64029e43',
    'with refunds by hand, outside': 'c66d00748187',
    'with refunds by hand, paid': 'ff042b32ba0d',
    'with refunds by hand, outside, paid': 'b0e42854f674',
    'with refunds by hand, anew': '3bfcf50634b5',
    'with refunds by hand, outside, anew': 'd98b39fe0a4a',
    'with refunds by hand, paid, anew': '9d42992103f6',
    'with refunds by hand, outside, paid, anew': 'a47de3dedcd9',
    'with refunds by hand, again': '9fa55f249f86',
    'with refunds by hand, outside, again': '235a5f97a148',
    'with refunds by hand, paid, again': '5ebc2f4d65be',
    'with refunds by hand, outside, paid, again': '788017aabf0a',
    'with refunds by hand, anew, again': '4839625a52fc',
    'with refunds by hand, outside, anew, again': '5199e165ba82',
    'with refunds by hand, paid, anew, again': 'e8a093bb321c',
    'with refunds by hand, outside, paid, anew, again': 'ba6d511afae7',
  };
  const kinds = mixes
    .map(({ name, steps }) => ({ name, steps: steps.filter((s) => s !== 'close') }))
    .filter(({ steps }) => steps.length > 0 && !steps.includes('late'));

  test.each(kinds)('$name', ({ name, steps }) => {
    expect(markOf(steps, amountsStillOwed)).toBe(MARKS[name]);
  });
});
