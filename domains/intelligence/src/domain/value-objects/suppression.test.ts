import { describe, expect, test } from 'vitest';

import {
  type AgreementCounts,
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
  agreementValues,
  roundedDown,
  WITHHELD_REASONS,
  displayedValue,
  isMinimumGroupSize,
} from './suppression.js';

/**
 * FIX-INT-002 plan D-6 (OD-W9-15; founder round 27: no count, rate or density is shown at any level
 * until the owner names the minimum). The rule at its boundary, with a composed N.
 */
describe('FIX-INT-002 D-6: small-group suppression', () => {
  test('OD-W9-15: the owner named 10; event counts have no minimum on main (G-INT-002-1), so every metric value is withheld, a large count included', () => {
    expect(MINIMUM_GROUP_SIZE).toBe(10);
    expect(EVENT_COUNT_MINIMUM_GROUP_SIZE).toBeNull();
    for (const counts of [
      { numerator: 0, denominator: null },
      { numerator: 1_000_000, denominator: null },
      { numerator: 900, denominator: 1000 },
    ]) {
      expect(displayedValue(counts, EVENT_COUNT_MINIMUM_GROUP_SIZE)).toEqual({
        status: 'WITHHELD',
        reason: 'MINIMUM_GROUP_SIZE_UNDECIDED',
      });
    }
  });

  test('a count at the named minimum is shown; one below it is withheld (the boundary)', () => {
    const n = 5;
    expect(displayedValue({ numerator: n, denominator: null }, n)).toEqual({
      status: 'SHOWN',
      numerator: n,
      denominator: null,
    });
    expect(displayedValue({ numerator: n - 1, denominator: null }, n)).toEqual({
      status: 'WITHHELD',
      reason: 'BELOW_MINIMUM_GROUP_SIZE',
    });
    expect(displayedValue({ numerator: 0, denominator: null }, n).status).toBe('WITHHELD');
  });

  test('a rate is shown only when its numerator and its denominator both reach the minimum', () => {
    const n = 5;
    expect(displayedValue({ numerator: n, denominator: n }, n).status).toBe('SHOWN');
    expect(displayedValue({ numerator: n - 1, denominator: 100 }, n)).toEqual({
      status: 'WITHHELD',
      reason: 'BELOW_MINIMUM_GROUP_SIZE',
    });
    expect(displayedValue({ numerator: n, denominator: n - 1 }, n)).toEqual({
      status: 'WITHHELD',
      reason: 'BELOW_MINIMUM_GROUP_SIZE',
    });
  });

  test('a withheld value carries no count at all', () => {
    const value = displayedValue({ numerator: 3, denominator: 40 }, 5);
    expect(Object.keys(value).sort()).toEqual(['reason', 'status']);
    expect(JSON.stringify(value)).not.toMatch(/3|40/);
  });

  test('the minimum and the counts are checked', () => {
    expect(isMinimumGroupSize(null)).toBe(true);
    expect(isMinimumGroupSize(1)).toBe(true);
    for (const bad of [0, -1, 2.5, '5', undefined, Number.NaN]) {
      expect(isMinimumGroupSize(bad), String(bad)).toBe(false);
      expect(() => displayedValue({ numerator: 1, denominator: null }, bad as number)).toThrow(
        TypeError,
      );
    }
    expect(() => displayedValue({ numerator: -1, denominator: null }, 5)).toThrow(TypeError);
    expect(WITHHELD_REASONS).toEqual([
      'MINIMUM_GROUP_SIZE_UNDECIDED',
      'BELOW_MINIMUM_GROUP_SIZE',
      'PROJECTION_NOT_CURRENT',
    ]);
  });
});

/**
 * OD-W9-15 at the owner's 10 and G-INT-006-1 (record R-1 to R-4): the figures of one agreement
 * answer, by people and rounded.
 */
