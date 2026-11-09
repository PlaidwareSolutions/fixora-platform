import { describe, expect, test } from 'vitest';

import {
  type EligibilityInput,
  eligibilityProblems,
  evaluateEligibility,
  isCredentialCurrent,
} from './eligibility.js';
import { EARLIER, LATER, NOW, eligibleInput } from './fixtures.test-support.js';

describe('a current credential (invariant 3, D-6)', () => {
  test('VERIFIED and EXPIRING count before their expiry', () => {
    expect(isCredentialCurrent({ status: 'VERIFIED', expiresAt: LATER }, NOW)).toBe(true);
    expect(isCredentialCurrent({ status: 'EXPIRING', expiresAt: LATER }, NOW)).toBe(true);
  });

  test('a stale VERIFIED past its expiry does not count, at or after the instant', () => {
    expect(isCredentialCurrent({ status: 'VERIFIED', expiresAt: EARLIER }, NOW)).toBe(false);
    expect(isCredentialCurrent({ status: 'VERIFIED', expiresAt: NOW }, NOW)).toBe(false);
    expect(isCredentialCurrent({ status: 'EXPIRING', expiresAt: EARLIER }, NOW)).toBe(false);
  });

  test('no other status counts, and no expiry never counts', () => {
    for (const status of ['SUBMITTED', 'VERIFYING', 'REJECTED', 'EXPIRED'] as const) {
      expect(isCredentialCurrent({ status, expiresAt: LATER }, NOW), status).toBe(false);
    }
    expect(isCredentialCurrent({ status: 'VERIFIED', expiresAt: null }, NOW)).toBe(false);
  });
});

