import { type Money, compare, sum } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { Payment } from '../../domain/aggregates/model.js';
import { returnedByDisputes } from '../../domain/state-machines/dispute-result.js';
import { capturedAmount } from '../../domain/state-machines/payment-operations.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What the homeowner has back of a charge that two people took into the record (G-COM-005-16): the refunds
 * that the provider confirmed, and the amount of every dispute that Fixora lost, because the bank gave that
 * money back itself. A dispute that Fixora won gave nothing back, so what was owed is still owed.
 */
type Records = Pick<CommerceRuntime, 'payments' | 'providerEvents'>;

/**
 * What the disputes of the payment gave back. `null`: one is open or only reported, a person still has it, or
 * the reports do not agree. Then nobody knows, so nothing is charged and nothing leaves.
 */
export async function disputeReturnOf(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<Money | null> {
  if (
    payment.state !== 'DISPUTED' &&
    (await runtime.providerEvents.hasReportedDispute(tx, payment.id))
  ) {
    return null;
  }
  return returnedByDisputes(
    payment,
    await runtime.payments.listDisputes(tx, payment.id),
    await runtime.providerEvents.listDisputeReports(tx, payment.id),
    await runtime.providerEvents.latestDisputeCheck(tx, payment.id),
  );
}

/** Whether the homeowner certainly has the whole charge back. The caller holds the payment's lock to act on it. */
export async function isGivenBack(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  // only a refund that the provider confirmed makes it `REFUNDED`: one that is unclear still counts as owed
  if (payment.state === 'REFUNDED') return true;
  if (payment.state !== 'DISPUTED') return false;
  const returned = await disputeReturnOf(runtime, tx, payment);
  if (returned === null) return false;
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const back = sum(payment.currency, [
    returned,
    ...refunds.filter((r) => r.status === 'COMPLETED').map((r) => r.amount),
  ]);
  const captured = capturedAmount(payment, await runtime.payments.listCaptures(tx, payment.id));
  return compare(back, captured) >= 0;
}

/**
 * For a refund of a `DISPUTED` payment: `returned`, what its ended disputes gave back, or nothing when no refund
 * may leave it. Every other rule of a refund holds as it does for any payment.
 */
export async function returnedOf(
  runtime: Records & Pick<CommerceRuntime, 'keptHolds'>,
  tx: Transaction,
  payment: Payment,
): Promise<{ readonly returned?: Money }> {
  if (payment.state !== 'DISPUTED') return {};
  if ((await runtime.keptHolds.recordedChargeJob(tx, payment.id)) === null) return {};
  const returned = await disputeReturnOf(runtime, tx, payment);
  return returned === null ? {} : { returned };
}
