import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { isAppError } from '@fixora/platform-errors';

import {
  ELIGIBILITY_CHECK_PASSED,
  NEW_ONBOARDING_STATUSES,
  requireIndependentOverrider,
  requireReinstatable,
} from './override-rules.js';

/*
 * FIX-RISK-012 D-7 (never a contractor for themselves) and D-8 (OD-SUP-003-02), as pure rules: every
 * input is a parameter, so each refusal is shown without a database.
 */

const codeOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? error.code : 'NOT_APP_ERROR';
  }
  return undefined;
};

const ACTOR = randomUUID();
const CONTRACTOR = randomUUID();
const TECHNICIAN = randomUUID();
const subject = { type: 'technician', id: TECHNICIAN };
const scope = (change: Record<string, unknown> = {}) => ({
  subject,
  contractorId: CONTRACTOR,
  actorContractorIds: [randomUUID()],
  subjectUserId: randomUUID(),
  actorIsTechnicianOfContractor: false,
  ...change,
});

describe('requireIndependentOverrider (D-7)', () => {
  test('an independent person passes and the scope is returned lower-cased and frozen', () => {
    const checked = requireIndependentOverrider(
      ACTOR,
      scope({ contractorId: CONTRACTOR.toUpperCase() }),
      subject,
    );
    expect(checked.contractorId).toBe(CONTRACTOR);
    expect(Object.isFrozen(checked)).toBe(true);
    expect(Object.isFrozen(checked.actorContractorIds)).toBe(true);
  });

  test('a person with no technician user passes (an invited technician has none)', () => {
    expect(() =>
      requireIndependentOverrider(ACTOR, scope({ subjectUserId: null }), subject),
    ).not.toThrow();
  });

  test('a member of the contractor concerned is refused, in any case of its id', () => {
    for (const ids of [[CONTRACTOR], [randomUUID(), CONTRACTOR.toUpperCase()]]) {
      expect(
        codeOf(() =>
          requireIndependentOverrider(ACTOR, scope({ actorContractorIds: ids }), subject),
        ),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    }
  });

  test('SEC-1: another technician of the contractor is refused with no membership at all', () => {
    expect(
      codeOf(() =>
        requireIndependentOverrider(
          ACTOR,
          scope({ actorIsTechnicianOfContractor: true, actorContractorIds: [] }),
          subject,
        ),
      ),
    ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    const own = { type: 'contractor', id: CONTRACTOR };
    expect(
      codeOf(() =>
        requireIndependentOverrider(
          ACTOR,
          scope({ subject: own, subjectUserId: null, actorIsTechnicianOfContractor: true }),
          own,
        ),
      ),
    ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
  });

  test('the technician concerned is refused, in any case of their id', () => {
    for (const id of [ACTOR, ACTOR.toUpperCase()]) {
      expect(
        codeOf(() => requireIndependentOverrider(ACTOR, scope({ subjectUserId: id }), subject)),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    }
  });

  test('a contractor subject is the contractor concerned: its members are refused, others pass', () => {
    const own = { type: 'contractor', id: CONTRACTOR };
    const base = scope({ subject: own, subjectUserId: null });
    expect(codeOf(() => requireIndependentOverrider(ACTOR, base, own))).toBeUndefined();
    expect(
      codeOf(() =>
        requireIndependentOverrider(ACTOR, { ...base, actorContractorIds: [CONTRACTOR] }, own),
      ),
    ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    expect(
      codeOf(() =>
        requireIndependentOverrider(ACTOR, { ...base, contractorId: randomUUID() }, own),
      ),
    ).toBe('OVERRIDE_SCOPE_UNKNOWN');
  });

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'scope'],
    ['an array', []],
    ['no subject', scope({ subject: undefined })],
    ['an unknown subject type', scope({ subject: { type: 'homeowner', id: TECHNICIAN } })],
    ['another subject id', scope({ subject: { type: 'technician', id: randomUUID() } })],
    ['another subject type', scope({ subject: { type: 'contractor', id: TECHNICIAN } })],
    ['no contractor', scope({ contractorId: undefined })],
    ['a malformed contractor', scope({ contractorId: 'x' })],
    ['an unread membership list', scope({ actorContractorIds: null })],
    ['a missing membership list', scope({ actorContractorIds: undefined })],
    ['a malformed membership', scope({ actorContractorIds: ['x'] })],
    ['a malformed subject user', scope({ subjectUserId: 'x' })],
    ['a missing subject user', scope({ subjectUserId: undefined })],
    ['an unread colleague test', scope({ actorIsTechnicianOfContractor: undefined })],
    ['a non-boolean colleague test', scope({ actorIsTechnicianOfContractor: 'no' })],
  ])('%s fails closed as OVERRIDE_SCOPE_UNKNOWN', (_name, value) => {
    expect(codeOf(() => requireIndependentOverrider(ACTOR, value, subject))).toBe(
      'OVERRIDE_SCOPE_UNKNOWN',
    );
  });

  test('the refusal details never carry an id', () => {
    try {
      requireIndependentOverrider(ACTOR, scope({ actorContractorIds: null }), subject);
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain(ACTOR);
      expect(JSON.stringify(error)).not.toContain(CONTRACTOR);
    }
  });
});

describe('requireReinstatable (D-8, OD-SUP-003-02)', () => {
  const facts = (change: Record<string, unknown> = {}) => ({
    technicianStatus: 'SUSPENDED',
    eligibilityCheck: ELIGIBILITY_CHECK_PASSED,
    ...change,
  });

  test('a suspended technician who passed the eligibility check is reinstatable', () => {
    expect(requireReinstatable(facts())).toEqual({
      technicianStatus: 'SUSPENDED',
      eligibilityCheck: 'ELIGIBLE',
    });
  });

  test('an inactive or rejected technician starts a new onboarding, whatever the check says', () => {
    for (const status of NEW_ONBOARDING_STATUSES) {
      for (const check of [ELIGIBILITY_CHECK_PASSED, 'NOT_ELIGIBLE', undefined]) {
        expect(
          codeOf(() =>
            requireReinstatable(facts({ technicianStatus: status, eligibilityCheck: check })),
          ),
        ).toBe('OVERRIDE_NEW_ONBOARDING_REQUIRED');
      }
    }
  });

  test.each([
    'ACTIVE',
    'APPROVED',
    'REVIEW',
    'INVITED',
    'suspended',
    'SUSPENDED ',
    7,
    undefined,
    null,
  ])('a technician state of %j is not a suspension', (technicianStatus) => {
    expect(codeOf(() => requireReinstatable(facts({ technicianStatus })))).toBe(
      'OVERRIDE_REINSTATEMENT_STATE_INVALID',
    );
  });

  test.each(['NOT_ELIGIBLE', 'UNKNOWN', 'eligible', 'ELIGIBLE ', true, 1, null, undefined])(
    'an eligibility answer of %j is a failed check',
    (eligibilityCheck) => {
      expect(codeOf(() => requireReinstatable(facts({ eligibilityCheck })))).toBe(
        'OVERRIDE_ELIGIBILITY_CHECK_FAILED',
      );
    },
  );

  test.each([undefined, null, 'SUSPENDED', 5, []])('facts of %j fail closed', (value) => {
    expect(codeOf(() => requireReinstatable(value))).toBe('OVERRIDE_REINSTATEMENT_STATE_INVALID');
  });

  test('an odd status is reported as UNKNOWN, never echoed', () => {
    try {
      requireReinstatable(facts({ technicianStatus: 'drop table; <script>' }));
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain('script');
      expect(JSON.stringify(error)).toContain('UNKNOWN');
    }
  });
});
