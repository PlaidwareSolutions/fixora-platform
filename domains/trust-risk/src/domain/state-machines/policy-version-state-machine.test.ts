import { describe, expect, test } from 'vitest';

import { POLICY_VERSION_STATES, type PolicyVersionState } from '../aggregates/policy-version.js';
import { appError } from './lifecycle-fixtures.test-support.js';
import {
  POLICY_VERSION_OPERATIONS,
  POLICY_VERSION_TRANSITIONS,
  type PolicyVersionOperation,
  isPolicyVersionOperation,
  isPolicyVersionTransition,
  nextPolicyVersionState,
} from './policy-version-state-machine.js';

const LEGAL: readonly (readonly [
  PolicyVersionState | null,
  PolicyVersionOperation,
  PolicyVersionState,
])[] = [
  [null, 'create', 'DRAFT'],
  ['DRAFT', 'edit', 'DRAFT'],
  ['DRAFT', 'validate', 'VALIDATED'],
  ['VALIDATED', 'approve', 'APPROVED'],
  ['APPROVED', 'activate', 'ACTIVE'],
  ['ACTIVE', 'retire', 'RETIRED'],
  ['DRAFT', 'abandon', 'RETIRED'],
  ['VALIDATED', 'abandon', 'RETIRED'],
  ['APPROVED', 'abandon', 'RETIRED'],
];

const isLegal = (from: PolicyVersionState, operation: PolicyVersionOperation): boolean =>
  LEGAL.some(([legalFrom, legalOperation]) => legalFrom === from && legalOperation === operation);

const ILLEGAL = POLICY_VERSION_STATES.flatMap((from) =>
  POLICY_VERSION_OPERATIONS.filter((operation) => !isLegal(from, operation)).map(
    (operation) => [from, operation] as const,
  ),
);

describe('AC-01 (PE-12): the PolicyVersion state machine', () => {
  test('the operations are the seven of PE-12 and the table is exactly the legal transitions, frozen', () => {
    expect(POLICY_VERSION_OPERATIONS).toEqual([
      'create',
      'edit',
      'validate',
      'approve',
      'activate',
      'retire',
      'abandon',
    ]);
    expect(
      POLICY_VERSION_TRANSITIONS.map(({ from, operation, to }) => [from, operation, to]),
    ).toEqual(LEGAL);
    expect(Object.isFrozen(POLICY_VERSION_TRANSITIONS)).toBe(true);
    for (const transition of POLICY_VERSION_TRANSITIONS)
      expect(Object.isFrozen(transition)).toBe(true);
    for (const value of ['Create', 'reactivate', 'rollback', '', undefined])
      expect(isPolicyVersionOperation(value)).toBe(false);
  });

  test.each(LEGAL)('%s -%s-> %s is legal', (from, operation, to) => {
    expect(isPolicyVersionTransition(from, operation)).toBe(true);
    expect(nextPolicyVersionState(from, operation)).toBe(to);
  });

  test('the complement of the 5 states x 7 operations holds 27 illegal pairs', () => {
    expect(POLICY_VERSION_STATES.length * POLICY_VERSION_OPERATIONS.length).toBe(35);
    expect(ILLEGAL).toHaveLength(27);
  });

  test.each(ILLEGAL)(
    '%s -%s-> is POLICY_VERSION_TRANSITION_INVALID with { from, operation }',
    (from, operation) => {
      expect(isPolicyVersionTransition(from, operation)).toBe(false);
      const error = appError(() => nextPolicyVersionState(from, operation));
      expect(error.code).toBe('POLICY_VERSION_TRANSITION_INVALID');
      expect(error.status).toBe(409);
      expect(error.details).toEqual({ from, operation });
    },
  );

  test('the named illegal moves are refused: ACTIVE -> APPROVED, RETIRED -> ACTIVE, DRAFT -> ACTIVE', () => {
    // there is no operation leading back to APPROVED from ACTIVE: approve and activate are both refused
    for (const operation of ['approve', 'activate'] as const)
      expect(isPolicyVersionTransition('ACTIVE', operation)).toBe(false);
    expect(isPolicyVersionTransition('RETIRED', 'activate')).toBe(false);
    expect(isPolicyVersionTransition('DRAFT', 'activate')).toBe(false);
    // RETIRED is terminal: no operation leaves it
    expect(
      POLICY_VERSION_OPERATIONS.filter((operation) =>
        isPolicyVersionTransition('RETIRED', operation),
      ),
    ).toEqual([]);
    // nothing ever returns to DRAFT except the DRAFT edit
    expect(
      POLICY_VERSION_TRANSITIONS.filter(({ to }) => to === 'DRAFT').map(({ from }) => from),
    ).toEqual([null, 'DRAFT']);
    // ACTIVE is reached only from APPROVED, so an ACTIVE version always carries an approval
    expect(
      POLICY_VERSION_TRANSITIONS.filter(({ to }) => to === 'ACTIVE').map(({ from }) => from),
    ).toEqual(['APPROVED']);
  });

  test('with no version only create applies; an unknown state or operation is a TypeError', () => {
    for (const operation of POLICY_VERSION_OPERATIONS.filter(
      (operation) => operation !== 'create',
    )) {
      expect(isPolicyVersionTransition(null, operation)).toBe(false);
      expect(() => nextPolicyVersionState(null, operation)).toThrow(TypeError);
    }
    expect(() => nextPolicyVersionState('PENDING' as PolicyVersionState, 'validate')).toThrow(
      TypeError,
    );
    expect(() => nextPolicyVersionState('DRAFT', 'publish' as PolicyVersionOperation)).toThrow(
      TypeError,
    );
  });
});
