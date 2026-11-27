import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  ACCOUNT_OPERATIONS,
  ACCOUNT_TRANSITIONS,
  ACTOR_OPERATIONS,
  MAX_REASON_LENGTH,
  SUBJECT_OPERATIONS,
  accountMayAct,
  closeUserAccount,
  reinstateUser,
  subjectAccountAllows,
  suspendUser,
  transitionAccount,
  verifyUser,
} from './account.js';
import { USER_STATUSES, type User, type UserStatus } from '../aggregates/user-account.js';

/**
 * FIX-ID-003 AC-01, AC-02, AC-06 and AC-13 for the Account machine and the invariant 5 guards.
 * The D1 table is spelled out here independently of `ACCOUNT_TRANSITIONS`, so the module and its
 * test cannot drift together.
 */

const D1: Readonly<Record<string, readonly [readonly UserStatus[], UserStatus]>> = {
  VerifyUser: [['PENDING_VERIFICATION'], 'ACTIVE'],
  SuspendUser: [['ACTIVE'], 'SUSPENDED'],
  ReinstateUser: [['SUSPENDED'], 'ACTIVE'],
  CloseAccount: [['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED'], 'CLOSED'],
};

const userAt = (status: UserStatus): User =>
  Object.freeze({
    id: '00000000-0000-4000-8000-000000000001',
    status,
    statusChangedAt: new Date(0),
    erasedAt: null,
    version: 3,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });

const REASON = 'Identity confirmed by support';

const run = (status: UserStatus, operation: (typeof ACCOUNT_OPERATIONS)[number]) =>
  operation === 'ReinstateUser'
    ? reinstateUser(userAt(status), { reason: REASON })
    : transitionAccount(userAt(status), operation);

describe('FIX-ID-003 Account state machine', () => {
  test('the module table is the requirement table, with one named function per transition', () => {
    expect(Object.keys(ACCOUNT_TRANSITIONS)).toEqual(Object.keys(D1));
    for (const [operation, [from, to]] of Object.entries(D1)) {
      const rule = ACCOUNT_TRANSITIONS[operation as keyof typeof ACCOUNT_TRANSITIONS];
      expect([rule.from, rule.to]).toEqual([from, to]);
    }
    expect(verifyUser(userAt('PENDING_VERIFICATION')).outcome).toBe('changed');
    expect(suspendUser(userAt('ACTIVE')).outcome).toBe('changed');
    expect(closeUserAccount(userAt('SUSPENDED')).outcome).toBe('changed');
  });

  const cases = ACCOUNT_OPERATIONS.flatMap((operation) =>
    USER_STATUSES.map((status) => ({ operation, status })),
  );

  test.each(cases)('AC-01/AC-13: $operation from $status', ({ operation, status }) => {
    const [from, to] = D1[operation] ?? [[], 'CLOSED'];
    const result = run(status, operation);
    if (from.includes(status)) {
      expect(result.outcome).toBe('changed');
      if (result.outcome !== 'changed') return;
      expect(result.state.status).toBe(to);
      // same id and version: the repository saves at the version read
      expect([result.state.id, result.state.version]).toEqual([userAt(status).id, 3]);
      expect(result.audit).toEqual({
        before: { user_id: userAt(status).id, status },
        after: { user_id: userAt(status).id, status: to },
      });
    } else {
      expect(result.outcome).toBe('refused');
      if (result.outcome !== 'refused') return;
      expect(result.error.code).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
      expect(result.error.details).toEqual({
        machine: 'account',
        operation,
        current_state: status,
      });
      expect(result.alreadyInState).toBe(status === to);
    }
  });

  test('AC-02: CLOSED is terminal; every account operation from it is refused', () => {
    for (const operation of ACCOUNT_OPERATIONS) {
      expect(run('CLOSED', operation).outcome).toBe('refused');
    }
  });

  test('AC-13: ReinstateUser requires a reason: blank, too long or with a control character is refused', () => {
    for (const reason of ['', '   ', 'x'.repeat(MAX_REASON_LENGTH + 1), 'line\nbreak', 'tab\t']) {
      const result = reinstateUser(userAt('SUSPENDED'), { reason });
      expect(result.outcome).toBe('refused');
      if (result.outcome === 'refused') {
        expect(result.error.code).toBe('IDENTITY_REASON_REQUIRED');
        expect(result.error.details).toBeUndefined();
      }
    }
    expect(
      reinstateUser(userAt('SUSPENDED'), { reason: 'x'.repeat(MAX_REASON_LENGTH) }).outcome,
    ).toBe('changed');
    // from any other state the transition refusal comes first, whatever the reason
    const refused = reinstateUser(userAt('ACTIVE'), { reason: '' });
    expect(refused.outcome === 'refused' && refused.error.code).toBe(
      'IDENTITY_TRANSITION_NOT_ALLOWED',
    );
  });

  test('a status outside the closed set fails closed with IDENTITY_STATE_INVALID', () => {
    const unknown = { ...userAt('ACTIVE'), status: 'DELETED' } as unknown as User;
    let thrown: unknown;
    try {
      transitionAccount(unknown, 'SuspendUser');
    } catch (error) {
      thrown = error;
    }
    expect(isAppError(thrown) && thrown.code).toBe('IDENTITY_STATE_INVALID');
    expect(() => accountMayAct('DELETED' as UserStatus, 'GrantConsent', true)).toThrow(
      /unknown state/,
    );
  });
});

