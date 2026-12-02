import { isCount } from './checks.js';

/**
 * Small-group suppression of every count, rate or density read (FIX-INT-002 plan D-6; OD-W9-15;
 * hand-off H-13, HOME6-F2; record `docs/implementation/OD-W9-15-minimum-group-size-record.md`).
 *
 * **The owner named the minimum on 2026-12-02: 10, at service region or market level only.** It is
 * a number of people's homes, so it is composed where a group can be counted in people
 * (`MINIMUM_GROUP_SIZE`): the evaluation agreement read, whose records name their homeowner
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

/** A count rounded down to a whole multiple of `base` (a whole number from 1). */
export function roundedDown(count: number, base: number): number {
  if (!isCount(count) || !isCount(base) || base < 1) {
    throw new TypeError('roundedDown: a whole count and a base from 1 are required');
  }
  return count - (count % base);
}

/**
 * What `GetModelEvaluationAgreement` counted for one version set: records, and for each group of
 * records the distinct homeowners in it (the group's size in people, which the minimum is about).
 */
export interface AgreementCounts {
  readonly evaluations: number;
  readonly reviewed: number;
  readonly agreedWithReview: number;
  readonly technicianConfirmed: number;
  readonly evaluationSubjects: number;
  readonly reviewedSubjects: number;
  readonly agreedSubjects: number;
  readonly disagreedSubjects: number;
  readonly technicianSubjects: number;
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
 * - **People, not records (R-1).** A figure is shown only when every group it is made of holds at
 *   least the minimum of distinct homeowners; one homeowner with twelve evaluations is a group of
 *   one. The agreement is made of three groups: the reviewed, those that agreed and those that did
 *   not (the complement, OD-INT-002-02 A).
 * - **Rounded (R-2, R-3).** A shown count is rounded down to a multiple of the minimum. Two figures
 *   of one answer then differ by a range a minimum wide either way, never by an exact small number
 *   (evaluations minus reviewed, evaluations minus confirmed), and the same figure read at two
 *   instants is equal unless a multiple was crossed, so one review or one withdrawal does not show
 *   as a difference of one. The agreement keeps its rate as far as that allows: the reviewed are
 *   rounded down, and the agreeing part is scaled to that total and rounded to the nearest multiple
 *   (never to none or to all, since both parts are groups of at least the minimum).
 */
export function agreementValues(
  counts: AgreementCounts,
  minimumGroupSize: number | null,
): AgreementValues {
  if (!isMinimumGroupSize(minimumGroupSize)) {
    throw new TypeError('agreementValues: minimumGroupSize must be null or a whole number from 1');
  }
  if (!Object.values(counts).every(isCount)) {
    throw new TypeError('agreementValues: the counts must be whole numbers from 0');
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
  const count = (records: number, subjects: number): DisplayedValue =>
    subjects < n
      ? below
      : Object.freeze({ status: 'SHOWN', numerator: roundedDown(records, n), denominator: null });
  let reviewAgreement: DisplayedValue = below;
  if (counts.reviewedSubjects >= n && counts.agreedSubjects >= n && counts.disagreedSubjects >= n) {
    const denominator = roundedDown(counts.reviewed, n);
    const share = (counts.agreedWithReview * denominator) / counts.reviewed;
    // both parts are groups of at least n, so the share is never rounded to none or to all
    const numerator = Math.min(Math.max(Math.round(share / n) * n, n), denominator - n);
    reviewAgreement = Object.freeze({ status: 'SHOWN', numerator, denominator });
  }
  return Object.freeze({
    evaluations: count(counts.evaluations, counts.evaluationSubjects),
    reviewAgreement,
    technicianConfirmed: count(counts.technicianConfirmed, counts.technicianSubjects),
  });
}
