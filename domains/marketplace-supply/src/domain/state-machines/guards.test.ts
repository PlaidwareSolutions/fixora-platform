import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  CONTRACTOR,
  OTHER_CONTRACTOR,
  REVIEWER,
  TECHNICIAN_ID,
  USER,
  satisfiedFor,
} from './fixtures.test-support.js';
import { type StepGate, requireIndependentDecider, requireSatisfiedGate } from './guards.js';

const codeOf = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
};

const subject = { contractorId: CONTRACTOR, technicianUserId: USER };
const expected = { step: 'confirmIdentity', technicianId: TECHNICIAN_ID };
const satisfied = satisfiedFor('confirmIdentity');

describe('G-2: the step gate', () => {
  test('only a well-formed SATISFIED gate passes', () => {
    expect(requireSatisfiedGate(satisfied, expected)).toBe(satisfied);
  });

  test('NOT_SATISFIED is a plain refusal with the policy reason codes', () => {
    try {
      requireSatisfiedGate(
        { ...satisfied, decision: 'NOT_SATISFIED', reasonCodes: ['FIXTURE'] },
        expected,
      );
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'SUPPLY_STEP_GATE_NOT_SATISFIED',
        details: { reason_codes: ['FIXTURE'] },
      });
    }
  });

  test.each<[string, StepGate | null | undefined]>([
    ['no gate', null],
    ['undefined', undefined],
    ['undetermined', { ...satisfied, decision: 'UNDETERMINED' }],
    ['unknown decision', { ...satisfied, decision: 'MAYBE' as never }],
    ['no policy name', { ...satisfied, policyName: ' ' }],
    ['bad version', { ...satisfied, policyVersion: 0 }],
    ['bad reason code', { ...satisfied, reasonCodes: ['lower'] }],
    ['a gate of another step', satisfiedFor('completeTraining')],
    ['a gate of another technician', satisfiedFor('confirmIdentity', USER)],
  ])('%s is ambiguity: it goes to a person', (_name, gate) => {
    try {
      requireSatisfiedGate(gate, expected);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'SUPPLY_STEP_GATE_UNDETERMINED',
        details: { ops_review: true },
      });
    }
  });
});

describe('G-3: the independent decider (invariant 4)', () => {
  test('someone outside the contractor passes, even if they act for another', () => {
    expect(() => {
      requireIndependentDecider(
        { userId: REVIEWER, contractorIds: [OTHER_CONTRACTOR] },
        subject,
        'op',
      );
    }).not.toThrow();
  });

  test('anyone acting for the contractor is refused, whatever their role is called', () => {
    expect(
      codeOf(() => {
        requireIndependentDecider(
          { userId: REVIEWER, contractorIds: [OTHER_CONTRACTOR, CONTRACTOR] },
          subject,
          'op',
        );
      }),
    ).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
  });

  test('the technician is refused even with an empty scope', () => {
    expect(
      codeOf(() => {
        requireIndependentDecider({ userId: USER, contractorIds: [] }, subject, 'op');
      }),
    ).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
  });

  test('an unknown or malformed scope fails closed', () => {
    for (const contractorIds of [null, ['not-a-uuid']]) {
      expect(
        codeOf(() => {
          requireIndependentDecider({ userId: REVIEWER, contractorIds }, subject, 'op');
        }),
      ).toBe('SUPPLY_DECIDER_SCOPE_UNKNOWN');
    }
  });
});
