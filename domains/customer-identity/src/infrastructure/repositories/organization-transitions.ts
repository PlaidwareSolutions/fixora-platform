import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type {
  OrganizationInvitationState,
  OrganizationMembership,
} from '../../domain/aggregates/organization.js';
import {
  IDENTITY_ORGANIZATION_ADMIN_REQUIRED,
  IDENTITY_ORGANIZATION_ALREADY_MEMBER,
  IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND,
  IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND,
  IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED,
  IDENTITY_ROLE_NOT_FOUND,
  IDENTITY_ROLE_SCOPE_NOT_ALLOWED,
} from '../../domain/errors/identity-errors.js';
import { transitionOrganizationInvitation } from '../../domain/state-machines/organization-invitation.js';
import { ORGANIZATION_INVITATION_NOT_VALID } from '../../domain/state-machines/organization-invitation.js';
import type { TransitionResult } from '../../domain/state-machines/transition.js';
import { changed, refusal } from '../../domain/state-machines/transition.js';
import { isSnakeKey } from '../../domain/value-objects/identifiers.js';
import { organizationRepository } from './organization-repository.js';
import { roleCatalogRepository } from './role-catalog-repository.js';
import { assertUuid } from './sql.js';
import {
  actorRefusal,
  assertActor,
  assertNotErased,
  involvedUsers,
  lockUsersForShare,
  subjectRefusal,
} from './transition-support.js';

/**
 * The organization runners (FIX-ID-007), in the manner of the FIX-ID-003 D8 runners: each locks the
 * user rows whose status its guards read, `FOR SHARE`, in id order and before any organization row
 * (the same user-then-membership order `CloseAccount` uses, so the two cannot deadlock), then
 * loads, runs the pure transition and guards, and persists. None writes audit, outbox or
 * idempotency rows (the commands do). A refusal is returned and the command throws it, so the
 * caller's unit of work rolls back and nothing stays written, even when the refusal came after an
 * earlier statement of the same runner (acceptance refuses a missing role after the membership
 * insert); a fired database backstop is thrown as its domain code and rolls back the same way.
 *
 * Role keys appear here as opaque strings. The one key the logic names is the administrator role,
 * because the last-administrator rule (several administrators are allowed, founder round 8; at
 * least one always remains) is enforced here and at the database (migrations 0030 and 0040); this
 * file is inside Customer & Identity, where ADR-0012 R10 allows it.
 */

/** The role whose last holder in an organization is protected (see migrations 0030 and 0040). */
export const ORGANIZATION_ADMIN_ROLE_KEY = 'contractor_admin';

export interface RoleGrantFacts {
  readonly assignmentId: string;
  readonly roleKey: string;
}

export interface CreateInvitationInput {
  readonly actor: { readonly type: 'user'; readonly userId: string };
  readonly organizationId: string;
  readonly roleKeys: readonly string[];
  readonly secretHash: string;
  readonly expiresAt: Date;
  readonly now: Date;
}

