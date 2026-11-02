import { describe, expect, test } from 'vitest';

import { closeAccount } from './close-account.js';
import type { ActiveMember } from '../aggregates/household-invariants.js';
import type { User, UserStatus } from '../aggregates/user-account.js';

/** FIX-ID-003 AC-07 and AC-12: the pure CloseAccount plan (D4). */

const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const CLOSER = id(1);
const userAt = (status: UserStatus): User => ({
  id: CLOSER,
  status,
  statusChangedAt: new Date(0),
  erasedAt: null,
  version: 7,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});
const m = (n: number, userId: string, role: 'owner' | 'member', micros: bigint): ActiveMember => ({
  id: id(n),
  userId,
  householdRole: role,
  startedAtMicros: micros,
});

describe('FIX-ID-003 CloseAccount plan', () => {
  test('AC-12: per household, the last owner closing promotes the earliest member and ends the closer only', () => {
    const result = closeAccount(userAt('SUSPENDED'), [
      // listed out of id order: the plan orders households by id
      {
        householdId: id(0x30),
        members: [m(0x31, CLOSER, 'member', 1n), m(0x32, id(2), 'owner', 2n)],
      },
      {
        householdId: id(0x20),
        members: [
          m(0x21, CLOSER, 'owner', 1n),
          m(0x23, id(3), 'member', 5n),
          m(0x22, id(2), 'member', 5n),
        ],
      },
      { householdId: id(0x10), members: [m(0x11, CLOSER, 'owner', 1n)] },
    ]);
    expect(result.outcome).toBe('changed');
    if (result.outcome !== 'changed') return;
    expect(result.state.user).toEqual({ ...userAt('SUSPENDED'), status: 'CLOSED' });
    expect(result.state.promotions).toEqual([
      { householdId: id(0x20), memberId: id(0x22), userId: id(2) },
    ]);
    expect(result.state.endedMemberships).toEqual([
      { householdId: id(0x10), memberId: id(0x11) },
      { householdId: id(0x20), memberId: id(0x21) },
      { householdId: id(0x30), memberId: id(0x31) },
    ]);
    expect(result.audit).toEqual({
      before: { user_id: CLOSER, status: 'SUSPENDED' },
      after: { user_id: CLOSER, status: 'CLOSED' },
    });
  });

  test('AC-02: a CLOSED account cannot close again (alreadyInState), and nothing is planned', () => {
    const result = closeAccount(userAt('CLOSED'), []);
    expect(result.outcome === 'refused' && [result.error.code, result.alreadyInState]).toEqual([
      'IDENTITY_TRANSITION_NOT_ALLOWED',
      true,
    ]);
  });
});