describe('FIX-ID-003 invariant 5 guards', () => {
  const allowedFor: Readonly<Record<UserStatus, readonly string[]>> = {
    ACTIVE: ACTOR_OPERATIONS,
    PENDING_VERIFICATION: ['AcceptTerms', 'GrantConsent', 'WithdrawConsent', 'CloseAccount'],
    SUSPENDED: ['CloseAccount', 'WithdrawConsent'],
    CLOSED: [],
  };

  test.each(USER_STATUSES)(
    'AC-06: the actor rule for a %s account on its own account',
    (status) => {
      for (const operation of ACTOR_OPERATIONS) {
        const refused = accountMayAct(status, operation, true);
        if (allowedFor[status].includes(operation)) {
          expect(refused).toBeUndefined();
        } else {
          expect(refused?.error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
          expect(refused?.error.details).toEqual({ operation, account_status: status });
          expect(refused?.alreadyInState).toBe(false);
        }
      }
    },
  );

  test.each(USER_STATUSES)(
    'invariant 5: the restricted exceptions of a %s account never reach another account',
    (status) => {
      for (const operation of ACTOR_OPERATIONS) {
        const refused = accountMayAct(status, operation, false);
        if (status === 'ACTIVE') {
          expect(refused).toBeUndefined();
        } else {
          expect(refused?.error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
          expect(refused?.error.details).toEqual({ operation, account_status: status });
        }
      }
    },
  );

  test('the own-account flag is required to be a boolean', () => {
    expect(() =>
      accountMayAct('SUSPENDED', 'CloseAccount', undefined as unknown as boolean),
    ).toThrow(TypeError);
  });

  test('AC-02/AC-06: the subject rule restricts only a CLOSED subject, and only granting operations', () => {
    const granting = [
      'AssignRole',
      'GrantPropertyAccess',
      'AddMembership',
      'PromoteMember',
      'GrantConsent',
      'AcceptTerms',
      'EnableCommunicationPreference',
      'VerifyContactAddress',
    ];
    expect([...SUBJECT_OPERATIONS].sort()).toEqual(
      [
        ...granting,
        'RevokeRole',
        'RevokePropertyAccess',
        'EndMembership',
        'WithdrawConsent',
        'DisableCommunicationPreference',
      ].sort(),
    );
    for (const status of USER_STATUSES) {
      for (const operation of SUBJECT_OPERATIONS) {
        const refused = subjectAccountAllows(status, operation);
        if (status === 'CLOSED' && granting.includes(operation)) {
          expect(refused?.error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
        } else {
          expect(refused).toBeUndefined();
        }
      }
    }
  });

  test('an unknown operation is a programming error', () => {
    expect(() => accountMayAct('ACTIVE', 'DeleteEverything' as 'AcceptTerms', true)).toThrow(
      TypeError,
    );
    expect(() => subjectAccountAllows('ACTIVE', 'Steal' as 'AssignRole')).toThrow(TypeError);
  });
});
