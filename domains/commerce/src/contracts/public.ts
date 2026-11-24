/**
 * @fixora/domain-commerce - public application contract (`contracts/public.ts`).
 *
 * FIX-COM-001: the closed vocabularies, as constants and types only. No DTO is published ahead of
 * the queries that return one (FIX-COM-002). This file is the domain's sole public entry point
 * ("." in the exports map): other domains and applications can import nothing else from this
 * package. No repository, row, SQL, `Transaction` or persistence type is exported, and no provider
 * reference or amount column is named; the contract test holds the runtime export list. The
 * commands and queries arrive with FIX-COM-002.
 */
export {
  DISPUTE_STATUSES,
  PAYMENT_STATES,
  PAYOUT_STATES,
  RECONCILIATION_ITEM_STATUSES,
  REFUND_STATUSES,
} from '../domain/value-objects/vocabulary.js';
export type {
  DisputeStatus,
  PaymentState,
  PayoutState,
  ReconciliationItemStatus,
  RefundStatus,
} from '../domain/value-objects/vocabulary.js';
