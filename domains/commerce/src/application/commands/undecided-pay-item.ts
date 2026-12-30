import type { ReconciliationKind } from './advance.js';

/**
 * FIX-COM-005 box 4: a company's pay that waits only because an owner's rule is missing. Nothing went wrong
 * technically, no command moves the pay, and before this nobody was told. One open item for each payment says
 * which rule is missing. It decides nothing: it invents no share, pays nothing and gives nothing back.
 *
 * - `PAY_WAITS_CHARGE_DIFFERS` (G-COM-005-16): two people took the charge into the record from the provider's, so
 *   Fixora never set its fee and the company's share. The condition of the company's own list of pay that waits;
 *   and a charge recorded for a job that ended, until the homeowner has all of it back.
 * - `PAY_WAITS_UNFINISHED_JOB` (G-COM-004-1): two people charged the work of a job that ended before it was
 *   completed, and no completion is on record. What the company gets for unfinished work is not decided.
 * - `PAY_WAITS_DISPUTE_LOST` (G-COM-005-6): the bank decided for the homeowner. Who bears that is not decided.
 * - `PAY_WAITS_DISPUTE_UNSETTLED` (G-COM-005-6): the payout is refused for a dispute that was not lost for certain:
 *   an inquiry that ended without a decision, reports that do not agree, or a dispute that is still open. Only a
 *   win lets the payout go, so nothing else would show it once the items of the dispute are closed.
 * - `PAY_WAITS_REFUND_PAID` (OD-W6-06): money was given back before the company was paid, to the card or another way (G-COM-005-40). What that takes from the
 *   company's share is not decided.
 * - `PAY_WAITS_REFUND_UNCLEAR`: no rule is missing here, but the alert would be gone. A refund that may have been paid
 *   holds the payout: its outcome is unclear, or it was tried more than once, and its own items are closed.
 *
 * The last four only when the work is on record as completed, or two people charged the work of an unfinished job.
 * Without either the question is another one: whether the company gets anything for a job that ended before its
 * work was completed. That is another item (G-COM-002-27), which asks for a charge that nobody decided, so one
 * payment never has it beside `PAY_WAITS_UNFINISHED_JOB`.
 */
export const UNDECIDED_PAY_KINDS = Object.freeze([
  'PAY_WAITS_CHARGE_DIFFERS',
  'PAY_WAITS_UNFINISHED_JOB',
  'PAY_WAITS_DISPUTE_LOST',
  'PAY_WAITS_DISPUTE_UNSETTLED',
  'PAY_WAITS_REFUND_PAID',
  'PAY_WAITS_REFUND_UNCLEAR',
] as const satisfies readonly ReconciliationKind[]);
export type UndecidedPayKind = (typeof UNDECIDED_PAY_KINDS)[number];

/** Whether an item only says that the pay waits for a rule: it says nothing about any request. */
export const isUndecidedPayItem = (item: { readonly kind: string }): boolean =>
  UNDECIDED_PAY_KINDS.some((kind) => kind === item.kind);
