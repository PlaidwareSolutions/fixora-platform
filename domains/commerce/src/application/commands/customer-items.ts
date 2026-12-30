import type { Transaction } from '@fixora/platform-database';

import type { ReconciliationItem } from '../../domain/aggregates/model.js';
import type { CommerceRuntime } from './runtime.js';

/** An item about a customer record of any of these kinds only says that a second one may exist, or which is right. */
const RECORD_KINDS: ReadonlySet<string> = new Set([
  'CONFIRMATION_REQUIRED',
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_ANSWER_CONFLICT',
]);

/**
 * The items of a payment that say something about its money, open and closed. An item about the homeowner's customer
 * record at the provider names the payment it was first asked for, and nothing more: it holds back no charge, refund
 * or card, no confirmation about money closes it, and it does not stand in for an item that tells of money. One whose
 * request number had carried another request is kept: that request may have been about money.
 */
export async function listMoneyItems(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  paymentId: string,
): Promise<readonly ReconciliationItem[]> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  if (!items.some((item) => RECORD_KINDS.has(item.kind))) return items;
  const subjects = await runtime.reconciliation.listItemSubjectsForPayment(tx, paymentId);
  return items.filter(
    (item) => !RECORD_KINDS.has(item.kind) || subjects.get(item.id)?.about !== 'CUSTOMER_RECORD',
  );
}
