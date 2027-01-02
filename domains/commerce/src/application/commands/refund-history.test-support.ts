import { type Money, money, toDecimalString } from '@fixora/money';

import type { Refund, RefundOutsideRecord } from '../../domain/aggregates/model.js';
import {
  type RefundsNow,
  amountsStillOwed,
  isRefundCovered,
  owedItemsOf,
  overpaidOf,
  owedWithoutItem,
} from './refund-cover.js';

/** How the records are stamped. What is owed never depends on it. */
export type Clock = 'steady' | 'set back' | 'only times' | 'numbered later';

/** The same numbers for the same seed (mulberry32). */
export const drawFrom = (seed: number) => {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return <T>(from: readonly T[]): T | undefined => from[Math.floor(next() * from.length)];
};

/** A refund that Fixora asked for, with every try of it. */
export interface Asked {
  readonly key: string;
  id: string;
  readonly dollars: number;
  /** Whether an item says that it is owed. */
  isOpen: boolean;
  isPaid: boolean;
}

interface Item {
  readonly openedTick: number;
  closedTick: number | null;
}

export const inDollars = (one: Money | undefined): number =>
  one === undefined ? 0 : Number(toDecimalString(one));
const moneyOf = (dollars: number) => money(BigInt(dollars * 100), 'USD');

/**
 * Writes down what happens to the refunds of one payment as the records have it, and opens and closes the items as the
 * commands do: `settle` after each event. `clock`: how it is stamped; `seed`: for the clock only.
 */
export class RefundHistory {
  readonly asked: Asked[] = [];
  #tick = 0;
  #refunds: readonly Refund[] = [];
  readonly #items = new Map<string, Item[]>();
  readonly #times = new Map<number, Date>();
  readonly #drawTime;

  constructor(
    readonly clock: Clock = 'steady',
    seed = 0,
    /** Whether an item is closed once others cover its refund. */
    readonly isClosing = true,
  ) {
    this.#drawTime = drawFrom(seed);
  }

  get unpaid(): readonly Asked[] {
    return this.asked.filter((one) => !one.isPaid);
  }

