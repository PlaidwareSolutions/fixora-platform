import type { Transaction } from '@fixora/platform-database';
import {
  latestClosedCallRead,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import { tookNothing } from './capture-attempts.js';
import { paidOnceMore } from './refund-failed.js';
import { readRefundRecord, wasRefundSaidPaid } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * Whether this person closed an item that held the payout because of a dispute (G-COM-005-4) or of a
 * refund (G-COM-005-28) of the payment. Closing one can let the payout go, so another person sends it.
 * With `sinceRepeatId`, only since that repeat of the release was asked for (G-COM-005-23).
 */
export async function closedItemHoldingPayout(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  paymentId: string,
  userId: string,
  sinceRepeatId?: string,
): Promise<boolean> {
  return (
    (await runtime.reconciliation.closedDisputeItem(tx, paymentId, userId, sinceRepeatId)) ||
    (await runtime.reconciliation.closedRefundItem(tx, paymentId, userId, sinceRepeatId))
  );
}

type Records = Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents' | 'reconciliation'>;

/**
 * The refunds of a payment that took money, or may still take it (G-COM-005-28): only they change what
 * the contractor's share should be. A refund is left out when all of this holds; its record stays as it
 * is, and it is never withdrawn for this:
 *
 * - its request is closed, and no item about it is open: a person dealt with what it left behind;
 * - it was never sent, or its only try ended without paying (`endedUnpaid`);
 * - no report says anything but "declined" about it, and the provider's record did not last show it as
 *   paid, for whatever amount.
 *
 * One that Fixora never asked for and whose record was taken back (G-COM-005-42) took nothing either, unless the
 * provider calls it paid since.
 *
 * And, unless it was never sent, no report of a paid refund is waiting that Fixora cannot join to any
 * request: it may be this one. That report has an open item of its own, so with `butUnplaced` it does not count: the
 * question then is which refunds hold the payout for what became of themselves.
 */
export async function refundsThatMayTakeMoney(
  runtime: Records,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  { butUnplaced = false }: { readonly butUnplaced?: boolean } = {},
): Promise<readonly Refund[]> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const counted: Refund[] = [];
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const oncePaid = await paidOnceMore(runtime, tx, payment, refunds);
  for (const refund of refunds) {
    if (refund.isTakenOut) {
      if (oncePaid.has(refund.id)) counted.push(refund);
      continue;
    }
    const intent = intents.find((i) => i.refundId === refund.id);
    const unpaid =
      refund.status !== 'COMPLETED' &&
      // given back another way: it took money all the same (G-COM-005-40)
      !(refund.outside ?? []).some((o) => o.confirmedAt !== null) &&
      intent !== undefined &&
      (await provablyUnpaid(runtime, tx, payment.provider, intent, butUnplaced));
    if (!unpaid) counted.push(refund);
  }
  return Object.freeze(counted);
}

async function provablyUnpaid(
  runtime: Records,
  tx: Transaction,
  provider: string,
  intent: ProviderCallIntent,
  butUnplaced: boolean,
): Promise<boolean> {
  const { operationId } = intent;
  if (intent.resolution !== 'RECONCILIATION') return false;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  if (items.some((item) => item.status === 'OPEN')) return false;
  if (await wasRefundSaidPaid(runtime, tx, operationId)) return false;
  if ((await readPaymentCallStanding(tx, operationId)) === undefined) return true;
  if (!(await endedUnpaid(runtime, tx, intent))) return false;
  // a read that showed it as still pending, or in an answer nobody could read: an item told a person,
  // and only a newer read of the same refund says otherwise
  if ((await readRefundRecord(runtime, tx, operationId)).unclear) return false;
  return butUnplaced || !(await runtime.providerEvents.hasUnplacedRefundReport(tx, provider));
}

/**
 * Whether the only try of a refund ended without paying: the provider declined or refused it in its own
 * answer; or it accepted the refund, named it, and later said that this very refund had failed, in a
 * report or in its record when a person asked. A report about another refund, or one that names none,
 * is no proof; a person can then ask for the provider's record.
 */
async function endedUnpaid(
  runtime: Records,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  const { operationId } = intent;
  if ((await tookNothing(tx, intent)) !== null) return true;
  const standing = await readPaymentCallStanding(tx, operationId);
  if (standing?.attempts !== 1 || standing.ownAnswer !== 'PENDING') return false;
  const accepted = await readPaymentCall(tx, operationId);
  if (accepted?.status !== 'PENDING') return false;
  const declined = await runtime.providerEvents.reportedDeclineReferences(tx, operationId);
  if (declined.includes(accepted.providerReference)) return true;
  const read = await latestClosedCallRead(tx, operationId);
  return (
    read?.finding === 'DECLINED' && read.fact?.providerReference === accepted.providerReference
  );
}
