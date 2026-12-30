import { type Money, compare, sum } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { DisputeReport, Payment } from '../../domain/aggregates/model.js';
import {
  isSaidTaken,
  mostReturned,
  returnedByDisputes,
} from '../../domain/state-machines/dispute-result.js';
import {
  capturedAmount,
  outsideTotal,
  refundedAmount,
} from '../../domain/state-machines/payment-operations.js';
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
 * since (G-COM-005-37) and what two people recorded as given back another way (G-COM-005-40), never a guess. At most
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
    outsideTotal(payment.currency, refunds),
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

/** The states of an ordinary charge whose disputes the payment itself cannot show. */
const CHARGED_NOT_DISPUTED: readonly Payment['state'][] = [
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

/**
 * The reports about the disputes of a charge that no longer show in the payment's state, or `null` when this
 * says nothing about the payment. Of a recorded charge (G-COM-005-16) that is every report. Of an ordinary one
 * (G-COM-005-34) it is every report while the payment does not read `DISPUTED`, as long as the provider
 * confirmed one: such a dispute was refused by the rules, always so after a part was refunded. An ordinary
 * payment that reads `DISPUTED` keeps its own rule: no refund of it is asked for or sent.
 */
async function countedReports(
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<readonly DisputeReport[] | null> {
  const recorded = await isRecordedCharge(runtime, tx, payment.id);
  if (!recorded && !CHARGED_NOT_DISPUTED.includes(payment.state)) return null;
  const reports = await runtime.providerEvents.listDisputeReports(tx, payment.id);
  return recorded || reports.some((report) => report.confirmed) ? reports : null;
}

/** Whether what the disputes of this payment gave back counts for a refund of it. */
export const areDisputesCounted = async (
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> => (await countedReports(runtime, tx, payment)) !== null;

/**
 * G-COM-005-34 (b): what a refund leaves aside while nobody can tell what the disputes of a charge gave back, because
 * the provider's list never shows one that Fixora knows: the most they can have given back (`mostReturned`). The
 * rest of the charge is in no dispute, so an ordinary refund of it can leave, asked for by another person than
 * the one who checked. `null` when that leaves nothing, or when any check ever showed more than the reports tell
 * of: a dispute nobody reported, a larger amount, or one of them open or ended. Never what the homeowner has back: no other payment is charged by it, no
 * payout goes, and nothing says who bears a lost dispute (G-COM-005-6).
 */
export async function leftAsideForDisputes(
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<Money | null> {
  const reports = await countedReports(runtime, tx, payment);
  if (reports === null || (await disputeReturnOf(runtime, tx, payment)) !== null) return null;
  const check = await runtime.providerEvents.latestDisputeCheck(tx, payment.id);
  const most = mostReturned(check, reports);
  if (most === null || (await runtime.providerEvents.hasCheckBeyondReports(tx, payment.id))) {
    return null;
  }
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const taken = sum(payment.currency, [
    most,
    ...refunds.filter((r) => r.status === 'COMPLETED').map(refundedAmount),
    outsideTotal(payment.currency, refunds),
  ]);
  const captured = capturedAmount(payment, await runtime.payments.listCaptures(tx, payment.id));
  return compare(captured, taken) > 0 ? most : null;
}

/**
 * Whether nobody can tell what the disputes of such a charge gave back, whatever the payment's state: also
 * after a report that the rules refused, when its item was closed. Then nothing is refunded, unless a part of
 * the charge is in no dispute (`leftAsideForDisputes`).
 */
export const isDisputeUndecided = async (
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> =>
  (await areDisputesCounted(runtime, tx, payment)) &&
  (await disputeReturnOf(runtime, tx, payment)) === null;

/**
 * Whether staff may ask the provider how the disputes of a payment that does not read `DISPUTED` ended: one was
 * reported.
 */
export const isRefusedDisputeToCheck = async (
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> => ((await countedReports(runtime, tx, payment)) ?? []).length > 0;

/**
 * Whether the provider's whole list without any dispute settles that the bank gave nothing back: only of an
 * ordinary charge, of which no dispute is recorded (G-COM-005-34), and only while nothing said otherwise: no
 * report that the bank took the money, and no earlier check whose list may have shown a loss. An empty list
 * cancels neither; then nobody can tell. A person closed the item of the report, and another one asks for the
 * refund.
 */
export const isNoDisputeAnAnswer = async (
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> =>
  CHARGED_NOT_DISPUTED.includes(payment.state) &&
  !(await isRecordedCharge(runtime, tx, payment.id)) &&
  (await runtime.payments.listDisputes(tx, payment.id)).length === 0 &&
  !isSaidTaken(await runtime.providerEvents.listDisputeReports(tx, payment.id)) &&
  !(await runtime.providerEvents.hasCheckOfPossibleLoss(tx, payment.id));

/**
 * Whether this person already dealt with a dispute of such a charge that its own reports did not settle:
 * closed its item, or asked the provider about it. That decides whether money leaves, so another asks for it.
 */
export async function dealtWithRefusedDispute(
  runtime: ChargeRecords & Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  payment: Payment,
  userId: string,
): Promise<boolean> {
  const reports = await countedReports(runtime, tx, payment);
  if (reports === null) return false;
  // while nobody can tell, nobody at all asks for it, and that refusal says so
  if (
    (await disputeReturnOf(runtime, tx, payment)) === null &&
    (await leftAsideForDisputes(runtime, tx, payment)) === null
  ) {
    return false;
  }
  return (
    (reports.some((report) => !report.recorded) ||
      (await runtime.providerEvents.latestDisputeCheck(tx, payment.id)) !== null) &&
    (await runtime.reconciliation.closedDisputeItem(tx, payment.id, userId))
  );
}

/**
 * For a refund: `returned`, what the ended disputes of the charge gave back, or the most they can have given back
 * (`leftAsideForDisputes`); nothing when nobody can tell either. A
 * `DISPUTED` payment is refunded only with it, so only a recorded charge is. Every other rule of a refund holds as for any payment.
 */
export async function returnedOf(
  runtime: ChargeRecords,
  tx: Transaction,
  payment: Payment,
): Promise<{ readonly returned?: Money }> {
  if (!(await areDisputesCounted(runtime, tx, payment))) return {};
  const returned =
    (await disputeReturnOf(runtime, tx, payment)) ??
    (await leftAsideForDisputes(runtime, tx, payment));
  return returned === null ? {} : { returned };
}