export async function runCreateOrganizationInvitation(
  tx: Transaction,
  input: CreateInvitationInput,
): Promise<TransitionResult<OrganizationInvitationState>> {
  const operation = 'InviteToOrganization';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  if (actor.type !== 'user') throw new TypeError(`${operation}: actor must be a user`);
  const organizationId = assertUuid(input.organizationId, operation, 'input.organizationId');
  const locked = await lockUsersForShare(tx, involvedUsers(actor));
  const refused = actorRefusal(locked, actor, operation, undefined);
  if (refused !== undefined) return refused;
  const keys = new Set<string>();
  for (const key of input.roleKeys) {
    if (!isSnakeKey(key) || keys.has(key)) return refusal(IDENTITY_ROLE_NOT_FOUND);
    keys.add(key);
    const role = await roleCatalogRepository.findRoleByKey(tx, key);
    if (role === undefined) return refusal(IDENTITY_ROLE_NOT_FOUND);
    // only an organization role of a partner can be offered by invitation (R8)
    if (role.scopeType !== 'organization' || role.kind !== 'partner') {
      return refusal(IDENTITY_ROLE_SCOPE_NOT_ALLOWED);
    }
  }
  if (keys.size === 0) return refusal(IDENTITY_ROLE_NOT_FOUND);
  const created = await organizationRepository.insertInvitation(tx, {
    organizationId,
    roleKeys: [...keys],
    invitedByUserId: actor.userId,
    secretHash: input.secretHash,
    expiresAt: input.expiresAt,
  });
  // the creation response is the hand-over of the link (OD-W3-14 option A): CREATED -> SENT
  const sent = transitionOrganizationInvitation(created, 'MarkOrganizationInvitationSent', {
    now: input.now,
  });
  if (sent.outcome === 'refused') return sent;
  const version = await organizationRepository.saveInvitation(tx, sent.state);
  return changed(Object.freeze({ ...sent.state, version }), sent.audit.before, {
    ...sent.audit.after,
  });
}

export interface AcceptInvitationInput {
  readonly actor: { readonly type: 'user'; readonly userId: string };
  readonly secretHash: string;
  readonly now: Date;
}

export interface AcceptedOrganizationInvitation {
  readonly invitation: OrganizationInvitationState;
  readonly membership: OrganizationMembership;
  readonly roles: readonly RoleGrantFacts[];
}

export async function runAcceptOrganizationInvitation(
  tx: Transaction,
  input: AcceptInvitationInput,
): Promise<TransitionResult<AcceptedOrganizationInvitation>> {
  const operation = 'AcceptOrganizationInvitation';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  if (actor.type !== 'user') throw new TypeError(`${operation}: actor must be a user`);
  const locked = await lockUsersForShare(tx, involvedUsers(actor, actor.userId));
  const refused =
    actorRefusal(locked, actor, operation, undefined) ??
    subjectRefusal(locked, actor.userId, 'AddMembership');
  if (refused !== undefined) return refused;
  assertNotErased(locked, actor.userId);
  const invitation = await organizationRepository.loadInvitationBySecretHashForUpdate(
    tx,
    input.secretHash,
  );
  if (invitation === undefined) return ORGANIZATION_INVITATION_NOT_VALID();
  const accepted = transitionOrganizationInvitation(invitation, 'AcceptOrganizationInvitation', {
    now: input.now,
    acceptedByUserId: actor.userId,
  });
  if (accepted.outcome === 'refused') return accepted;
  if (
    (await organizationRepository.findActiveMembership(
      tx,
      invitation.organizationId,
      actor.userId,
    )) !== undefined
  ) {
    return refusal(IDENTITY_ORGANIZATION_ALREADY_MEMBER);
  }
  // OD-SEC-H-S1-01 (founder, 2026-11-10): nobody accepts an invitation they issued themselves
  if (invitation.invitedByUserId === actor.userId) return ORGANIZATION_INVITATION_NOT_VALID();
  const membership = await organizationRepository.insertMembership(tx, {
    organizationId: invitation.organizationId,
    userId: actor.userId,
  });
  const roles: RoleGrantFacts[] = [];
  for (const key of invitation.roleKeys) {
    const role = await roleCatalogRepository.findRoleByKey(tx, key);
    if (role === undefined) return refusal(IDENTITY_ROLE_NOT_FOUND);
    // the database refuses a role with no membership (migrations 0030 and 0040)
    const outcome = await roleCatalogRepository.assignRole(tx, {
      userId: actor.userId,
      roleId: role.id,
      scope: { type: 'organization', id: invitation.organizationId },
    });
    roles.push(Object.freeze({ assignmentId: outcome.id, roleKey: key }));
  }
  const version = await organizationRepository.saveInvitation(tx, accepted.state);
  return changed(
    Object.freeze({
      invitation: Object.freeze({ ...accepted.state, version }),
      membership,
      roles: Object.freeze(roles),
    }),
    accepted.audit.before,
    accepted.audit.after,
  );
}

