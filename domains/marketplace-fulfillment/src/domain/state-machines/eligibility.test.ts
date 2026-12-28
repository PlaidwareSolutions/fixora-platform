import { describe, expect, test } from 'vitest';

import {
  CANDIDATE_A,
  EARLIER,
  NOW,
  REQUEST_ID,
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

const ctx = (technicianId: string = TECH_A) => ({
  technicianId,
  serviceRequestId: REQUEST_ID,
  now: NOW,
  notBefore: EARLIER,
});
const scope = { serviceRequestId: REQUEST_ID, now: NOW };
const TECH_C = '24242424-2424-4424-8424-242424242424';

describe('invariants 1 and 4: eligibility first, ranking second', () => {
  test('a low-ranked eligible candidate is admitted and a high-ranked ineligible one is refused', () => {
    const selection = selectCandidates(
      [
        { finding: ineligible(TECH_B, ['INSURANCE']), rank: 1 },
        { finding: eligible(TECH_A), rank: 99 },
      ],
      scope,
    );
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
    expect(() =>
      selectCandidates([hostile, { finding: eligible(TECH_A), rank: 5 }], scope),
    ).not.toThrow();
  });

  test.each([
    'CREDENTIAL',
    'INSURANCE',
    'POLICY',
    'TRADE',
    'ZONE',
    'AVAILABILITY',
    'OWN_HOUSEHOLD',
  ] as const)('a %s block is a refusal whatever the rank', (block) => {
    for (const rank of [-1_000, 0, 1, 1_000_000, null]) {
      const selection = selectCandidates([{ finding: ineligible(TECH_A, [block]), rank }], scope);
      expect(selection.admitted).toEqual([]);
      expect(selection.refused[0]?.reasonCodes).toEqual([block]);
    }
  });

  test('the eligible are ordered by rank ascending, a null rank last, input order within ties', () => {
    const selection = selectCandidates(
      [
        { finding: eligible(TECH_A), rank: null },
        { finding: eligible(TECH_B), rank: 2 },
        { finding: eligible(TECH_C), rank: 1 },
      ],
      scope,
    );
    expect(selection.admitted.map((c) => c.technicianId)).toEqual([TECH_C, TECH_B, TECH_A]);
    const ties = selectCandidates(
      [
        { finding: eligible(TECH_B), rank: 1 },
        { finding: eligible(TECH_A), rank: 1 },
      ],
      scope,
    );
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
    expect(outcomeOf(finding, ctx())).toBe('UNDETERMINED');
    const refusal = codeOf(() => {
      requireEligible(finding, ctx());
    });
    expect(refusal).toEqual({
      code: 'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      details: { ops_review: true },
    });
  });

  test('a finding is bound to its request and its time (F3)', () => {
    const other = '12121212-1212-4212-8212-121212121212';
    const cases: [string, unknown][] = [
      ['another request', { ...eligible(), serviceRequestId: other }],
      ['no request', { ...eligible(), serviceRequestId: undefined }],
      ['from the future', { ...eligible(), evaluatedAt: new Date(NOW.getTime() + 1) }],
      ['older than the admission', { ...eligible(), evaluatedAt: new Date(EARLIER.getTime() - 1) }],
    ];
    for (const [name, finding] of cases) {
      expect(outcomeOf(finding, ctx()), name).toBe('UNDETERMINED');
    }
    // the boundaries themselves are allowed; no maximum age is decided here
    expect(outcomeOf({ ...eligible(), evaluatedAt: NOW }, ctx())).toBe('ELIGIBLE');
    expect(outcomeOf({ ...eligible(), evaluatedAt: EARLIER }, ctx())).toBe('ELIGIBLE');
    expect(
      outcomeOf(
        { ...eligible(), evaluatedAt: new Date('2000-01-01') },
        { ...ctx(), notBefore: undefined },
      ),
    ).toBe('ELIGIBLE');
    expect(
      selectCandidates([{ finding: { ...eligible(), serviceRequestId: other }, rank: 1 }], scope)
        .refused,
    ).toHaveLength(1);
  });

  test('requireEligible names the blocks of an ineligible technician', () => {
    expect(
      codeOf(() => {
        requireEligible(ineligible(TECH_A, ['ZONE', 'TRADE']), ctx());
      }),
    ).toEqual({
      code: 'FULFILLMENT_NOT_ELIGIBLE',
      details: { reason_codes: ['ZONE', 'TRADE'] },
    });
    expect(() => {
      requireEligible(eligible(), ctx());
    }).not.toThrow();
  });

  test('malformed entries are the caller error, not a quiet refusal', () => {
    expect(() =>
      selectCandidates(
        [{ finding: { technicianId: 'x' } as unknown as EligibilityFinding, rank: 1 }],
        scope,
      ),
    ).toThrow(TypeError);
    expect(() => selectCandidates([{ finding: eligible(), rank: Number.NaN }], scope)).toThrow(
      TypeError,
    );
  });
});

describe('invariant 6: manual dispatch uses the same eligibility check', () => {
  test('an ELIGIBLE admission is re-checked against a fresh finding', () => {
    expect(() => {
      requireDispatchEligibility({ candidate: candidate(), finding: eligible(), now: NOW });
    }).not.toThrow();
    expect(
      codeOf(() => {
        requireDispatchEligibility({ candidate: candidate(), finding: ineligible(), now: NOW });
      }).code,
    ).toBe('FULFILLMENT_NOT_ELIGIBLE');
    expect(
      codeOf(() => {
        requireDispatchEligibility({ candidate: candidate(), finding: null, now: NOW });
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
          requireDispatchEligibility({
            candidate: overridden,
            finding: eligible(),
            override,
            now: NOW,
          });
        }).code,
      ).toBe('FULFILLMENT_OVERRIDE_NOT_AUTHORIZED');
    }
  });
});
