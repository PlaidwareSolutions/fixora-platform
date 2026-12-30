import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { Payment, ReconciliationItem } from '../../domain/aggregates/model.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { isGivenBack, isRecordedCharge } from './given-back.js';
import type { PayoutRuntime } from './payout-commands.js';
import { handOver } from './runtime.js';

/** The item that says that the card was charged for a job that ended before its work was completed. */
export const CHARGED_JOB_ITEM = 'CHARGED_JOB_ENDED';

type Records = Pick<
  PayoutRuntime,
  'payments' | 'providerEvents' | 'intents' | 'keptHolds' | 'consumedFacts'
>;

/**
 * G-COM-002-27: whether nobody can say yet who gets the money of an ordinary charge if its job ended. The
 * company is paid only for completed work, so without a completion the money stays with Fixora until the
 * homeowner has all of it back. What the company is owed for work that was started is an owner's rule that
 * nobody has made, so nothing here decides it.
 *
 * Decided: the completion is on record, also one that came late (the company did the work, and its payout goes
 * the ordinary way); or the homeowner certainly has the whole charge back, by refunds or from the bank.
 * Decided by two people already, so not this case: a charge for the work of an unfinished job, and a charge
 * they took into the record. The caller holds the payment's lock to act on it.
 */
export async function isChargeWithoutWork(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  if (!PAYMENT_STATES_CHARGED.includes(payment.state)) return false;
  const facts = await runtime.consumedFacts.serviceFactsOf(tx, payment.workOrderId);
  if (facts.some((fact) => fact.kind === 'WORK_COMPLETED')) return false;
  if (await isRecordedCharge(runtime, tx, payment.id)) return false;
  const decisions = await runtime.keptHolds.listDecisions(tx, payment.id);
  if (decisions.some((d) => d.outcome === 'CHARGE' && d.status === 'DECIDED')) return false;
  return !(await isGivenBack(runtime, tx, payment));
}

/**
 * Tells a person, under the payment's lock; false when nothing was written. The caller found out just before,
 * outside this transaction, that the job ended. One open item for each payment, beside any other: another one
 * says nothing about the job. It opens again when a refund that had closed the case turns out not to be paid.
 */
export async function tellOfChargedJob(
  runtime: PayoutRuntime,
  tx: Transaction,
  paymentId: string,
  operation: string,
  actor: CommerceEventActor,
): Promise<boolean> {
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined || !(await isChargeWithoutWork(runtime, tx, payment))) return false;
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  if (items.some((item) => item.kind === CHARGED_JOB_ITEM && item.status === 'OPEN')) return false;
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: CHARGED_JOB_ITEM,
    paymentId,
    // nothing is compared
    difference: money(0n, payment.currency),
    detectedAt: runtime.clock(),
  });
  await handOver(runtime, tx, operation, [], actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return true;
}

/** Whether this item tells of such a charge while the money is undecided: it is all that shows the case. */
export async function isUndecidedCharge(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
  item: Pick<ReconciliationItem, 'kind'>,
): Promise<boolean> {
  if (item.kind !== CHARGED_JOB_ITEM) return false;
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  return locked !== undefined && isChargeWithoutWork(runtime, tx, locked);
}
