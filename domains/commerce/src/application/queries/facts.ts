import type { Transaction } from '@fixora/platform-database';

import type { CommerceRuntime } from '../commands/runtime.js';
import { notParticipant } from '../commands/runtime.js';
import type { PaymentFacts, StaffPaymentFacts } from './dto.js';

/**
 * The root, then its children, in one transaction (the FIX-COM-003 D-22 read order), one statement
 * at a time on the caller's transaction. An unknown payment is the non-participant answer.
 */
export async function readPaymentFacts(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<PaymentFacts> {
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  if (payment === undefined) throw notParticipant();
  const authorizations = await runtime.payments.listAuthorizations(tx, paymentId);
  const captures = await runtime.payments.listCaptures(tx, paymentId);
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  return Object.freeze({ payment, authorizations, captures, refunds, intents });
}

export async function readStaffPaymentFacts(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<StaffPaymentFacts> {
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  const splits = await runtime.payments.listFeeSplits(tx, paymentId);
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  const disputes = await runtime.payments.listDisputes(tx, paymentId);
  return Object.freeze({ ...facts, splits, items, disputes });
}
