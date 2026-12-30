import type { ReconciliationKind } from './advance.js';

/**
 * FIX-COM-005 box 4: a company's pay that waits only because an owner's rule is missing. Nothing went wrong
 * technically, no command moves the pay, and before this nobody was told. One open item for each payment says
 * which rule is missing. It decides nothing: it invents no share, pays nothing and gives nothing back.
 *
 * - `PAY_WAITS_CHARGE_DIFFERS` (G-COM-005-16): two people took the charge into the record from the provider's, so
 *   Fixora never set its fee and the company's share. The condition of the company's own list of pay that waits.
 * - `PAY_WAITS_DISPUTE_LOST` (G-COM-005-6): the bank decided for the homeowner. Who bears that is not decided.
 * - `PAY_WAITS_REFUND_PAID` (OD-W6-06): money was given back before the company was paid. What that takes from the
 *   company's share is not decided.
 *
 * The last two only when the work is on record as completed, or two people charged the work of an unfinished job.
 * Without either the question is another one: whether the company gets anything for a job that ended before its
 * work was completed. A payment never raises both.
 */
export const UNDECIDED_PAY_KINDS = Object.freeze([
  'PAY_WAITS_CHARGE_DIFFERS',
  'PAY_WAITS_DISPUTE_LOST',
  'PAY_WAITS_REFUND_PAID',
] as const satisfies readonly ReconciliationKind[]);
export type UndecidedPayKind = (typeof UNDECIDED_PAY_KINDS)[number];

/** Whether an item only says that the pay waits for a rule: it says nothing about any request. */
export const isUndecidedPayItem = (item: { readonly kind: string }): boolean =>
  UNDECIDED_PAY_KINDS.some((kind) => kind === item.kind);
