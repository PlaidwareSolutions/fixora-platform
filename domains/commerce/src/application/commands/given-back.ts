import { type Money, compare, sum } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { Payment } from '../../domain/aggregates/model.js';
import { returnedByDisputes } from '../../domain/state-machines/dispute-result.js';
import { capturedAmount, refundedAmount } from '../../domain/state-machines/payment-operations.js';
import { refundsSaidFailed } from './refund-failed.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What the homeowner has back of a charge that two people took into the record (G-COM-005-16): the refunds
 * that the provider confirmed, and the amount of every dispute that Fixora lost, because the bank gave that
 * money back itself. A dispute that Fixora won gave nothing back, so what was owed is still owed.
 */
type Records = Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'intents'>;
type ChargeRecords = Records & Pick<CommerceRuntime, 'keptHolds'>;

/**
 * What the disputes of such a charge gave back. `null`: one is open or only reported, a person still has it, the
 * rules refused a report of it, or the reports do not agree. Then nobody knows, so nothing is charged and
 * nothing leaves until the dispute ends or a staff check at the provider says how it ended.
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

/**
 * What the homeowner has back for certain: only a refund that the provider confirmed and did not report as failed
 * since (G-COM-005-37), and never a guess. At most
 * what was charged, whatever the bank gave back.
 */
export async function certainlyBack(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<Money> {
  const returned = await disputeReturnOf(runtime, tx, payment);
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const failed = await refundsSaidFailed(runtime, tx, payment, refunds);
  const back = sum(payment.currency, [
    ...(returned === null ? [] : [returned]),
    ...refunds.filter((r) => r.status === 'COMPLETED' && !failed.has(r.id)).map(refundedAmount),
  ]);
  const captured = capturedAmount(payment, await runtime.payments.listCaptures(tx, payment.id));
  return compare(back, captured) > 0 ? captured : back;
}

/** Whether the homeowner certainly has the whole charge back. The caller holds the payment's lock to act on it. */
export async function isGivenBack(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  // only a refund that the provider confirmed makes it `REFUNDED`: one that is unclear still counts as owed
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  if ((await refundsSaidFailed(runtime, tx, payment, refunds)).size > 0) return false;
  if (payment.state === 'REFUNDED') return true;
  if ((await disputeReturnOf(runtime, tx, payment)) === null) return false;
  const back = await certainlyBack(runtime, tx, payment);
  const captured = capturedAmount(payment, await runtime.payments.listCaptures(tx, payment.id));
  return compare(back, captured) >= 0;
}

/** Whether two people took the charge of this payment into the record from the provider's. */
export const isRecordedCharge = async (
  runtime: ChargeRecords,
  tx: Transaction,
  paymentId: string,
): Promise<boolean> => (await runtime.keptHolds.recordedChargeJob(tx, paymentId)) !== null;

/**
 * Whether nobody can tell what the disputes of a recorded charge gave back, whatever the payment's state: also
 * after a report that the rules refused, when its item was closed.
 */
export const isDisputeUndecided = async (
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> =>
  (await isRecordedCharge(runtime, tx, payment.id)) &&
  (await disputeReturnOf(runtime, tx, payment)) === null;

/**
 * Whether staff may ask the provider how the disputes of a payment that does not read `DISPUTED` ended: a
 * dispute of a recorded charge was reported.
 */
export const isRefusedDisputeToCheck = async (
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> =>
  (await isRecordedCharge(runtime, tx, payment.id)) &&
  (await runtime.providerEvents.listDisputeReports(tx, payment.id)).length > 0;

/**
 * Whether this person already dealt with a dispute of a recorded charge that its own reports did not settle:
 * closed its item, or asked the provider about it. That decides whether money leaves, so another asks for it.
 */
export async function dealtWithRefusedDispute(
  runtime: ChargeRecords & Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  payment: Payment,
  userId: string,
): Promise<boolean> {
  if (!(await isRecordedCharge(runtime, tx, payment.id))) return false;
  // while nobody can tell, nobody at all asks for it, and that refusal says so
  if ((await disputeReturnOf(runtime, tx, payment)) === null) return false;
  const reports = await runtime.providerEvents.listDisputeReports(tx, payment.id);
  return (
    (reports.some((report) => !report.recorded) ||
      (await runtime.providerEvents.latestDisputeCheck(tx, payment.id)) !== null) &&
    (await runtime.reconciliation.closedDisputeItem(tx, payment.id, userId))
  );
}

/**
 * For a refund of a recorded charge: `returned`, what its ended disputes gave back, or nothing when nobody can
 * tell. A `DISPUTED` payment has a refund only with it. Every other rule of a refund holds as for any payment.
 */
export async function returnedOf(
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<{ readonly returned?: Money }> {
  if (!(await isRecordedCharge(runtime, tx, payment.id))) return {};
  const returned = await disputeReturnOf(runtime, tx, payment);
  return returned === null ? {} : { returned };
}
