import type { Transaction } from '@fixora/platform-database';
import {
  closedCallLastShown,
  latestClosedCallRead,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import { tookNothing } from './capture-attempts.js';
import { wasRefundReported } from './refund-attempts.js';
import type { CommerceRuntime } from './runtime.js';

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
 * And, unless it was never sent, no report of a paid refund is waiting that Fixora cannot join to any
 * request: it may be this one.
 */
export async function refundsThatMayTakeMoney(
  runtime: Records,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<readonly Refund[]> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const counted: Refund[] = [];
  for (const refund of await runtime.payments.listRefunds(tx, payment.id)) {
    const intent = intents.find((i) => i.refundId === refund.id);
    const unpaid =
      refund.status !== 'COMPLETED' &&
      intent !== undefined &&
      (await provablyUnpaid(runtime, tx, payment.provider, intent));
    if (!unpaid) counted.push(refund);
  }
  return Object.freeze(counted);
}

async function provablyUnpaid(
  runtime: Records,
  tx: Transaction,
  provider: string,
  intent: ProviderCallIntent,
): Promise<boolean> {
  const { operationId } = intent;
  if (intent.resolution !== 'RECONCILIATION') return false;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  if (items.some((item) => item.status === 'OPEN')) return false;
  if (await wasRefundReported(runtime, tx, operationId)) return false;
  if ((await readPaymentCallStanding(tx, operationId)) === undefined) return true;
  if (!(await endedUnpaid(runtime, tx, intent))) return false;
  if ((await closedCallLastShown(tx, operationId)) === 'SUCCEEDED') return false;
  // a read that showed it as paid for another amount or as still pending is kept as "nothing", and an
  // item told a person; only a newer read that shows it as not paid says otherwise
  if (
    (await latestClosedCallRead(tx, operationId))?.finding === 'NOTHING' &&
    items.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')
  ) {
    return false;
  }
  return !(await runtime.providerEvents.hasUnplacedRefundReport(tx, provider));
}

/**
 * Whether the only try of a refund ended without paying: the provider declined or refused it in its own
 * answer, or it accepted the refund, named it, and later reported that very refund as failed. A report
 * about another refund, or one that names none, is no proof.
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
  return declined.includes(accepted.providerReference);
}
