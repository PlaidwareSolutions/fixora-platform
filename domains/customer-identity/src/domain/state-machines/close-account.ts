import { closeUserAccount } from './account.js';
import type { TransitionResult } from './transition.js';
import { changed } from './transition.js';
import {
  type ActiveMember,
  choosePromotion,
  promoteMember,
} from '../aggregates/household-invariants.js';
import type { User } from '../aggregates/user-account.js';

/**
 * `CloseAccount` with ADR-0012 R20 (FIX-ID-003 D4): the account moves to `CLOSED`, every active
 * membership of the user ends, and in each household where the user is the last active owner and
 * another active member remains, the earliest remaining member is promoted to `owner`. With no
 * other member the household is left without members. Closure erases nothing (ADR-0011, "Account
 * closure"). Persisted in one transaction, promotion before the end in each household, households
 * in id order.
 */

export interface HouseholdForClosure {
  readonly householdId: string;
  /** The household's active members, the closing user included. */
  readonly members: readonly ActiveMember[];
}

export interface Promotion {
  readonly householdId: string;
  readonly memberId: string;
  readonly userId: string;
}

export interface EndedMembership {
  readonly householdId: string;
  readonly memberId: string;
}

export interface ClosurePlan {
  readonly user: User;
  /** Per household, by household id. */
  readonly promotions: readonly Promotion[];
  readonly endedMemberships: readonly EndedMembership[];
}

export function closeAccount(
  user: User,
  households: readonly HouseholdForClosure[],
): TransitionResult<ClosurePlan> {
  const account = closeUserAccount(user);
  if (account.outcome === 'refused') return account;
  const ordered = [...households].sort((a, b) =>
    a.householdId === b.householdId ? 0 : a.householdId < b.householdId ? -1 : 1,
  );
  const promotions: Promotion[] = [];
  const endedMemberships: EndedMembership[] = [];
  for (const household of ordered) {
    const promoted = choosePromotion(household.members, user.id);
    if (promoted !== undefined) {
      const result = promoteMember(promoted);
      // choosePromotion returns a member only when no owner remains, so the member is a `member`
      if (result.outcome === 'refused')
        throw new Error('closeAccount: the promoted member is already an owner');
      promotions.push(
        Object.freeze({
          householdId: household.householdId,
          memberId: promoted.id,
          userId: promoted.userId,
        }),
      );
    }
    for (const member of household.members) {
      if (member.userId === user.id) {
        endedMemberships.push(
          Object.freeze({ householdId: household.householdId, memberId: member.id }),
        );
      }
    }
  }
  return changed(
    Object.freeze({
      user: account.state,
      promotions: Object.freeze(promotions),
      endedMemberships: Object.freeze(endedMemberships),
    }),
    account.audit.before,
    account.audit.after,
  );
}
