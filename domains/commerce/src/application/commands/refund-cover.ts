import { type Money, isZero, money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type {
  ProviderCallIntent,
  ReconciliationItem,
  Refund,
} from '../../domain/aggregates/model.js';
import type { NotPaid } from '../queries/dto.js';
import { refundsThatTookNothing } from './earlier-requests.js';
import { readRefundRecord } from './refund-record.js';
import {
  type ItemEvent,
  type RefundItems,
  type Replayed,
  leftOf,
  replayRefunds,
} from './refund-replay.js';
import type { CommerceRuntime } from './runtime.js';

/** The items that say that one refund is owed. */
export interface OwedItems extends RefundItems {
  readonly isOpen: boolean;
}

/** The refunds that were not paid, and what their items said, and when. */
export interface NotPaidNow {
  readonly notPaid: ReadonlyMap<string, NotPaid>;
  readonly items: ReadonlyMap<string, OwedItems>;
}

/** An alert that two answers disagree tells of something else: it often stands under the same request. */
export const saysOwed = ({ kind }: Pick<ReconciliationItem, 'kind'>): boolean =>
  kind !== 'PROVIDER_ANSWER_CONFLICT';

/** The items that say only that a refund was not paid. */
export const SAYS_ONLY_OWED: ReadonlySet<ReconciliationItem['kind']> = new Set([
  'PROVIDER_DECLINED',
  'PROVIDER_NOT_APPLIED',
]);

type ItemTimes = Pick<
  ReconciliationItem,
  'kind' | 'openedOrder' | 'closedOrder' | 'detectedAt' | 'resolvedAt'
>;

/** From when on no item said any more that a refund is owed, and from when on one did again. */
export function owedItemsOf(all: readonly ItemTimes[]): OwedItems {
  const items = all.filter(saysOwed);
  const openings = items
    .map(({ openedOrder: order, detectedAt: at }) => ({ order, at }))
    .sort((a, b) => a.order - b.order);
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
  const events = closings.flatMap((closing): ItemEvent[] => {
    const next = openings.find(({ order }) => order > closing.order);
    return [
      { kind: 'CLOSED', ...closing },
      ...(next === undefined ? [] : [{ kind: 'OPENED' as const, ...next }]),
    ];
  });
  const [first] = items
    .filter(({ kind }) => SAYS_ONLY_OWED.has(kind))
    .sort((a, b) => a.openedOrder - b.openedOrder);
  return {
    events,
    isOpen: items.some((item) => item.closedOrder === null),
    ...(first === undefined
      ? {}
      : { unpaidSince: { order: first.openedOrder, at: first.detectedAt } }),
  };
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
  const owedItems = new Map<string, OwedItems>();
  if (paymentId === undefined) return { notPaid, items: owedItems };
  const tookNothing = await refundsThatTookNothing(runtime, tx, paymentId, { andDeclined: true });
  for (const { refundId, operationId } of intents) {
    if (refundId === null) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    // also of one that was paid after all: what was decided before that is judged as it was known then
    owedItems.set(refundId, owedItemsOf(items));
    if (!tookNothing.has(refundId)) continue;
    if ((await readRefundRecord(runtime, tx, operationId)).mayStillBePaid) continue;
    const open = items.filter((item) => item.status === 'OPEN');
    if (!despiteConflict && open.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')) continue;
    notPaid.set(refundId, open.length > 0 ? 'OWED' : 'CLOSED');
  }
  return { notPaid, items: owedItems };
}

/** The refunds of one payment, and those of them that were not paid. */
export interface RefundsNow extends NotPaidNow {
  readonly refunds: readonly Refund[];
}

const smaller = (a: bigint, b: bigint): bigint => (a < b ? a : b);

function replayNow({ refunds, notPaid, items }: RefundsNow, paidOnly = false): Replayed {
  return replayRefunds({
    refunds,
    paidOnly,
    isUnpaid: (id) => notPaid.has(id),
    itemsOf: (id) => items.get(id),
    isClosedNow: (id) =>
      paidOnly || (notPaid.get(id) === 'CLOSED' && items.get(id)?.events.at(-1)?.kind !== 'CLOSED'),
  });
}

/** What is owed now for each refund that was not paid, without what a person gave up. */
const unpaidDebts = ({ debts }: Replayed) => debts.filter(({ line }) => line.standing === 'UNPAID');

/**
 * The one rule for money that is still owed for refunds that were not paid (RS-14): the payer's page, the staff
 * page, the items and the commands all ask it. The answer is what is left to give back for each of them, worked out
 * from everything that happened, in the counted order (`replayRefunds`, OE-1 to OE-9). So one is owed no more when
 *
 * - refunds that were asked for since, and are paid or on their way, give back all of it, together with `asking`,
 *   the one that is asked for now. Money goes against the oldest first, and counts once;
 * - or at least as much was asked for again and that one was not paid either: then that one is owed, until a
 *   person closes it as not owed (RS-17);
 * - or it was asked for in place of an earlier one that turned out to be paid after all;
 * - or two people recorded that it was given back another way (G-COM-005-40), or a refund made by hand covers it.
 *
 * A refund that failed after it was recorded as paid (G-COM-005-37) is owed since two people took the record back, and
 * so is exactly what one made by hand had covered (G-COM-005-42). What a person closed beside that stays given up
 * (RO-21).
 *
 * For one that a person closed, the answer is what was given up. With `paidOnly`, only what was paid counts: not one
 * that is still on its way, nor one that is owed instead.
 */
export function amountsStillOwed(
  now: RefundsNow,
  { asking = 0n, paidOnly = false }: { readonly asking?: bigint; readonly paidOnly?: boolean } = {},
): ReadonlyMap<string, Money> {
  let rest = asking;
  return new Map(
    unpaidDebts(replayNow(now, paidOnly)).map((debt) => {
      const { last } = debt.line;
      const left = leftOf(debt);
      const goes = smaller(rest, left);
      rest -= goes;
      return [last.id, money(left - goes, last.amount.currency)];
    }),
  );
}

/**
 * The refunds of which something is owed while no item says so (G-COM-005-50): a refund that had covered them does
 * not any more, or it came out later what another one was for. What a person closed as not owed is not among them.
 */
export const owedWithoutItem = (now: RefundsNow): ReadonlySet<string> =>
  new Set(
    unpaidDebts(replayNow(now)).flatMap(({ line: { last }, owed }) =>
      owed > 0n && now.items.get(last.id)?.isOpen !== true ? [last.id] : [],
    ),
  );

/**
 * What the customer got on this payment beyond all that was owed, in minor units (G-COM-005-49): one that had been given
 * back was paid after all, or somebody made a refund by hand for nothing that is known. Staff
 * read it beside every refund that is still owed.
 */
export const overpaidOf = (now: RefundsNow): bigint => replayNow(now).overpaid;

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
  const replayed = replayNow(now);
  return new Map(
    unpaidDebts(replayed).flatMap((debt): [string, OutsideRoom][] => {
      const byHand = replayed.covers.reduce(
        (all, c) =>
          c.of === debt && c.closing === null && c.by.standing === 'BY_HAND' ? all + c.amount : all,
        0n,
      );
      if (debt.isGivenUp || debt.owed + byHand === 0n) return [];
      const { id, amount } = debt.line.last;
      return [
        [id, { owed: money(debt.owed, amount.currency), byHand: money(byHand, amount.currency) }],
      ];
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
