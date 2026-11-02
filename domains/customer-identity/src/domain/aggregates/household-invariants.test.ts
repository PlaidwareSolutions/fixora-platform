import { describe, expect, test } from 'vitest';

import {
  type ActiveMember,
  assertNotActiveMember,
  assertOwnerRemains,
  choosePromotion,
  promoteMember,
  promotionOrder,
} from './household-invariants.js';
import type { HouseholdRole } from './household.js';

/** FIX-ID-003 AC-08, AC-12 and AC-14: the ADR-0012 R20 guards and the promotion rule (D3, D4). */

const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const member = (
  n: number,
  role: HouseholdRole,
  startedAtMicros: bigint,
  userN = 100 + n,
): ActiveMember => ({ id: id(n), userId: id(userN), householdRole: role, startedAtMicros });

describe('FIX-ID-003 household-role invariants', () => {
  const owner = member(1, 'owner', 10n);
  const second = member(2, 'member', 20n);

  test('AC-12: a second owner is allowed; the last owner is never ended or demoted while members remain', () => {
    const twoOwners = [owner, member(3, 'owner', 30n), second];
    expect(assertOwnerRemains(twoOwners, { kind: 'end', memberId: owner.id })).toBeUndefined();
    expect(assertOwnerRemains(twoOwners, { kind: 'demote', memberId: owner.id })).toBeUndefined();
    for (const kind of ['end', 'demote'] as const) {
      const refused = assertOwnerRemains([owner, second], { kind, memberId: owner.id });
      expect(refused?.error.code).toBe('IDENTITY_HOUSEHOLD_OWNER_REQUIRED');
    }
    // a lone owner may leave (the household is left without members); a member may always leave
    expect(assertOwnerRemains([owner], { kind: 'end', memberId: owner.id })).toBeUndefined();
    expect(
      assertOwnerRemains([owner, second], { kind: 'end', memberId: second.id }),
    ).toBeUndefined();
  });

  test('AC-08: acceptance needs an active owner, members or not, and a user who is not already a member', () => {
    expect(assertOwnerRemains([owner], { kind: 'accept' })).toBeUndefined();
    expect(assertOwnerRemains([], { kind: 'accept' })?.error.code).toBe(
      'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
    );
    expect(assertOwnerRemains([second], { kind: 'accept' })?.error.code).toBe(
      'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
    );
    expect(assertNotActiveMember([owner, second], second.userId)?.error.code).toBe(
      'IDENTITY_ALREADY_MEMBER',
    );
    expect(assertNotActiveMember([owner, second], id(999))).toBeUndefined();
  });

  test('the household role machine: member -> owner only', () => {
    const promoted = promoteMember(second);
    expect(promoted.outcome === 'changed' && promoted.state.householdRole).toBe('owner');
    const repeat = promoteMember(owner);
    expect(repeat.outcome === 'refused' && [repeat.error.details, repeat.alreadyInState]).toEqual([
      { machine: 'household_role', operation: 'PromoteMember', current_state: 'owner' },
      true,
    ]);
    expect(() => promoteMember({ ...second, householdRole: 'admin' as HouseholdRole })).toThrow(
      /unknown state/,
    );
  });

  test('AC-12: the last owner leaving promotes the earliest remaining member, ties by lowest id', () => {
    expect(choosePromotion([owner, second], owner.userId)).toBe(second);
    const tieLow = member(4, 'member', 20n);
    const tieHigh = member(9, 'member', 20n);
    expect(choosePromotion([owner, tieHigh, tieLow], owner.userId)).toBe(tieLow);
    // the earlier start wins over a lower id
    const early = member(12, 'member', 15n);
    expect(choosePromotion([owner, tieLow, early], owner.userId)).toBe(early);
    // no promotion: another owner remains, the closer is not an owner, or nobody remains
    expect(choosePromotion([owner, member(5, 'owner', 50n), second], owner.userId)).toBeUndefined();
    expect(choosePromotion([owner, second], second.userId)).toBeUndefined();
    expect(choosePromotion([owner], owner.userId)).toBeUndefined();
  });

  test('AC-14: promotion is deterministic over 1,000 seeded households with forced ties and shuffled order', () => {
    // a small seeded generator (mulberry32): no new dependency, the same cases every run
    let seed = 0x5eed1234;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (max: number): number => Math.floor(random() * max);
    const hex = (): string =>
      Array.from({ length: 32 }, () => int(16).toString(16))
        .join('')
        .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    for (let round = 0; round < 1000; round += 1) {
      const size = 2 + int(6);
      const base = 1_700_000_000_000_000n + BigInt(int(1_000_000));
      const members: ActiveMember[] = Array.from({ length: size }, (_, index) => ({
        id: hex(),
        userId: hex(),
        householdRole: index === 0 ? 'owner' : 'member',
        // a narrow range forces ties; sub-millisecond differences included
        startedAtMicros: base + BigInt(int(4)),
      }));
      const closer = members[0];
      if (closer === undefined) throw new Error('no closer');
      const reference = members
        .filter((candidate) => candidate.userId !== closer.userId)
        .sort(promotionOrder)[0];
      const shuffled = [...members].sort(() => random() - 0.5);
      expect(choosePromotion(members, closer.userId)).toBe(reference);
      expect(choosePromotion(shuffled, closer.userId)).toBe(reference);
    }
  });
});