describe('OD-W9-15, G-INT-006-1: the agreement figures under the minimum group size', () => {
  const N = 10;
  const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
  const count = (numerator: number) => ({ status: 'SHOWN', numerator, denominator: null });
  /** A set in which each record is another homeowner, unless a subject count is stated. */
  const counts = (
    records: {
      evaluations?: number;
      reviewed?: number;
      agreedWithReview?: number;
      technicianConfirmed?: number;
    },
    subjects: Partial<AgreementCounts> = {},
  ): AgreementCounts => {
    const r = {
      evaluations: 0,
      reviewed: 0,
      agreedWithReview: 0,
      technicianConfirmed: 0,
      ...records,
    };
    return {
      ...r,
      evaluationSubjects: r.evaluations,
      reviewedSubjects: r.reviewed,
      agreedSubjects: r.agreedWithReview,
      disagreedSubjects: r.reviewed - r.agreedWithReview,
      technicianSubjects: r.technicianConfirmed,
      ...subjects,
    };
  };
  const values = (c: AgreementCounts, n: number | null = N) => {
    const v = agreementValues(c, n);
    return [v.evaluations, v.reviewAgreement, v.technicianConfirmed];
  };

  test('roundedDown: the multiple of the base at or below the count', () => {
    expect([0, 9, 10, 11, 19, 20, 1234].map((c) => roundedDown(c, 10))).toEqual([
      0, 0, 10, 10, 10, 20, 1230,
    ]);
    expect(roundedDown(7, 1)).toBe(7);
    for (const bad of [
      [-1, 10],
      [1.5, 10],
      [10, 0],
      [10, 2.5],
    ] as const) {
      expect(() => roundedDown(bad[0], bad[1])).toThrow(TypeError);
    }
  });

  test('no minimum: every figure is withheld as undecided whatever the counts', () => {
    const undecided = { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' };
    for (const c of [
      counts({}),
      counts({ evaluations: 9000, reviewed: 8000, agreedWithReview: 4000 }),
    ]) {
      expect(values(c, null)).toEqual([undecided, undecided, undecided]);
    }
  });

  test('the boundary in people: ten homeowners are shown, nine are not, and a zero is a small group', () => {
    expect(values(counts({ evaluations: 10, technicianConfirmed: 10 }))).toEqual([
      count(10),
      below,
      count(10),
    ]);
    expect(values(counts({ evaluations: 9, technicianConfirmed: 9 }))).toEqual([
      below,
      below,
      below,
    ]);
    expect(values(counts({}))).toEqual([below, below, below]);
  });

  test('R-1: records are not people: many evaluations of few homeowners are withheld', () => {
    // 40 evaluations of 9 homeowners; 30 confirmed, of 9 homeowners
    expect(
      values(
        counts(
          { evaluations: 40, technicianConfirmed: 30 },
          { evaluationSubjects: 9, technicianSubjects: 9 },
        ),
      ),
    ).toEqual([below, below, below]);
    // 30 reviewed and split 15 to 15, but those that did not agree are 9 homeowners
    expect(
      values(
        counts({ evaluations: 30, reviewed: 30, agreedWithReview: 15 }, { disagreedSubjects: 9 }),
      )[1],
    ).toEqual(below);
    expect(
      values(
        counts({ evaluations: 30, reviewed: 30, agreedWithReview: 15 }, { agreedSubjects: 9 }),
      )[1],
    ).toEqual(below);
    expect(
      values(
        counts({ evaluations: 30, reviewed: 30, agreedWithReview: 15 }, { reviewedSubjects: 9 }),
      )[1],
    ).toEqual(below);
  });

  test('the agreement needs the agreeing part and the disagreeing remainder at ten homeowners each', () => {
    const agreement = (agreedWithReview: number, reviewed: number) =>
      values(counts({ evaluations: reviewed, reviewed, agreedWithReview }))[1];
    expect(agreement(10, 20)).toEqual({ status: 'SHOWN', numerator: 10, denominator: 20 });
    expect(agreement(11, 20)).toEqual(below);
    expect(agreement(20, 20)).toEqual(below);
    expect(agreement(9, 20)).toEqual(below);
    expect(agreement(0, 20)).toEqual(below);
  });

  test('R-2: every shown count is a multiple of the minimum, both terms of the agreement included', () => {
    expect(
      values(
        counts({ evaluations: 137, reviewed: 52, agreedWithReview: 37, technicianConfirmed: 29 }),
      ),
    ).toEqual([count(130), { status: 'SHOWN', numerator: 40, denominator: 50 }, count(20)]);
    // 10 agreed of 29 reviewed: 10 of 20, the nearest multiple of the share of the rounded total
    expect(values(counts({ evaluations: 29, reviewed: 29, agreedWithReview: 10 }))[1]).toEqual({
      status: 'SHOWN',
      numerator: 10,
      denominator: 20,
    });
    // a small part never rounds to none, and a large part never to all
    expect(values(counts({ evaluations: 1000, reviewed: 1000, agreedWithReview: 12 }))[1]).toEqual({
      status: 'SHOWN',
      numerator: 10,
      denominator: 1000,
    });
    expect(values(counts({ evaluations: 1000, reviewed: 1000, agreedWithReview: 988 }))[1]).toEqual(
      { status: 'SHOWN', numerator: 990, denominator: 1000 },
    );
  });

  test('R-3: one more review, or one withdrawal, inside a multiple changes no shown figure', () => {
    const before = counts({
      evaluations: 133,
      reviewed: 101,
      agreedWithReview: 60,
      technicianConfirmed: 45,
    });
    const reviewedOneMore = counts({
      evaluations: 133,
      reviewed: 102,
      agreedWithReview: 61,
      technicianConfirmed: 45,
    });
    const oneWithdrew = counts({
      evaluations: 132,
      reviewed: 100,
      agreedWithReview: 59,
      technicianConfirmed: 44,
    });
    expect(values(reviewedOneMore)).toEqual(values(before));
    expect(values(oneWithdrew)).toEqual(values(before));
  });

  test('R-2: evaluations beside reviewed or confirmed never differ by an exact small number', () => {
    // one evaluation is not reviewed, and one is not confirmed: neither shows as a difference of one
    const [evaluations, agreement, confirmed] = values(
      counts({ evaluations: 51, reviewed: 50, agreedWithReview: 30, technicianConfirmed: 50 }),
    );
    expect([evaluations, agreement, confirmed]).toEqual([
      count(50),
      { status: 'SHOWN', numerator: 30, denominator: 50 },
      count(50),
    ]);
  });

  test('a malformed count or minimum is a TypeError', () => {
    expect(() => agreementValues(counts({ evaluations: 1.5 }), N)).toThrow(TypeError);
    expect(() => agreementValues(counts({}, { agreedSubjects: -1 }), N)).toThrow(TypeError);
    expect(() => agreementValues(counts({}), 0)).toThrow(TypeError);
  });
});
