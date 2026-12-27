import type { Transaction } from '@fixora/platform-database';

/**
 * G-SVC-006-1: where staff see that a placeholder is an active version of the minimum job price in an
 * environment that does not accept it, so it sets no minimum. The composition root binds the list of
 * failed jobs in the Operations app (as Commerce's check alerts, G-COM-002-31). One record per policy
 * version: a later price refreshes it, and it is closed once that version is no longer in force, so a
 * price judged by the version of another area never closes it. All run in the transaction of the price,
 * so staff are told exactly when a price was accepted past a placeholder.
 */
export interface MinimumPriceAlertPort {
  /** The versions with an open record. */
  openVersions(tx: Transaction): Promise<readonly number[]>;
  open(
    tx: Transaction,
    alert: { readonly version: number; readonly workOrderId: string; readonly at: Date },
  ): Promise<unknown>;
  close(tx: Transaction, version: number): Promise<unknown>;
}
