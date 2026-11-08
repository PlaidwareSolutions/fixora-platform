import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type { LockedUser, User } from '../../domain/aggregates/user-account.js';
import {
  type AccountOperation,
  type IdentityActor,
  reinstateUser,
  transitionAccount,
} from '../../domain/state-machines/account.js';
import { type ClosurePlan, closeAccount } from '../../domain/state-machines/close-account.js';
import type { TransitionResult } from '../../domain/state-machines/transition.js';
import { changed } from '../../domain/state-machines/transition.js';
import { householdRepository } from './household-repository.js';
import {
  type ClosedUserOrganizationEffects,
  endOrganizationEffectsOfClosedUser,
} from './organization-transitions.js';
import { assertUuid } from './sql.js';
import {
  actorRefusal,
  assertActor,
  assertExpectedVersion,
  involvedUsers,
  lockUsersForChange,
  lockUsersForShare,
  subjectRefusal,
  userVersionConflict,
} from './transition-support.js';
import { userAccountRepository } from './user-account-repository.js';

/**
 * The Account transition runners (FIX-ID-003 D8): `VerifyUser`, `SuspendUser`, `ReinstateUser`
 * and `CloseAccount` with its R20 household effects. Each locks the acting and subject user rows
 * `FOR NO KEY UPDATE` in id order, then checks the caller's expected version (AC-10: of two
 * transitions at one version exactly one commits), runs the D1 transition, then the actor rule, and
 * saves at that version. `CloseAccount` saves the account `CLOSED` first (the `0012` backstop ends a
 * membership only once its account is closed), then each of the user's households at its version in
 * household-id order, promoting before it ends memberships. None writes audit, outbox or idempotency
 * rows, and closure erases nothing (AC-07).
 */

export interface AccountTransitionInput {
  readonly actor: IdentityActor;
  readonly userId: string;
  /** The version the caller read (FIX-API-004); a different current version is a conflict. */
  readonly expectedVersion: number;
}

interface Prepared {
  readonly actor: IdentityActor;
  readonly user: User;
  readonly locked: readonly LockedUser[];
}

async function prepare(
  tx: Transaction,
  input: AccountTransitionInput,
  operation: string,
): Promise<Prepared> {
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const userId = assertUuid(input.userId, operation, 'input.userId');
  const expected = assertExpectedVersion(input.expectedVersion, operation);
  const locked = await lockUsersForChange(tx, involvedUsers(actor, userId));
  const account = await userAccountRepository.loadAccount(tx, userId);
  if (account === undefined) throw new Error(`${operation}: a locked user was not readable`);
  if (account.user.version !== expected) throw userVersionConflict(account.user.version);
  return { actor, user: account.user, locked };
}

async function runAccount(
  tx: Transaction,
  input: AccountTransitionInput,
  operation: Exclude<AccountOperation, 'CloseAccount'>,
  transition: (user: User) => TransitionResult<User>,
): Promise<TransitionResult<User>> {
  const { actor, user, locked } = await prepare(tx, input, operation);
  const result = transition(user);
  if (result.outcome === 'refused') return result;
  const refusedActor = actorRefusal(locked, actor, operation, user.id);
  if (refusedActor !== undefined) return refusedActor;
  const version = await userAccountRepository.saveAccount(tx, result.state);
  return changed(
    Object.freeze({ ...result.state, version }),
    result.audit.before,
    result.audit.after,
  );
}

export function runVerifyUser(
  tx: Transaction,
  input: AccountTransitionInput,
): Promise<TransitionResult<User>> {
  return runAccount(tx, input, 'VerifyUser', (user) => transitionAccount(user, 'VerifyUser'));
}

export function runSuspendUser(
  tx: Transaction,
  input: AccountTransitionInput,
): Promise<TransitionResult<User>> {
  return runAccount(tx, input, 'SuspendUser', (user) => transitionAccount(user, 'SuspendUser'));
}

/** `SUSPENDED -> ACTIVE` with a required reason; the reason is FIX-ID-002's to audit, never stored here. */
export function runReinstateUser(
  tx: Transaction,
  input: AccountTransitionInput & { readonly reason: string },
): Promise<TransitionResult<User>> {
  const reason: unknown = isRecord(input) ? input.reason : undefined;
  return runAccount(tx, input, 'ReinstateUser', (user) =>
    reinstateUser(user, { reason: typeof reason === 'string' ? reason : '' }),
  );
}

/**
 * `CloseAccount` (AC-07, AC-12, AC-14): the user's active households in id order, each read at its
 * version with its active members (start in microseconds), the pure closure plan, the actor rule,
 * then the subject rule `PromoteMember` for each member the plan promotes, read under a `FOR SHARE`
 * lock on that member's user row (D3 1b: a `CLOSED` account is never made an owner; the closure is
 * refused and writes nothing). Then the account status, and per household the version save, the
 * promotion and the end of the user's memberships. Erases nothing and calls no erase.
 */
export interface ClosureResult extends ClosurePlan {
  /** FIX-ID-007 AC-09: what the closure did to the user's organizations. */
  readonly organizations: ClosedUserOrganizationEffects;
}

export async function runCloseAccount(
  tx: Transaction,
  input: AccountTransitionInput & { readonly now?: Date },
): Promise<TransitionResult<ClosureResult>> {
  const operation = 'CloseAccount';
  const { actor, user, locked } = await prepare(tx, input, operation);
  const householdIds = await householdRepository.listActiveHouseholdsOfUser(tx, user.id);
  const households = [];
  for (const householdId of householdIds) {
    const aggregate = await householdRepository.loadHousehold(tx, householdId);
    if (aggregate === undefined)
      throw new Error(`${operation}: a member's household was not readable`);
    const members = await householdRepository.listPromotionCandidates(tx, householdId);
    households.push({ household: aggregate.household, householdId, members });
  }
  const result = closeAccount(user, households);
  if (result.outcome === 'refused') return result;
  const refusedActor = actorRefusal(locked, actor, operation, user.id);
  if (refusedActor !== undefined) return refusedActor;
  const promoted = result.state.promotions.map((promotion) => promotion.userId);
  if (promoted.length > 0) {
    const candidates = await lockUsersForShare(tx, promoted);
    for (const userId of promoted) {
      const refusedPromotion = subjectRefusal(candidates, userId, 'PromoteMember');
      if (refusedPromotion !== undefined) return refusedPromotion;
    }
  }
  const version = await userAccountRepository.saveAccount(tx, result.state.user);
  for (const { household, householdId } of households) {
    await householdRepository.saveHousehold(tx, household);
    for (const promotion of result.state.promotions) {
      if (promotion.householdId !== householdId) continue;
      const set = await householdRepository.promoteMemberToOwner(tx, promotion.memberId);
      if (set !== 'promoted')
        throw new Error(`${operation}: the promoted membership is not active`);
    }
    for (const ended of result.state.endedMemberships) {
      if (ended.householdId !== householdId) continue;
      await householdRepository.endMembership(tx, ended.memberId);
    }
  }
  // FIX-ID-007 AC-09: after the account is CLOSED (the administrator backstop yields to a closed
  // holder), the organization roles end, then the memberships, in the same transaction
  const organizations = await endOrganizationEffectsOfClosedUser(
    tx,
    user.id,
    input.now ?? new Date(),
  );
  return changed(
    Object.freeze({
      ...result.state,
      user: Object.freeze({ ...result.state.user, version }),
      organizations,
    }),
    result.audit.before,
    result.audit.after,
  );
}