export interface RevokeInvitationInput {
  readonly actor: { readonly type: 'user'; readonly userId: string };
  readonly organizationId: string;
  readonly invitationId: string;
  readonly now: Date;
}

export async function runRevokeOrganizationInvitation(
  tx: Transaction,
  input: RevokeInvitationInput,
): Promise<TransitionResult<OrganizationInvitationState>> {
  const operation = 'RevokeOrganizationInvitation';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const organizationId = assertUuid(input.organizationId, operation, 'input.organizationId');
  const invitationId = assertUuid(input.invitationId, operation, 'input.invitationId');
  const refused = actorRefusal(
    await lockUsersForShare(tx, involvedUsers(actor)),
    actor,
    operation,
    undefined,
  );
  if (refused !== undefined) return refused;
  const invitation = await organizationRepository.loadInvitationForUpdate(tx, invitationId);
  if (invitation?.organizationId !== organizationId) {
    return refusal(IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND);
  }
  const revoked = transitionOrganizationInvitation(invitation, 'RevokeOrganizationInvitation', {
    now: input.now,
  });
  if (revoked.outcome === 'refused') return revoked;
  const version = await organizationRepository.saveInvitation(tx, revoked.state);
  return changed(
    Object.freeze({ ...revoked.state, version }),
    revoked.audit.before,
    revoked.audit.after,
  );
}

export interface RemoveMemberInput {
  readonly actor: { readonly type: 'user'; readonly userId: string };
  readonly organizationId: string;
  readonly membershipId: string;
}

export interface RemovedOrganizationMember {
  readonly membership: OrganizationMembership;
  readonly revokedRoles: readonly RoleGrantFacts[];
}

export async function runRemoveOrganizationMember(
  tx: Transaction,
  input: RemoveMemberInput,
): Promise<TransitionResult<RemovedOrganizationMember>> {
  const operation = 'RemoveOrganizationMember';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const organizationId = assertUuid(input.organizationId, operation, 'input.organizationId');
  const membershipId = assertUuid(input.membershipId, operation, 'input.membershipId');
  // user rows first (ascending id), then the membership row, the order CloseAccount uses too
  const known = await organizationRepository.findMembership(tx, membershipId);
  if (known?.organizationId !== organizationId) {
    return refusal(IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND);
  }
  const locked = await lockUsersForShare(tx, involvedUsers(actor, known.userId));
  const refused = actorRefusal(locked, actor, operation, undefined);
  if (refused !== undefined) return refused;
  // re-read under the row lock: of two removals of one member exactly one finds it active
  const probe = await organizationRepository.loadMembershipForUpdate(tx, membershipId);
  if (probe?.endedAt !== null) return refusal(IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND);
  const roles = await organizationRepository.listOrganizationRoles(
    tx,
    organizationId,
    probe.userId,
  );
  // the last administrator is never removed or demoted (founder round 8: several are allowed, so
  // an administrator may go while another remains; the database backstop is organization_admin_last_check)
  if (
    roles.some((role) => role.roleKey === ORGANIZATION_ADMIN_ROLE_KEY) &&
    !(await hasOtherActiveAdmin(tx, organizationId, probe.userId))
  ) {
    return refusal(IDENTITY_ORGANIZATION_ADMIN_REQUIRED);
  }
  const revokedRoles: RoleGrantFacts[] = [];
  for (const role of roles) {
    await roleCatalogRepository.revokeAssignment(tx, role.assignmentId);
    revokedRoles.push(Object.freeze({ assignmentId: role.assignmentId, roleKey: role.roleKey }));
  }
  await organizationRepository.endMembership(tx, membershipId);
  return changed(
    Object.freeze({ membership: probe, revokedRoles: Object.freeze(revokedRoles) }),
    { organization_membership_id: membershipId, state: 'active' },
    { organization_membership_id: membershipId, state: 'ended' },
  );
}

