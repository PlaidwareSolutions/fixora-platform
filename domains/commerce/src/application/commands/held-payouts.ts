import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { Payment, Payout } from '../../domain/aggregates/model.js';
import { isHeldByCheck } from '../../domain/state-machines/dispute-result.js';
import type { CommerceEventActor } from '../ports/ports.js';
import type { PayoutRuntime } from './payout-commands.js';
import { handOver } from './runtime.js';
import { isUndecidedPayItem } from './undecided-pay-item.js';

/** More than one payment can have. */
const PAYOUTS_READ = 50;
/** States from which a person or the regular check would move the payout on, and the rule now refuses. */
export const WAITING: readonly Payout['state'][] = ['NOT_ELIGIBLE', 'ELIGIBLE', 'HOLD', 'FAILED'];
export const HELD_PAYOUT_ITEM = 'SWEEP_ADVANCE_FAILED';

/** The payouts of a payment that its latest dispute check holds back (G-COM-005-34). */
export async function heldPayouts(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<readonly Payout[]> {
  const check = await runtime.providerEvents.latestDisputeCheck(tx, payment.id);
  const reports = await runtime.providerEvents.listDisputeReports(tx, payment.id);
  if (!isHeldByCheck(payment, reports, check)) return [];
  const payouts = await runtime.payoutRecords.listPayoutsOfPayment(tx, payment.id, PAYOUTS_READ);
  return payouts.filter((payout) => WAITING.includes(payout.state));
}

/**
 * One open item for each payout that the latest dispute check holds back. While an item about a dispute is open,
 * that one tells of it. Afterwards nothing else would: the payout waits, and only a newer check or an owner's
 * decision moves it. The caller holds the payment's lock.
 */
export async function tellOfHeldPayouts(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
  operation: string,
  actor: CommerceEventActor,
): Promise<void> {
  if (await runtime.providerEvents.hasReportedDispute(tx, payment.id)) return;
  const held = await heldPayouts(runtime, tx, payment);
  if (held.length === 0) return;
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  // one that only says that the pay waits for a rule does not tell of what the check found
  const telling = items.filter((item) => item.status === 'OPEN' && !isUndecidedPayItem(item));
  for (const payout of held) {
    if (telling.some((item) => item.payoutId === payout.id)) continue;
    const item = await runtime.reconciliation.createReconciliationItem(tx, {
      id: runtime.newId(),
      kind: HELD_PAYOUT_ITEM,
      paymentId: payment.id,
      payoutId: payout.id,
      // nothing is compared: who bears what the bank gave back is not decided
      difference: money(0n, payout.amount.currency),
      detectedAt: runtime.clock(),
    });
    await handOver(runtime, tx, operation, [], actor, [
      { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
    ]);
  }
}

/** Whether this item names a payout that the check still holds back, so it is all that shows it. */
export async function isSignOfHeldPayout(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
  item: { readonly kind: string; readonly payoutId: string | null },
): Promise<boolean> {
  if (item.kind !== HELD_PAYOUT_ITEM || item.payoutId === null) return false;
  return (await heldPayouts(runtime, tx, payment)).some((payout) => payout.id === item.payoutId);
}
