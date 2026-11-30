import { describe, expect, test } from 'vitest';

import { PROPOSER, SECOND, T1, TEST_KINDS, action, kindFor } from './fixtures.test-support.js';
import { authorizeAction } from './manual-action-machine.js';
import {
  DUTIES,
  type Duty,
  FRESH_SIGN_IN_DUTIES,
  MONEY_SECOND_PERSON_AMOUNT,
  SECOND_PERSON_DUTIES,
  checkAuthorizationDuty,
} from './separation-of-duties.js';

/**
 * OD-W8-04 B (founder round 23, 2026-11-27), FIX-OPS-003 plan D-7 and D-8, over every duty, both
 * people, with and without a reason, with and without a recent sign-in, directly and through
 * `authorizeAction` (so no path to AUTHORIZED skips the check).
 */

/** A basis (`SECOND_PERSON`, `ONE_PERSON_WITH_REASON`) or a refusal code. */
type Outcome = string;

function outcome(
  duty: Duty,
  authorizer: string,
  reasonCode: string,
  signedInRecently: boolean,
): Outcome {
  try {
    return checkAuthorizationDuty({
      duty,
      proposedByUserId: PROPOSER,
      authorizerUserId: authorizer,
      reasonCode,
      signedInRecently,
    });
  } catch (error) {
    return (error as { code: string }).code;
  }
}

function throughMachine(
  duty: Duty,
  authorizer: string,
  reasonCode: string,
  signedInRecently: boolean,
): Outcome {
  try {
    const step = authorizeAction(
      action('PROPOSED', { actionKind: kindFor(duty).kind, reasonCode }),
      { authorizerUserId: authorizer, at: T1, signedInRecently, caseState: 'ASSIGNED' },
      TEST_KINDS,
    );
    return step.transition.basis ?? 'none';
  } catch (error) {
    return (error as { code: string }).code;
  }
}

const SECOND_PERSON_REQUIRED = 'OPERATIONS_SECOND_PERSON_REQUIRED';
const FRESH = 'OPERATIONS_FRESH_SIGN_IN_REQUIRED';
const MONEY = 'OPERATIONS_MONEY_AMOUNT_UNNAMED';
const REASON = 'OPERATIONS_MANUAL_ACTION_REASON_REQUIRED';

/** [duty, authorizer, signed in recently] -> outcome, with a recorded reason. Literal. */
const TABLE: [Duty, 'proposer' | 'second', boolean, Outcome][] = [
  ['POLICY_VERSION_APPROVAL', 'proposer', true, SECOND_PERSON_REQUIRED],
  ['POLICY_VERSION_APPROVAL', 'proposer', false, SECOND_PERSON_REQUIRED],
  ['POLICY_VERSION_APPROVAL', 'second', true, 'SECOND_PERSON'],
  ['POLICY_VERSION_APPROVAL', 'second', false, 'SECOND_PERSON'],
  ['STAFF_ROLE_CHANGE', 'proposer', true, SECOND_PERSON_REQUIRED],
  ['STAFF_ROLE_CHANGE', 'proposer', false, SECOND_PERSON_REQUIRED],
  ['STAFF_ROLE_CHANGE', 'second', true, 'SECOND_PERSON'],
  ['STAFF_ROLE_CHANGE', 'second', false, 'SECOND_PERSON'],
  ['ACCOUNT_CLOSURE', 'proposer', true, 'ONE_PERSON_WITH_REASON'],
  ['ACCOUNT_CLOSURE', 'proposer', false, FRESH],
  ['ACCOUNT_CLOSURE', 'second', true, 'ONE_PERSON_WITH_REASON'],
  ['ACCOUNT_CLOSURE', 'second', false, FRESH],
  ['ELIGIBILITY_OVERRIDE', 'proposer', true, 'ONE_PERSON_WITH_REASON'],
  ['ELIGIBILITY_OVERRIDE', 'proposer', false, FRESH],
  ['ELIGIBILITY_OVERRIDE', 'second', true, 'ONE_PERSON_WITH_REASON'],
  ['ELIGIBILITY_OVERRIDE', 'second', false, FRESH],
  ['MONEY', 'proposer', true, MONEY],
  ['MONEY', 'proposer', false, MONEY],
  ['MONEY', 'second', true, MONEY],
  ['MONEY', 'second', false, MONEY],
  ['STANDARD', 'proposer', true, 'ONE_PERSON_WITH_REASON'],
  ['STANDARD', 'proposer', false, 'ONE_PERSON_WITH_REASON'],
  ['STANDARD', 'second', true, 'ONE_PERSON_WITH_REASON'],
  ['STANDARD', 'second', false, 'ONE_PERSON_WITH_REASON'],
];