/** Whether an active administrator other than `userId` remains in the organization. */
async function hasOtherActiveAdmin(
  tx: Transaction,
  organizationId: string,
  userId: string,
): Promise<boolean> {
  const admins = await organizationRepository.listActiveAdmins(tx, organizationId);
  return admins.some((admin) => admin !== userId);
}

export interface ChangeMemberRolesInput {
  readonly actor: { readonly type: 'user'; readonly userId: string };
  readonly organizationId: string;
  readonly membershipId: string;
  readonly roleKeys: readonly string[];
  /** The roles the change was based on; absent: nothing is compared. */
  readonly expectedRoleKeys?: readonly string[];
}

export interface ChangedOrganizationMemberRoles {
  readonly membership: OrganizationMembership;
  /** The complete set held afterwards. */
  readonly roleKeys: readonly string[];
  readonly granted: readonly RoleGrantFacts[];
  readonly revoked: readonly RoleGrantFacts[];
}

export async function runChangeOrganizationMemberRoles(
  tx: Transaction,
  input: ChangeMemberRolesInput,
): Promise<TransitionResult<ChangedOrganizationMemberRoles>> {
  const operation = 'ChangeOrganizationMemberRoles';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const organizationId = assertUuid(input.organizationId, operation, 'input.organizationId');
  const membershipId = assertUuid(input.membershipId, operation, 'input.membershipId');
  // user rows first (ascending id), then the membership row: the order RemoveOrganizationMember uses
  const known = await organizationRepository.findMembership(tx, membershipId);
  if (known?.organizationId !== organizationId) {
    return refusal(IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND);
  }
  const locked = await lockUsersForShare(tx, involvedUsers(actor, known.userId));
  const refused = actorRefusal(locked, actor, operation, undefined);
  if (refused !== undefined) return refused;
  // re-read under the row lock: a change and a removal of one member resolve to one outcome
  const probe = await organizationRepository.loadMembershipForUpdate(tx, membershipId);
  if (probe?.endedAt !== null) return refusal(IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND);
  const wanted = new Map<string, string>();
  for (const key of input.roleKeys) {
    if (!isSnakeKey(key) || wanted.has(key)) return refusal(IDENTITY_ROLE_NOT_FOUND);
    const role = await roleCatalogRepository.findRoleByKey(tx, key);
    if (role === undefined) return refusal(IDENTITY_ROLE_NOT_FOUND);
    // only an organization role of a partner can be set here, as by invitation (R8)
    if (role.scopeType !== 'organization' || role.kind !== 'partner') {
      return refusal(IDENTITY_ROLE_SCOPE_NOT_ALLOWED);
    }
    wanted.set(key, role.id);
  }
  if (wanted.size === 0) return refusal(IDENTITY_ROLE_NOT_FOUND);
  const current = await organizationRepository.listOrganizationRoles(
    tx,
    organizationId,
    probe.userId,
  );
  const held = new Set(current.map((role) => role.roleKey));
  const isHeld = (keys: Iterable<string>): boolean => {
    const set = new Set(keys);
    return set.size === held.size && [...set].every((key) => held.has(key));
  };
  // compared under the membership row's lock; a member who already holds what is asked for is no conflict
  if (
    input.expectedRoleKeys !== undefined &&
    !isHeld(input.expectedRoleKeys) &&
    !isHeld(wanted.keys())
  ) {
    return refusal(IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED);
  }
  const dropped = current.filter((role) => !wanted.has(role.roleKey));
  if (
    dropped.some((role) => role.roleKey === ORGANIZATION_ADMIN_ROLE_KEY) &&
    !(await hasOtherActiveAdmin(tx, organizationId, probe.userId))
  ) {
    return refusal(IDENTITY_ORGANIZATION_ADMIN_REQUIRED);
  }
  const granted: RoleGrantFacts[] = [];
  // grant first, so a member is never left with no role between the two steps
  for (const [key, roleId] of wanted) {
    if (held.has(key)) continue;
    const outcome = await roleCatalogRepository.assignRole(tx, {
      userId: probe.userId,
      roleId,
      scope: { type: 'organization', id: organizationId },
    });
    granted.push(Object.freeze({ assignmentId: outcome.id, roleKey: key }));
  }
  const revoked: RoleGrantFacts[] = [];
  for (const role of dropped) {
    await roleCatalogRepository.revokeAssignment(tx, role.assignmentId);
    revoked.push(Object.freeze({ assignmentId: role.assignmentId, roleKey: role.roleKey }));
  }
  return changed(
    Object.freeze({
      membership: probe,
      roleKeys: Object.freeze([...wanted.keys()]),
      granted: Object.freeze(granted),
      revoked: Object.freeze(revoked),
    }),
    {
      organization_membership_id: membershipId,
      role_keys: current.map((role) => role.roleKey).join(','),
    },
    { organization_membership_id: membershipId, role_keys: [...wanted.keys()].join(',') },
  );
}

