import type { Transaction } from '@fixora/platform-database';
import { readPaymentCall, readPaymentCallStanding } from '@fixora/platform-payments';

import type { Payment } from '../../domain/aggregates/model.js';
import { listMoneyItems } from './customer-items.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * How many holds that the provider did not take one booking may have before staff look (G-COM-002-2;
 * recommended option taken under the part-owner's standing instruction of 2026-12-24, test money
 * only). Fixora can be wrong about each of them, and the part-owner accepted two on one card.
 */
const UNTAKEN_HOLDS_BEFORE_REVIEW = 2;

/**
 * Whether the next hold of this booking waits for staff: two or more holds were recorded as not taken
 * (too busy or not reached), and the item of one of them is still open. Staff look and close the items
 * (`ResolveReconciliationItem`); that is what lets the homeowner go on. A refusal, a declined card and
 * a request that was never sent hold nothing and do not count.
 *
 * Two entries at once cannot both pass: a work order has one live payment, and an earlier one is ended,
 * with its item, before a new one can exist.
 */
export async function untakenHoldsNeedReview(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'reconciliation'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'workOrderId'>,
): Promise<boolean> {
  let untaken = 0;
  let unreviewed = false;
  for (const earlier of await runtime.payments.listPaymentsForWorkOrder(tx, payment.workOrderId)) {
    if (earlier.id === payment.id || earlier.state !== 'AUTH_FAILED') continue;
    for (const intent of await runtime.intents.listIntentsForPayment(tx, earlier.id)) {
      if (intent.providerOperation !== 'authorize') continue;
      const call = await readPaymentCall(tx, intent.operationId);
      const taken = call?.status !== 'NOT_APPLIED' || !call.retryable;
      // the record holds the latest answer only: a call sent more than once was not taken before
      const standing = await readPaymentCallStanding(tx, intent.operationId);
      if (taken && (standing?.attempts ?? 0) < 2) continue;
      untaken += 1;
      const items = await listMoneyItems(runtime, tx, earlier.id);
      if (items.some((item) => item.status === 'OPEN')) unreviewed = true;
    }
  }
  return untaken >= UNTAKEN_HOLDS_BEFORE_REVIEW && unreviewed;
}