describe('OD-W8-04 B: who may authorize what who proposed', () => {
  test('the founder lists exactly policy version approval and staff role changes for a second person', () => {
    expect([...SECOND_PERSON_DUTIES].sort()).toEqual([
      'POLICY_VERSION_APPROVAL',
      'STAFF_ROLE_CHANGE',
    ]);
    expect([...FRESH_SIGN_IN_DUTIES].sort()).toEqual(['ACCOUNT_CLOSURE', 'ELIGIBILITY_OVERRIDE']);
    expect(
      TABLE.map(([d]) => d)
        .filter((d, i, all) => all.indexOf(d) === i)
        .sort(),
    ).toEqual([...DUTIES].sort());
  });

  test.each(TABLE)(
    '%s authorized by the %s (recent sign-in %s): %s',
    (duty, who, fresh, expected) => {
      const authorizer = who === 'proposer' ? PROPOSER : SECOND;
      expect(outcome(duty, authorizer, 'TEST_REASON', fresh)).toBe(expected);
      expect(throughMachine(duty, authorizer, 'TEST_REASON', fresh)).toBe(expected);
    },
  );

  test.each(DUTIES.map((d) => [d]))('%s without a recorded reason is refused', (duty) => {
    for (const reason of ['', 'no reason', '   ']) {
      expect(outcome(duty, SECOND, reason, true)).toBe(REASON);
    }
  });

  test('the proposer is refused for every kind on the list, through the machine, and nothing else decides it', () => {
    for (const duty of SECOND_PERSON_DUTIES) {
      expect(throughMachine(duty, PROPOSER, 'TEST_REASON', true)).toBe(SECOND_PERSON_REQUIRED);
    }
    for (const duty of DUTIES.filter((d) => !SECOND_PERSON_DUTIES.includes(d) && d !== 'MONEY')) {
      expect(throughMachine(duty, PROPOSER, 'TEST_REASON', true)).toBe('ONE_PERSON_WITH_REASON');
    }
  });

  test('D-8: money has an empty amount slot and no second-person rule: the same refusal for both people', () => {
    expect(MONEY_SECOND_PERSON_AMOUNT).toBeNull();
    expect(outcome('MONEY', PROPOSER, 'TEST_REASON', true)).toBe(
      outcome('MONEY', SECOND, 'TEST_REASON', true),
    );
    expect(outcome('MONEY', SECOND, 'TEST_REASON', true)).not.toBe(SECOND_PERSON_REQUIRED);
  });

  test('N1: a recent sign-in counts only as an exact true ("false", 1, "true" and undefined refuse)', () => {
    for (const duty of FRESH_SIGN_IN_DUTIES) {
      for (const notTrue of ['false', 1, 'true', undefined, null]) {
        expect(
          outcome(duty, SECOND, 'TEST_REASON', notTrue as unknown as boolean),
          String(notTrue),
        ).toBe(FRESH);
        expect(
          throughMachine(duty, SECOND, 'TEST_REASON', notTrue as unknown as boolean),
          String(notTrue),
        ).toBe(FRESH);
      }
    }
  });

  test('a malformed duty or person is a programming error', () => {
    expect(() =>
      checkAuthorizationDuty({
        duty: 'EVERYTHING' as Duty,
        proposedByUserId: PROPOSER,
        authorizerUserId: SECOND,
        reasonCode: 'TEST_REASON',
        signedInRecently: true,
      }),
    ).toThrow(TypeError);
    expect(() =>
      checkAuthorizationDuty({
        duty: 'STANDARD',
        proposedByUserId: 'someone',
        authorizerUserId: SECOND,
        reasonCode: 'TEST_REASON',
        signedInRecently: true,
      }),
    ).toThrow(TypeError);
  });
});