export interface ClosedUserOrganizationEffects {
  readonly endedMemberships: readonly OrganizationMembership[];
  readonly revokedRoles: readonly (RoleGrantFacts & { readonly organizationId: string })[];
  readonly revokedInvitationIds: readonly string[];
}

/**
 * What `CloseAccount` does to a user's organizations (FD-14 statement 2; FIX-ID-007 AC-09), run
 * after the account is saved `CLOSED` (the administrator backstop yields only to a closed holder):
 * the user's organization roles end, then their memberships, in id order, and the invitations the
 * user created and that are still pending are revoked, so a closed account's link stops working.
 * The user row is already locked by the caller.
 */
export async function endOrganizationEffectsOfClosedUser(
  tx: Transaction,
  userId: string,
  now: Date,
): Promise<ClosedUserOrganizationEffects> {
  const memberships = await organizationRepository.lockUserMemberships(tx, userId);
  const roles = await organizationRepository.listUserOrganizationRoles(tx, userId);
  const revokedRoles: (RoleGrantFacts & { organizationId: string })[] = [];
  for (const role of roles) {
    await roleCatalogRepository.revokeAssignment(tx, role.assignmentId);
    revokedRoles.push({
      assignmentId: role.assignmentId,
      roleKey: role.roleKey,
      organizationId: role.organizationId,
    });
  }
  for (const membership of memberships) {
    await organizationRepository.endMembership(tx, membership.id);
  }
  const revokedInvitationIds: string[] = [];
  for (const id of await organizationRepository.lockPendingInvitationsOf(tx, userId)) {
    const invitation = await organizationRepository.loadInvitationForUpdate(tx, id);
    if (invitation === undefined) continue;
    const revoked = transitionOrganizationInvitation(invitation, 'RevokeOrganizationInvitation', {
      now,
    });
    if (revoked.outcome === 'refused') continue;
    await organizationRepository.saveInvitation(tx, revoked.state);
    revokedInvitationIds.push(id);
  }
  return Object.freeze({
    endedMemberships: memberships,
    revokedRoles: Object.freeze(revokedRoles),
    revokedInvitationIds: Object.freeze(revokedInvitationIds),
  });
}

export interface ExpireInvitationInput {
  readonly invitationId: string;
  readonly now: Date;
}

/** `SENT -> EXPIRED` for the expiry job; `undefined` when the invitation is no longer expirable. */
export async function runExpireOrganizationInvitation(
  tx: Transaction,
  input: ExpireInvitationInput,
): Promise<OrganizationInvitationState | undefined> {
  const invitation = await organizationRepository.loadInvitationForUpdate(tx, input.invitationId);
  if (invitation === undefined) return undefined;
  const expired = transitionOrganizationInvitation(invitation, 'ExpireOrganizationInvitation', {
    now: input.now,
  });
  if (expired.outcome === 'refused') return undefined;
  const version = await organizationRepository.saveInvitation(tx, expired.state);
  return Object.freeze({ ...expired.state, version });
}