  /** The records, as they are read. */
  read(): RefundsNow {
    return {
      refunds: this.#refunds,
      notPaid: new Map(this.unpaid.map((one) => [one.id, one.isOpen ? 'OWED' : 'CLOSED'])),
      items: new Map(
        [...this.#items].map(([id, own]) => [
          id,
          owedItemsOf(
            own.map(({ openedTick, closedTick }) => ({
              kind: 'PROVIDER_DECLINED',
              openedOrder: this.#itemOrder(openedTick),
              detectedAt: this.#timeOf(openedTick),
              closedOrder: closedTick === null ? null : this.#itemOrder(closedTick),
              resolvedAt: closedTick === null ? null : this.#timeOf(closedTick),
            })),
          ),
        ]),
      ),
    };
  }

  /** What is shown for one that is not paid, also when it is closed. */
  leftOf(one: Asked, now = this.read()): number {
    return one.isPaid ? 0 : inDollars(amountsStillOwed(now).get(one.id));
  }

  /** What is owed for each one that has an open item. */
  owed(now = this.read()): Readonly<Record<string, number>> {
    return Object.fromEntries(
      this.unpaid.filter((o) => o.isOpen).map((o) => [o.key, this.leftOf(o, now)]),
    );
  }

  /** What the customer has beyond all that was owed. */
  overpaid(now = this.read()): number {
    return inDollars(money(overpaidOf(now), 'USD'));
  }

  total(now = this.read()): number {
    return Object.values(this.owed(now)).reduce((all, one) => all + one, 0);
  }

  named(key: string): Asked {
    const one = this.asked.find((o) => o.key === key);
    if (one === undefined) throw new Error(`no refund ${key}`);
    return one;
  }

  /** Asked for by Fixora, and declined. */
  ask(key: string, dollars: number): Asked {
    this.#write(key, this.#next(), dollars);
    const one = { key, id: key, dollars, isOpen: true, isPaid: false };
    this.asked.push(one);
    this.#open(one);
    return one;
  }

  /** Asked for by Fixora, and paid at once. */
  pay(key: string, dollars: number): void {
    const at = this.#next();
    this.#write(key, at, dollars, this.#ended('COMPLETED', at));
  }

  /** Found at the provider, made by hand. */
  hand(key: string, dollars: number): void {
    const at = this.#next();
    this.#write(key, at, dollars, { isFound: true, ...this.#ended('COMPLETED', at) });
  }

  /** One that was made by hand failed later. */
  takeBack(key: string): void {
    this.#change(key, { ...this.#ended('FAILED', this.#next()), isTakenOut: true });
  }

  sendAgain(one: Asked, isPaid: boolean): void {
    this.#change(one.id, this.#ended('FAILED', this.#next()));
    const id = `${one.id}+`;
    const sent = this.#next();
    this.#write(id, sent, one.dollars, {
      replacesRefundId: one.id,
      ...(isPaid ? this.#ended('COMPLETED', sent) : {}),
    });
    one.id = id;
    one.isPaid = isPaid;
    if (!isPaid) this.#open(one);
  }

  /** The provider paid one after all that it had declined. */
  payAfterAll(one: Asked): void {
    this.#change(one.id, this.#ended('COMPLETED', this.#next()));
    one.isPaid = true;
    this.close(one);
  }

  /** Two people wrote down that so much of it was given back another way. */
  giveAnotherWay(one: Asked, dollars: number): void {
    const at = this.#next();
    const record = {
      amount: moneyOf(dollars),
      confirmedAt: this.#timeOf(at),
      ...(this.#isNumbered(at) ? { confirmedOrder: at } : {}),
    } as RefundOutsideRecord;
    const { outside = [] } = this.#refunds.find((r) => r.id === one.id) ?? {};
    this.#change(one.id, { outside: [...outside, record] });
  }

  /** Its item is closed: a person says that it is not owed, or others cover it. */
  close(one: Asked): void {
    one.isOpen = false;
    const at = this.#next();
    for (const item of this.#items.get(one.id) ?? []) item.closedTick ??= at;
  }

  /** Its item is closed, and another one says in the same step that it is owed: nothing changes by that. */
  renew(one: Asked): void {
    this.close(one);
    this.#open(one);
  }

  /** Items of refunds that are covered since `before` are closed, and what is owed without an item gets one. */
  settle(before: RefundsNow, isCovering: boolean): void {
    if (isCovering && this.isClosing) {
      const now = this.read();
      for (const one of this.unpaid) {
        if (one.isOpen && isRefundCovered(one, now) && !isRefundCovered(one, before)) {
          this.close(one);
        }
      }
    }
    for (;;) {
      // an item that is opened can say that another one is owed
      const missing = owedWithoutItem(this.read());
      const one = this.unpaid.find((o) => missing.has(o.id) && !o.isOpen);
      if (one === undefined) return;
      this.#open(one);
    }
  }

  #next(): number {
    this.#tick += 1;
    return this.#tick;
  }

  #open(one: Asked): void {
    one.isOpen = true;
    const items = this.#items.get(one.id) ?? [];
    this.#items.set(one.id, [...items, { openedTick: this.#next(), closedTick: null }]);
  }

  #timeOf(at: number): Date {
    // set back or forward between any two events
    const minutes =
      this.clock === 'set back'
        ? (this.#drawTime(Array.from({ length: 90 }, (_, i) => i)) ?? 0)
        : at;
    const known = this.#times.get(at) ?? new Date(Date.UTC(2026, 11, 1, 10, minutes));
    this.#times.set(at, known);
    return known;
  }

  #isNumbered(at: number): boolean {
    return this.clock === 'numbered later' ? at > 16 : this.clock !== 'only times';
  }

  /** An item is numbered since longer than a refund. Without a number its time makes a negative one. */
  #itemOrder(at: number): number {
    return this.clock === 'only times' ? this.#timeOf(at).getTime() - 4e15 : at;
  }

  #write(id: string, at: number, dollars: number, more: Partial<Refund> = {}): void {
    this.#refunds = [
      ...this.#refunds,
      {
        id,
        paymentId: 'p',
        amount: moneyOf(dollars),
        confirmedAmount: null,
        status: 'REQUESTED',
        providerReference: null,
        requestedAt: this.#timeOf(at),
        ...(this.#isNumbered(at) ? { requestedOrder: at } : {}),
        completedAt: null,
        failedAt: null,
        replacesRefundId: null,
        createdAt: this.#timeOf(at),
        updatedAt: this.#timeOf(at),
        ...more,
      },
    ];
  }

  #ended(status: 'COMPLETED' | 'FAILED', at: number): Partial<Refund> {
    return {
      status,
      completedAt: status === 'COMPLETED' ? this.#timeOf(at) : null,
      failedAt: status === 'FAILED' ? this.#timeOf(at) : null,
      ...(this.#isNumbered(at) ? { endedOrder: at } : {}),
    };
  }

  #change(id: string, more: Partial<Refund>): void {
    this.#refunds = this.#refunds.map((r) => (r.id === id ? { ...r, ...more } : r));
  }
}
