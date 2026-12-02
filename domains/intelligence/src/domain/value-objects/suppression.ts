import { isCount } from './checks.js';

/**
 * Small-group suppression of every count, rate or density read (FIX-INT-002 plan D-6; OD-W9-15;
 * hand-off H-13, HOME6-F2). Founder round 27 did not name the minimum group size N: "No count,
 * rate or density is shown at any level until the owner names the minimum", as round 23 did for
 * waitlist counts (OD-W8-11). So `MINIMUM_GROUP_SIZE` is `null` and every value is withheld. The row
 * that records N changes this one constant (and `apps/api`'s composition test, which pins that the
 * bootstrap passes it), but naming N alone does not make a shown value safe: see OD-INT-002-02
 * below. A suite composes its own N to prove the boundary.
 *
 * The primary rule this module holds, once N is named: a value is shown only when every count it is
 * made of is at least N (a ratio's numerator and its denominator), so a smaller group reads "fewer
 * than N", never a number. A zero is a group smaller than N too. **That rule is necessary, not
 * sufficient** (review M-2): a shown ratio reveals its complement (9 of 10 at N = 5 shows a group of
 * 1), and a market total minus the shown regions reveals a withheld region (differencing). Whether
 * complement and secondary suppression are required before any value is shown is OD-INT-002-02; until
 * it is answered every value stays withheld, which `null` already gives. The counts are counts of canonical events per market or service
 * region (FIX-INT-001 D-6, D-24); whether an event count is an adequate stand-in for the number of
 * households N is about is lead item G-INT-002-1, raised for the owner with OD-W9-15.
 */
export const MINIMUM_GROUP_SIZE: number | null = null;

/** Why a value is withheld. */
export const WITHHELD_REASONS = Object.freeze([
  /** OD-W9-15: no minimum group size is named, so no count is shown. */
  'MINIMUM_GROUP_SIZE_UNDECIDED',
  /** A count it is made of is below the named minimum ("fewer than N"). */
  'BELOW_MINIMUM_GROUP_SIZE',
  /** The value's projection is not `CURRENT`: never served as current (FIX-INT-003 D-7). */
  'PROJECTION_NOT_CURRENT',
] as const);
export type WithheldReason = (typeof WITHHELD_REASONS)[number];

/** A value as a staff read shows it: its counts, or only that and why it is withheld. */
export type DisplayedValue =
  | {
      readonly status: 'SHOWN';
      readonly numerator: number;
      readonly denominator: number | null;
    }
  | { readonly status: 'WITHHELD'; readonly reason: WithheldReason };

/** A composition's minimum: `null` (undecided) or a whole number from 1. */
export function isMinimumGroupSize(value: unknown): value is number | null {
  return value === null || (isCount(value) && value >= 1);
}

export function withheld(reason: WithheldReason): DisplayedValue {
  return Object.freeze({ status: 'WITHHELD', reason });
}

/**
 * The value shown for stored counts under the composed minimum. A malformed count is the caller's
 * `TypeError`; a stored value is always well formed (the schema's CHECKs).
 */
export function displayedValue(
  counts: { readonly numerator: number; readonly denominator: number | null },
  minimumGroupSize: number | null,
): DisplayedValue {
  if (!isMinimumGroupSize(minimumGroupSize)) {
    throw new TypeError('displayedValue: minimumGroupSize must be null or a whole number from 1');
  }
  const terms =
    counts.denominator === null ? [counts.numerator] : [counts.numerator, counts.denominator];
  if (!terms.every(isCount)) {
    throw new TypeError('displayedValue: the counts must be whole numbers from 0');
  }
  if (minimumGroupSize === null) return withheld('MINIMUM_GROUP_SIZE_UNDECIDED');
  if (terms.some((count) => count < minimumGroupSize)) return withheld('BELOW_MINIMUM_GROUP_SIZE');
  return Object.freeze({
    status: 'SHOWN',
    numerator: counts.numerator,
    denominator: counts.denominator,
  });
}
