import type { Transaction } from '@fixora/platform-database';

import type { ReconciliationItem } from '../../domain/aggregates/model.js';
import type { ReconciliationKind } from './advance.js';
import type { CommerceRuntime } from './runtime.js';

/** An item about a customer record of any of these kinds only says that a second one may exist, or which is right. */
const RECORD_KINDS: ReadonlySet<string> = new Set([
  'CONFIRMATION_REQUIRED',
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_ANSWER_CONFLICT',
]);

/**
 * They say that a card hold ends or ended (G-COM-006-1), and nothing about a request, a charge or a refund. The hold
 * itself is asked about where it matters (`isHoldLapsed`), so an open one is in the way of nothing.
 */
const HOLD_END_KINDS: ReadonlySet<string> = new Set([
  'HOLD_ENDS_SOON',
  'HOLD_LAPSED',
] as const satisfies readonly ReconciliationKind[]);
export const isHoldEndItem = (item: { readonly kind: string }): boolean =>
  HOLD_END_KINDS.has(item.kind);

/**
 * The items of a payment that say something about its money, open and closed. Two sorts do not. One tells that a card
 * hold ends: it holds back nothing (G-COM-006-1). The other is about the homeowner's customer record at the provider
 * and names the payment it was first asked for, and nothing more: it holds back no charge, refund
 * or card, no confirmation about money closes it, and it does not stand in for an item that tells of money. One whose
 * request number had carried another request is kept: that request may have been about money.
 */
export async function listMoneyItems(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  paymentId: string,
): Promise<readonly ReconciliationItem[]> {
  const items = (
    await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId)
  ).filter((item) => !isHoldEndItem(item));
  if (!items.some((item) => RECORD_KINDS.has(item.kind))) return items;
  const subjects = await runtime.reconciliation.listItemSubjectsForPayment(tx, paymentId);
  return items.filter(
    (item) => !RECORD_KINDS.has(item.kind) || subjects.get(item.id)?.about !== 'CUSTOMER_RECORD',
  );
}
