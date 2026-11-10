import { describe, expect, test } from 'vitest';

import {
  CANDIDATE_A,
  OVERRIDE_ID,
  TECH_A,
  TECH_B,
  candidate,
  codeOf,
  eligible,
  ineligible,
} from './fixtures.test-support.js';
import {
  type EligibilityFinding,
  outcomeOf,
  requireDispatchEligibility,
  requireEligible,
  selectCandidates,
} from './eligibility.js';

const TECH_C = '24242424-2424-4424-8424-242424242424';

describe('invariants 1 and 4: eligibility first, ranking second', () => {
  test('a low-ranked eligible candidate is admitted and a high-ranked ineligible one is refused', () => {
    const selection = selectCandidates([
      { finding: ineligible(TECH_B, ['INSURANCE']), rank: 1 },
      { finding: eligible(TECH_A), rank: 99 },
    ]);
    expect(selection.admitted.map((c) => c.technicianId)).toEqual([TECH_A]);
    expect(selection.refused).toEqual([
      { technicianId: TECH_B, outcome: 'INELIGIBLE', reasonCodes: ['INSURANCE'] },
    ]);
  });

  test('the rank of a refused candidate is never read', () => {
    const hostile = {
      finding: ineligible(TECH_B),
      get rank(): number {
        throw new Error('rank was read before eligibility');
      },
    };
    expect(() => selectCandidates([hostile, { finding: eligible(TECH_A), rank: 5 }])).not.toThrow();
  });

  test.each(['CREDENTIAL', 'INSURANCE', 'POLICY', 'TRADE', 'ZONE', 'AVAILABILITY'] as const)(
    'a %s block is a refusal whatever the rank',
    (block) => {
      for (const rank of [-1_000, 0, 1, 1_000_000, null]) {
        const selection = selectCandidates([{ finding: ineligible(TECH_A, [block]), rank }]);
        expect(selection.admitted).toEqual([]);
        expect(selection.refused[0]?.reasonCodes).toEqual([block]);
      }
    },
  );

  test('the eligible are ordered by rank ascending, a null rank last, input order within ties', () => {
    const selection = selectCandidates([
      { finding: eligible(TECH_A), rank: null },
      { finding: eligible(TECH_B), rank: 2 },
      { finding: eligible(TECH_C), rank: 1 },
    ]);
    expect(selection.admitted.map((c) => c.technicianId)).toEqual([TECH_C, TECH_B, TECH_A]);
    const ties = selectCandidates([
      { finding: eligible(TECH_B), rank: 1 },
      { finding: eligible(TECH_A), rank: 1 },
    ]);
    expect(ties.admitted.map((c) => c.technicianId)).toEqual([TECH_B, TECH_A]);
  });

  test.each<[string, unknown]>([
    ['undetermined outcome', { ...eligible(), outcome: 'UNDETERMINED' }],
    ['unknown outcome', { ...eligible(), outcome: 'MAYBE' }],
    ['eligible with blocks', { ...eligible(), blocks: ['ZONE'] }],
    ['ineligible without blocks', { ...ineligible(), blocks: [] }],
    ['an unknown block', { ...ineligible(), blocks: ['VIBES'] }],
    ['another technician', eligible(TECH_B)],
    ['no evaluation time', { ...eligible(), evaluatedAt: undefined }],
    ['nothing', null],
  ])('%s is UNDETERMINED: it fails closed and goes to a person', (_name, finding) => {
    expect(outcomeOf(finding, TECH_A)).toBe('UNDETERMINED');
    const refusal = codeOf(() => {
      requireEligible(finding, TECH_A);
    });
    expect(refusal).toEqual({
      code: 'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      details: { ops_review: true },
    });
  });

  test('requireEligible names the blocks of an ineligible technician', () => {
    expect(
      codeOf(() => {
        requireEligible(ineligible(TECH_A, ['ZONE', 'TRADE']), TECH_A);
      }),
    ).toEqual({
      code: 'FULFILLMENT_NOT_ELIGIBLE',
      details: { reason_codes: ['ZONE', 'TRADE'] },
    });
    expect(() => {
      requireEligible(eligible(), TECH_A);
    }).not.toThrow();
  });

  test('malformed entries are the caller error, not a quiet refusal', () => {
    expect(() =>
      selectCandidates([
        { finding: { technicianId: 'x' } as unknown as EligibilityFinding, rank: 1 },
      ]),
    ).toThrow(TypeError);
    expect(() => selectCandidates([{ finding: eligible(), rank: Number.NaN }])).toThrow(TypeError);
  });
});

describe('invariant 6: manual dispatch uses the same eligibility check', () => {
  test('an ELIGIBLE admission is re-checked against a fresh finding', () => {
    expect(() => {
      requireDispatchEligibility({ candidate: candidate(), finding: eligible() });
    }).not.toThrow();
    expect(
      codeOf(() => {
        requireDispatchEligibility({ candidate: candidate(), finding: ineligible() });
      }).code,
    ).toBe('FULFILLMENT_NOT_ELIGIBLE');
    expect(
      codeOf(() => {
        requireDispatchEligibility({ candidate: candidate(), finding: null });
      }).code,
    ).toBe('FULFILLMENT_ELIGIBILITY_UNDETERMINED');
  });

  test('an OVERRIDDEN admission is refused while no source authorises an override', () => {
    const overridden = candidate({
      id: CANDIDATE_A,
      eligibilityResult: 'OVERRIDDEN',
      overrideId: OVERRIDE_ID,
    });
    for (const override of [{ overrideId: OVERRIDE_ID }, null, undefined]) {
      expect(
        codeOf(() => {
          requireDispatchEligibility({ candidate: overridden, finding: eligible(), override });
        }).code,
      ).toBe('FULFILLMENT_OVERRIDE_NOT_AUTHORIZED');
    }
  });
});
