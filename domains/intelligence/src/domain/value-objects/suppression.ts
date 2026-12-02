import { isCount } from './checks.js';

/**
 * Small-group suppression of every count, rate or density read (FIX-INT-002 plan D-6; OD-W9-15;
 * hand-off H-13, HOME6-F2; record `docs/implementation/OD-W9-15-minimum-group-size-record.md`).
 *
 * **The owner named the minimum on 2026-12-02: 10, at service region or market level only.** It is
 * a number of people's homes, so it is composed where a group can be counted in people
 * (`MINIMUM_GROUP_SIZE`): the evaluation agreement read, which counts each homeowner once
 * (`agreementValues` below). A zero is a group smaller than the minimum too.
 *
 * **Event counts stay withheld** (`EVENT_COUNT_MINIMUM_GROUP_SIZE` is `null`). Every metric value is
 * a count of canonical events per market or service region (FIX-INT-001 D-6, D-24), and ten events
 * can be one household. Whether the owner's 10 may be applied to event counts as they are is lead
 * item G-INT-002-1, asked of the owner with this change; no household key exists on a fact to count
 * with instead (G-INT-001-1). The primary rule `displayedValue` holds for them is also necessary,
 * not sufficient (review M-2; OD-INT-002-02, adopted as option A): before an event count is shown,
 * a market total must not reveal a withheld region. That rule is not built, which is the second
 * reason the event-count minimum is `null`. A suite composes its own to prove the boundary.
 */
export const MINIMUM_GROUP_SIZE: number | null = 10;

/** The minimum the metric reads apply to event counts: undecided (G-INT-002-1), so all withheld. */
export const EVENT_COUNT_MINIMUM_GROUP_SIZE: number | null = null;

/** Why a value is withheld. */
export const WITHHELD_REASONS = Object.freeze([
  /** No minimum group size is composed for this kind of count (event counts: G-INT-002-1). */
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

/** A count rounded down to a whole multiple of `base` (a whole number from 1). */
export function roundedDown(count: number, base: number): number {
  if (!isCount(count) || !isCount(base) || base < 1) {
    throw new TypeError('roundedDown: a whole count and a base from 1 are required');
  }
  return count - (count % base);
}

/**
 * What `GetModelEvaluationAgreement` counted for one version set. Every count is a number of
 * distinct homeowners: each homeowner counts once, by their latest evaluation under the set, so a
 * count is the size of a group in people, which the minimum is about.
 */
export interface AgreementCounts {
  readonly evaluations: number;
  readonly reviewed: number;
  readonly agreedWithReview: number;
  readonly technicianConfirmed: number;
}

export interface AgreementValues {
  readonly evaluations: DisplayedValue;
  readonly reviewAgreement: DisplayedValue;
  readonly technicianConfirmed: DisplayedValue;
}

/**
 * The three figures of one agreement answer under the minimum (G-INT-006-1, settled by the record's
 * R-1 to R-4):
 *
 * - **People (R-1).** The repository counts each homeowner once, so every count here is a group of
 *   people and one homeowner moves a count by at most one. A figure is shown only when every group
 *   it is made of reaches the minimum. The agreement is made of three: the reviewed, those that
 *   agreed and those that did not (the complement, OD-INT-002-02 A).
 * - **Rounded down (R-2, R-3).** Every shown count is rounded down to a multiple of the minimum,
 *   the agreement's two terms each on its own. Two figures of one answer then differ by a range a
 *   minimum wide either way, never by an exact small number, and the same figure read at two
 *   instants is equal unless its own count crossed a multiple (limit L-1). No term is scaled or
 *   rounded to nearest: a share has thresholds between multiples at which one review would show.
 *
 * A reviewed count below the agreed count is no stored state and is a `TypeError`.
 */
export function agreementValues(
  counts: AgreementCounts,
  minimumGroupSize: number | null,
): AgreementValues {
  if (!isMinimumGroupSize(minimumGroupSize)) {
    throw new TypeError('agreementValues: minimumGroupSize must be null or a whole number from 1');
  }
  const { evaluations, reviewed, agreedWithReview, technicianConfirmed } = counts;
  if (![evaluations, reviewed, agreedWithReview, technicianConfirmed].every(isCount)) {
    throw new TypeError('agreementValues: the counts must be whole numbers from 0');
  }
  if (agreedWithReview > reviewed || reviewed > evaluations || technicianConfirmed > evaluations) {
    throw new TypeError('agreementValues: a part exceeds the group it is part of');
  }
  if (minimumGroupSize === null) {
    const undecided = withheld('MINIMUM_GROUP_SIZE_UNDECIDED');
    return Object.freeze({
      evaluations: undecided,
      reviewAgreement: undecided,
      technicianConfirmed: undecided,
    });
  }
  const n = minimumGroupSize;
  const below = withheld('BELOW_MINIMUM_GROUP_SIZE');
  const count = (people: number): DisplayedValue =>
    people < n
      ? below
      : Object.freeze({ status: 'SHOWN', numerator: roundedDown(people, n), denominator: null });
  const disagreed = reviewed - agreedWithReview;
  return Object.freeze({
    evaluations: count(evaluations),
    // both parts reach n, so the rounded numerator is from n to the rounded denominator less n
    reviewAgreement:
      agreedWithReview < n || disagreed < n
        ? below
        : Object.freeze({
            status: 'SHOWN',
            numerator: roundedDown(agreedWithReview, n),
            denominator: roundedDown(reviewed, n),
          }),
    technicianConfirmed: count(technicianConfirmed),
  });
}
