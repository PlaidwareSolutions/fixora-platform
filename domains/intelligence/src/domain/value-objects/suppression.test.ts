import { describe, expect, test } from 'vitest';

import {
  type AgreementCounts,
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
  agreementValues,
  roundedDown,
  smallestGroup,
  WITHHELD_REASONS,
  displayedValue,
  isMinimumGroupSize,
} from './suppression.js';

/**
 * FIX-INT-002 plan D-6 (OD-W9-15; founder round 27: no count, rate or density is shown at any level
 * until the owner names the minimum; named 10 on 2026-12-02 for groups of homes). The rule at its boundary, with a composed N.
 */
describe('FIX-INT-002 D-6: small-group suppression', () => {
  test('OD-W9-15, G-INT-002-1: the owner named 10, for event counts too; a composition that states none withholds every value, a large count included', () => {
    expect(MINIMUM_GROUP_SIZE).toBe(10);
    expect(EVENT_COUNT_MINIMUM_GROUP_SIZE).toBe(10);
    for (const counts of [
      { numerator: 0, denominator: null },
      { numerator: 1_000_000, denominator: null },
      { numerator: 900, denominator: 1000 },
    ]) {
      expect(displayedValue(counts, null)).toEqual({
        status: 'WITHHELD',
        reason: 'MINIMUM_GROUP_SIZE_UNDECIDED',
      });
    }
  });

  const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };

  test('a count at the named minimum is shown; one below it is withheld (the boundary)', () => {
    const n = 10;
    expect(displayedValue({ numerator: n, denominator: null }, n)).toEqual({
      status: 'SHOWN',
      numerator: n,
      denominator: null,
    });
    expect(displayedValue({ numerator: n - 1, denominator: null }, n)).toEqual(below);
    expect(displayedValue({ numerator: 0, denominator: null }, n)).toEqual(below);
  });

  test('a rate is shown only when its numerator, its denominator and its remainder reach the minimum (OD-INT-002-02 A)', () => {
    const n = 10;
    const rate = (numerator: number, denominator: number) =>
      displayedValue({ numerator, denominator }, n);
    expect(rate(10, 20)).toEqual({ status: 'SHOWN', numerator: 10, denominator: 20 });
    expect(rate(9, 100)).toEqual(below);
    // the complement: 91 of 100 holds a group of 9, and all of them a group of none
    expect(rate(91, 100)).toEqual(below);
    expect(rate(100, 100)).toEqual(below);
    expect(rate(90, 100)).toEqual({ status: 'SHOWN', numerator: 90, denominator: 100 });
    // a numerator above its denominator is no part of it: there is no remainder to protect
    expect(rate(10, 9)).toEqual(below);
    expect(rate(25, 12)).toEqual({ status: 'SHOWN', numerator: 20, denominator: 10 });
    expect(smallestGroup({ numerator: 25, denominator: 12 })).toBe(12);
    expect(smallestGroup({ numerator: 91, denominator: 100 })).toBe(9);
    expect(smallestGroup({ numerator: 7, denominator: null })).toBe(7);
  });

  test('every shown term is rounded down to a multiple of the minimum (G-INT-002-1: rounded to tens)', () => {
    expect(displayedValue({ numerator: 137, denominator: null }, 10)).toEqual({
      status: 'SHOWN',
      numerator: 130,
      denominator: null,
    });
    expect(displayedValue({ numerator: 37, denominator: 52 }, 10)).toEqual({
      status: 'SHOWN',
      numerator: 30,
      denominator: 50,
    });
    // one event more or fewer inside a multiple shows nothing
    expect(displayedValue({ numerator: 138, denominator: null }, 10)).toEqual(
      displayedValue({ numerator: 131, denominator: null }, 10),
    );
  });

  test('a market total is withheld while a service region of it is below the minimum (OD-INT-002-02 A)', () => {
    const total = { numerator: 57, denominator: null };
    expect(displayedValue(total, 10, null)).toEqual({
      status: 'SHOWN',
      numerator: 50,
      denominator: null,
    });
    expect(displayedValue(total, 10, 10).status).toBe('SHOWN');
    expect(displayedValue(total, 10, 9)).toEqual(below);
    expect(displayedValue(total, 10, 0)).toEqual(below);
    expect(displayedValue(total, null, 9).status).toBe('WITHHELD');
    expect(() => displayedValue(total, 10, -1)).toThrow(TypeError);
    expect(() => displayedValue(total, 10, 1.5)).toThrow(TypeError);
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
 * answer. Every count is a number of homeowners (the repository counts each once).
 */
describe('OD-W9-15, G-INT-006-1: the agreement figures under the minimum group size', () => {
  const N = 10;
  const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
  const count = (numerator: number) => ({ status: 'SHOWN', numerator, denominator: null });
  const counts = (c: Partial<AgreementCounts>): AgreementCounts => {
    const reviewed = c.reviewed ?? 0;
    const technicianConfirmed = c.technicianConfirmed ?? 0;
    return {
      evaluations: c.evaluations ?? Math.max(reviewed, technicianConfirmed),
      reviewed,
      agreedWithReview: c.agreedWithReview ?? 0,
      technicianConfirmed,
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

  test('the boundary: ten homeowners are shown, nine are not, and a zero is a small group', () => {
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

  test('the agreement needs the agreeing part and the disagreeing remainder at ten homeowners each', () => {
    const agreement = (agreedWithReview: number, reviewed: number) =>
      values(counts({ reviewed, agreedWithReview }))[1];
    expect(agreement(10, 20)).toEqual({ status: 'SHOWN', numerator: 10, denominator: 20 });
    expect(agreement(11, 20)).toEqual(below);
    expect(agreement(20, 20)).toEqual(below);
    expect(agreement(9, 20)).toEqual(below);
    expect(agreement(0, 20)).toEqual(below);
  });

  test('R-2: every shown count is rounded down to a multiple of the minimum, each term on its own', () => {
    expect(
      values(
        counts({ evaluations: 137, reviewed: 52, agreedWithReview: 37, technicianConfirmed: 29 }),
      ),
    ).toEqual([count(130), { status: 'SHOWN', numerator: 30, denominator: 50 }, count(20)]);
    expect(values(counts({ reviewed: 30, agreedWithReview: 15 }))[1]).toEqual({
      status: 'SHOWN',
      numerator: 10,
      denominator: 30,
    });
    // one more or one fewer evaluation beside the reviewed is no exact difference
    expect(
      values(
        counts({ evaluations: 51, reviewed: 50, agreedWithReview: 30, technicianConfirmed: 50 }),
      ),
    ).toEqual([count(50), { status: 'SHOWN', numerator: 30, denominator: 50 }, count(50)]);
  });

  test('R-2: over every set up to 80 homeowners, a shown term is a multiple of ten, the numerator from ten to the denominator less ten', () => {
    for (let reviewed = 0; reviewed <= 80; reviewed += 1) {
      for (let agreed = 0; agreed <= reviewed; agreed += 1) {
        const [, agreement] = values(counts({ reviewed, agreedWithReview: agreed }));
        const shown = agreed >= N && reviewed - agreed >= N;
        expect(agreement?.status, `${String(agreed)} of ${String(reviewed)}`).toBe(
          shown ? 'SHOWN' : 'WITHHELD',
        );
        if (agreement?.status !== 'SHOWN' || agreement.denominator === null) continue;
        expect(agreement.numerator % N).toBe(0);
        expect(agreement.denominator % N).toBe(0);
        expect(agreement.numerator).toBeGreaterThanOrEqual(N);
        expect(agreement.numerator).toBeLessThanOrEqual(agreement.denominator - N);
      }
    }
  });

  test('R-3: one homeowner more or fewer in any group changes a shown figure only when that count crosses a multiple of ten, and then by ten', () => {
    const tens = (c: number) => Math.floor(c / N);
    for (let reviewed = 20; reviewed <= 70; reviewed += 1) {
      for (let agreed = N; agreed <= reviewed - N; agreed += 1) {
        const before = counts({ evaluations: reviewed + 3, reviewed, agreedWithReview: agreed });
        // one more review: it agrees, or it does not
        for (const more of [1, 0]) {
          const after = counts({
            evaluations: reviewed + 3,
            reviewed: reviewed + 1,
            agreedWithReview: agreed + more,
          });
          const [, a] = values(before);
          const [, b] = values(after);
          if (a?.status !== 'SHOWN' || b?.status !== 'SHOWN') continue;
          expect(b.numerator - a.numerator).toBe((tens(agreed + more) - tens(agreed)) * N);
          expect((b.denominator ?? 0) - (a.denominator ?? 0)).toBe(
            (tens(reviewed + 1) - tens(reviewed)) * N,
          );
        }
      }
    }
    // inside a multiple, a review that disagrees and one that agrees read the same
    const read = (reviewed: number, agreedWithReview: number) =>
      values(counts({ reviewed, agreedWithReview }))[1];
    expect(read(31, 15)).toEqual(read(30, 15));
    expect(read(32, 16)).toEqual(read(30, 15));
  });

  test('a minimum of one shows exact counts (a suite only: main composes ten)', () => {
    expect(values(counts({ evaluations: 3, reviewed: 2, agreedWithReview: 1 }), 1)).toEqual([
      count(3),
      { status: 'SHOWN', numerator: 1, denominator: 2 },
      below,
    ]);
  });

  test('a malformed count, a part above its group, or a malformed minimum is a TypeError', () => {
    expect(() => agreementValues(counts({ evaluations: 1.5 }), N)).toThrow(TypeError);
    expect(() =>
      agreementValues(counts({ evaluations: 5, reviewed: 5, agreedWithReview: 6 }), N),
    ).toThrow(TypeError);
    expect(() =>
      agreementValues(
        { evaluations: 5, reviewed: 6, agreedWithReview: 0, technicianConfirmed: 0 },
        N,
      ),
    ).toThrow(TypeError);
    expect(() =>
      agreementValues(
        { evaluations: 5, reviewed: 0, agreedWithReview: 0, technicianConfirmed: 6 },
        N,
      ),
    ).toThrow(TypeError);
    expect(() => agreementValues(counts({}), 0)).toThrow(TypeError);
  });
});
