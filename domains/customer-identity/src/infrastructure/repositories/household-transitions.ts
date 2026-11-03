import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  assertNotActiveMember,
  assertOwnerRemains,
} from '../../domain/aggregates/household-invariants.js';
import {
  type Household,
  type HouseholdInvitation,
  type HouseholdRole,
  isHouseholdRole,
} from '../../domain/aggregates/household.js';
import { IDENTITY_HOUSEHOLD_NOT_FOUND } from '../../domain/errors/identity-errors.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import {
  INVITATION_TRANSITIONS,
  type InvitationOperation,
  transitionInvitation,
} from '../../domain/state-machines/invitation.js';
import type { TransitionResult } from '../../domain/state-machines/transition.js';
import { changed, notAllowed } from '../../domain/state-machines/transition.js';
import { householdRepository } from './household-repository.js';
import { assertUuid } from './sql.js';
import {
  actorRefusal,
  assertActor,
  lockUsersForShare,
  subjectRefusal,
} from './transition-support.js';

/**
 * The Household invitation runners (FIX-ID-003 D8). Each relies on the household `version`: the
 * household is saved at the version read before any other write, so of two transitions at one
 * version exactly one commits and the other writes nothing (AC-08). The acceptance first locks the
 * acceptor's user row `FOR SHARE`, so it either commits before a concurrent `CloseAccount` or
 * `SuspendUser` of that user takes the row, or waits and reads the new status. The new member's
 * household role is a typed parameter FIX-ID-002 supplies from its stored invitation, never a
 * client value (invariant 6).
 */

export interface InvitationTransitionInput {
  readonly householdId: string;
  readonly invitationId: string;
  readonly now: Date;
}

export interface InvitationChangeState {
  readonly invitation: HouseholdInvitation;
  readonly householdVersion: number;
}

export interface AcceptanceState extends InvitationChangeState {
  readonly membershipId: string;
  readonly householdRole: HouseholdRole;
}

async function loadInvitation(
  tx: Transaction,
  input: InvitationTransitionInput,
  operation: InvitationOperation,
) {
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const householdId = assertUuid(input.householdId, operation, 'input.householdId');
  const invitationId = assertUuid(input.invitationId, operation, 'input.invitationId');
  const aggregate = await householdRepository.loadHousehold(tx, householdId);
  if (aggregate === undefined) throw new AppError(IDENTITY_HOUSEHOLD_NOT_FOUND);
  const invitation = aggregate.invitations.find((candidate) => candidate.id === invitationId);
  return { aggregate, invitation, householdId };
}

async function persist(
  tx: Transaction,
  household: Parameters<typeof householdRepository.saveHousehold>[1],
  state: Parameters<typeof householdRepository.saveInvitation>[1],
  operation: string,
): Promise<InvitationChangeState> {
  const householdVersion = await householdRepository.saveHousehold(tx, household);
  const invitation = await householdRepository.saveInvitation(tx, state);
  if (invitation === undefined) throw new Error(`${operation}: the invitation was not saved`);
  return { invitation, householdVersion };
}

async function runInvitation(
  tx: Transaction,
  input: InvitationTransitionInput,
  operation: Exclude<InvitationOperation, 'AcceptHouseholdInvitation'>,
  actor?: IdentityActor,
): Promise<TransitionResult<InvitationChangeState>> {
  const locked =
    actor?.type === 'user' ? await lockUsersForShare(tx, [actor.userId]) : Object.freeze([]);
  const { aggregate, invitation } = await loadInvitation(tx, input, operation);
  if (invitation === undefined) {
    return notAllowed(
      'household_invitation',
      operation,
      'none',
      INVITATION_TRANSITIONS[operation].to,
    );
  }
  const result = transitionInvitation(invitation, operation, { now: input.now });
  if (result.outcome === 'refused') return result;
  if (actor !== undefined && operation === 'RevokeHouseholdInvitation') {
    const refusedActor = actorRefusal(locked, actor, operation, undefined);
    if (refusedActor !== undefined) return refusedActor;
  }
  const state = await persist(tx, aggregate.household, result.state, operation);
  return changed(Object.freeze(state), result.audit.before, result.audit.after);
}

/** The delivery step (`CREATED -> SENT`); no Wave 1 caller while OD-ID-003-01 is open. */
export function runMarkInvitationSent(
  tx: Transaction,
  input: InvitationTransitionInput,
): Promise<TransitionResult<InvitationChangeState>> {
  return runInvitation(tx, input, 'MarkInvitationSent');
}

/** `SENT -> EXPIRED` at or after `expires_at`: the function FIX-ID-002's expiry job calls. */
export function runExpireHouseholdInvitation(
  tx: Transaction,
  input: InvitationTransitionInput,
): Promise<TransitionResult<InvitationChangeState>> {
  return runInvitation(tx, input, 'ExpireHouseholdInvitation');
}