describe('eligibility (invariants 1 and 3)', () => {
  test('all inputs clear and an ACTIVE account: eligible, with the policy named', () => {
    expect(evaluateEligibility('ACTIVE', eligibleInput())).toEqual({
      eligible: true,
      reasons: [],
      policyName: 'supply.fixture-policy',
      policyVersion: 2,
    });
  });

  test('no requirement set is never a pass, even with nothing else wrong', () => {
    const result = evaluateEligibility('ACTIVE', eligibleInput({ requirements: null }));
    expect(result).toMatchObject({ eligible: false, reasons: ['NO_ACTIVE_REQUIREMENTS'] });
  });

  test.each<[string, unknown]>([
    [
      'an empty set',
      { policyName: 'x', policyVersion: 1, requiredCredentialCodes: [], requiredSkillIds: [] },
    ],
    [
      'no policy name',
      { policyName: '', policyVersion: 1, requiredCredentialCodes: ['A'], requiredSkillIds: [] },
    ],
    [
      'a bad version',
      { policyName: 'x', policyVersion: 0, requiredCredentialCodes: ['A'], requiredSkillIds: [] },
    ],
    ...[
      'Fixture_Policy',
      'fixture',
      'supply.Fixture',
      'supply.fixture_policy',
      `a.${'b'.repeat(128)}`,
    ].map((name): [string, unknown] => [
      `a policy name outside the platform grammar (${name.slice(0, 12)})`,
      { policyName: name, policyVersion: 1, requiredCredentialCodes: ['A'], requiredSkillIds: [] },
    ]),
    ['a string', 'all'],
    ['missing lists', { policyName: 'x', policyVersion: 1 }],
  ])('%s of requirements is not a requirement set', (_name, requirements) => {
    const input = eligibleInput({ requirements: requirements as never });
    expect(evaluateEligibility('ACTIVE', input)).toMatchObject({
      eligible: false,
      reasons: ['NO_ACTIVE_REQUIREMENTS'],
    });
  });

  test('an invalid time is a caller fault, even with nothing to compare it with', () => {
    expect(() =>
      eligibilityProblems(eligibleInput({ requirements: null, now: new Date('nonsense') })),
    ).toThrow(TypeError);
  });

  test.each<[string, Partial<EligibilityInput>, string]>([
    ['an unknown block state', { blockState: 'UNKNOWN' }, 'BLOCK_STATE_UNKNOWN'],
    ['a block', { blockState: 'BLOCKED' }, 'ELIGIBILITY_BLOCKED'],
    ['an unknown service area', { serviceArea: 'UNKNOWN' }, 'SERVICE_AREA_UNKNOWN'],
    ['outside the service area', { serviceArea: 'NOT_COVERED' }, 'OUTSIDE_SERVICE_AREA'],
    ['a missing credential', { credentials: [] }, 'CREDENTIAL_NOT_CURRENT'],
    [
      'a stale verified credential',
      { credentials: [{ credentialCode: 'FIXTURE_CODE', status: 'VERIFIED', expiresAt: EARLIER }] },
      'CREDENTIAL_NOT_CURRENT',
    ],
    ['a missing skill', { skillIds: [] }, 'SKILL_MISSING'],
  ])('%s makes the technician not eligible', (_name, fields, reason) => {
    const result = evaluateEligibility('ACTIVE', eligibleInput(fields));
    expect(result.eligible).toBe(false);
    expect(result.reasons).toEqual([reason]);
  });

  test.each<[string, unknown]>([
    ['CLEARED', 'CLEARED'],
    ['undefined', undefined],
    ['null', null],
  ])('a malformed block state (%s) is unknown, not clear', (_name, blockState) => {
    const result = evaluateEligibility('ACTIVE', eligibleInput({ blockState } as never));
    expect(result.eligible).toBe(false);
    expect(result.reasons).toEqual(['BLOCK_STATE_UNKNOWN']);
  });

  test('FIX-RISK-010: the block feed answers an otherwise eligible technician through evaluateEligibility: only CLEAR passes, UNKNOWN and BLOCKED refuse', () => {
    expect(evaluateEligibility('ACTIVE', eligibleInput({ blockState: 'CLEAR' })).eligible).toBe(
      true,
    );
    const unknown = evaluateEligibility('ACTIVE', eligibleInput({ blockState: 'UNKNOWN' }));
    expect(unknown.eligible).toBe(false);
    expect(unknown.reasons).toEqual(['BLOCK_STATE_UNKNOWN']);
    const blocked = evaluateEligibility('ACTIVE', eligibleInput({ blockState: 'BLOCKED' }));
    expect(blocked.eligible).toBe(false);
    expect(blocked.reasons).toEqual(['ELIGIBILITY_BLOCKED']);
  });

  test.each<[string, unknown]>([
    ['CLEARED', 'CLEARED'],
    ['undefined', undefined],
    ['null', null],
  ])('a malformed service area (%s) is unknown, not covered', (_name, serviceArea) => {
    const result = evaluateEligibility('ACTIVE', eligibleInput({ serviceArea } as never));
    expect(result.eligible).toBe(false);
    expect(result.reasons).toEqual(['SERVICE_AREA_UNKNOWN']);
  });

  test('a hole in a required list is refused, not skipped (a sparse array is not "nothing required")', () => {
    const base = eligibleInput().requirements;
    if (base === null) throw new Error('the fixture has requirements');
    const sparse = (fields: object) =>
      evaluateEligibility('ACTIVE', eligibleInput({ requirements: { ...base, ...fields } }));
    const hole = (present: string[] = []): string[] => {
      const list = [...present];
      list.length += 1;
      return list;
    };
    expect(0 in hole()).toBe(false);
    for (const result of [
      sparse({ requiredCredentialCodes: hole() }),
      sparse({ requiredCredentialCodes: hole(['FIXTURE_CODE']) }),
      sparse({ requiredSkillIds: hole() }),
    ]) {
      expect(result.eligible).toBe(false);
      expect(result.reasons).toEqual(['NO_ACTIVE_REQUIREMENTS']);
    }
  });

  test('one current copy of a credential is enough; an expired copy beside it does not hurt', () => {
    const credentials = [
      { credentialCode: 'FIXTURE_CODE', status: 'EXPIRED', expiresAt: EARLIER },
      { credentialCode: 'FIXTURE_CODE', status: 'VERIFIED', expiresAt: LATER },
    ] as const;
    expect(evaluateEligibility('ACTIVE', eligibleInput({ credentials })).eligible).toBe(true);
  });

  test('a technician who is not ACTIVE is not eligible, in every other status', () => {
    for (const status of ['APPROVED', 'SUSPENDED', 'INACTIVE', 'REVIEW'] as const) {
      expect(evaluateEligibility(status, eligibleInput()).reasons, status).toEqual([
        'TECHNICIAN_NOT_ACTIVE',
      ]);
    }
  });

  test('the problems leave the account status out, for activation', () => {
    expect(eligibilityProblems(eligibleInput())).toEqual([]);
  });
});
