import type { Transaction } from '@fixora/platform-database';

/**
 * G-SVC-006-1: where staff see that a placeholder is the active minimum job price in an environment
 * that accepts none, so no minimum applies. The composition root binds the list of failed jobs in the
 * Operations app (as Commerce's check alerts, G-COM-002-31). One record: a later price refreshes it,
 * and the first price judged without a placeholder in the way closes it. Both run in the transaction of
 * the price, so staff are told exactly when a price was accepted without the minimum.
 */
export interface MinimumPriceAlertPort {
  open(
    tx: Transaction,
    alert: { readonly workOrderId: string; readonly at: Date },
  ): Promise<unknown>;
  close(tx: Transaction): Promise<unknown>;
}