/** `CREATED, SENT -> REVOKED`, by the household (authorised by FIX-ID-005). */
export function runRevokeHouseholdInvitation(
  tx: Transaction,
  input: InvitationTransitionInput & { readonly actor: IdentityActor },
): Promise<TransitionResult<InvitationChangeState>> {
  const actor = assertActor(isRecord(input) ? input.actor : undefined, 'RevokeHouseholdInvitation');
  return runInvitation(tx, input, 'RevokeHouseholdInvitation', actor);
}

export interface AcceptInvitationInput extends InvitationTransitionInput {
  /** The authenticated accepting User. */
  readonly acceptorUserId: string;
  /** The stored invitation's household role (FIX-ID-002), never a client value. */
  readonly householdRole: HouseholdRole;
}

/**
 * `AcceptHouseholdInvitation` (AC-08, AC-12): accepted once, only while `SENT` and before
 * `expires_at`, only by a User who is not an active member, only into a household that has an
 * active owner, and only by an account the actor and subject rules allow.
 */
export async function runAcceptHouseholdInvitation(
  tx: Transaction,
  input: AcceptInvitationInput,
): Promise<TransitionResult<AcceptanceState>> {
  const operation = 'AcceptHouseholdInvitation';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const acceptorUserId = assertUuid(input.acceptorUserId, operation, 'input.acceptorUserId');
  if (!isHouseholdRole(input.householdRole)) {
    throw new TypeError(`${operation}: input.householdRole must be an ADR-0012 R20 household role`);
  }
  const locked = await lockUsersForShare(tx, [acceptorUserId]);
  const { aggregate, invitation, householdId } = await loadInvitation(tx, input, operation);
  if (invitation === undefined)
    return notAllowed('household_invitation', operation, 'none', 'ACCEPTED');
  const result = transitionInvitation(invitation, operation, {
    now: input.now,
    acceptedByUserId: acceptorUserId,
  });
  if (result.outcome === 'refused') return result;
  const refusedAccount =
    actorRefusal(locked, { type: 'user', userId: acceptorUserId }, operation, undefined) ??
    subjectRefusal(locked, acceptorUserId, 'AddMembership');
  if (refusedAccount !== undefined) return refusedAccount;
  const members = await householdRepository.listPromotionCandidates(tx, householdId);
  const refusedMembership =
    assertNotActiveMember(members, acceptorUserId) ??
    assertOwnerRemains(members, { kind: 'accept' });
  if (refusedMembership !== undefined) return refusedMembership;
  const state = await persist(tx, aggregate.household, result.state, operation);
  const membership = await householdRepository.addMember(tx, {
    householdId,
    userId: acceptorUserId,
    householdRole: input.householdRole,
  });
  if (membership.outcome !== 'added') throw new Error(`${operation}: the membership was not added`);
  return changed(
    Object.freeze({ ...state, membershipId: membership.id, householdRole: input.householdRole }),
    result.audit.before,
    result.audit.after,
  );
}

export interface CreateHouseholdInput {
  /** The creating User; it becomes the household's first member with the `owner` role (R13, R20). */
  readonly actor: { readonly type: 'user'; readonly userId: string };
}

export interface CreatedHousehold {
  readonly household: Household;
  readonly membershipId: string;
  readonly householdRole: HouseholdRole;
}

/**
 * `CreateHousehold` (FIX-ID-002 D7; ADR-0012 R13, R20): the creator becomes the first member, as
 * `owner`, in the same transaction. The creator's user row is locked `FOR SHARE` first, which
 * conflicts with the `FOR NO KEY UPDATE` of `CloseAccount` and `SuspendUser`: a concurrent closure
 * either commits first, and the creation then reads `CLOSED` and is refused, or waits for this
 * creation and then lists the new membership (AC-08). The FIX-ID-003 actor rule (a pending,
 * suspended or closed account may not create a household) and the subject rule `AddMembership` are
 * composed here, not re-implemented. Writes no audit, outbox or idempotency row.
 */
export async function runCreateHousehold(
  tx: Transaction,
  input: CreateHouseholdInput,
): Promise<TransitionResult<CreatedHousehold>> {
  const operation = 'CreateHousehold';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  if (actor.type !== 'user') throw new TypeError(`${operation}: actor must be a user`);
  const locked = await lockUsersForShare(tx, [actor.userId]);
  const refused =
    actorRefusal(locked, actor, operation, undefined) ??
    subjectRefusal(locked, actor.userId, 'AddMembership');
  if (refused !== undefined) return refused;
  const household = await householdRepository.createHousehold(tx);
  const householdRole: HouseholdRole = 'owner';
  const membership = await householdRepository.addMember(tx, {
    householdId: household.id,
    userId: actor.userId,
    householdRole,
  });
  if (membership.outcome !== 'added') throw new Error(`${operation}: the membership was not added`);
  return changed(
    Object.freeze({ household, membershipId: membership.id, householdRole }),
    { household_id: null, member_id: null, household_role: null },
    { household_id: household.id, member_id: membership.id, household_role: householdRole },
  );
}
