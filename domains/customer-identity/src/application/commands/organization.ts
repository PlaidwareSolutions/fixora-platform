import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type { OrganizationInvitationState } from '../../domain/aggregates/organization.js';
import {
  IDENTITY_INVITATION_NOT_VALID,
  IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE,
} from '../../domain/errors/identity-errors.js';
import { isEmailAddress } from '../../domain/aggregates/contact-address.js';
import { isSnakeKey } from '../../domain/value-objects/identifiers.js';
import {
  generateInvitationSecret,
  hashInvitationSecret,
  invitationInviteeDigest,
  isInvitationSecret,
} from '../../domain/value-objects/invitation-secret.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  iso,
  observe,
  readBody,
  readPathId,
  readReason,
  requestInvalid,
} from './command-support.js';
import { appendCommandEvents } from './identity-events.js';
import { declareIdentityPermission } from './permission.js';

/**
 * Organization invitations and membership (FIX-ID-007; ADR-0012 R8 and its R9 amendment of
 * 2026-11-07; OD-W3-14 option A, OD-W3-08 open). The organization is a contractor company of
 * Marketplace Supply: its id is an opaque uuid here, confirmed by the route through the Supply
 * facade before the permission is checked (`access.organization`), never by this domain.
 *
 * The acceptance secret is a 256-bit random value. `InviteToOrganization` returns it once, as
 * `acceptance_secret` beside the stored DTO; the route sends it to the inviter and never stores it
 * (the idempotency record holds the DTO only). Only its SHA-256 is written to the database. The
 * secret enters no audit row, no event, no log line and no error: the audit summaries, the event
 * facts and the DTOs below name the invitation by its id.
 */

export const ORGANIZATION_INVITATION_CREATE = declareIdentityPermission({
  key: 'organization-invitation.create',
  resourceType: 'organization',
  description:
    'Invite a person to an organization in a partner role (InviteToOrganization); the administrator of that organization, or platform staff.',
});

export const ORGANIZATION_INVITATION_REVOKE = declareIdentityPermission({
  key: 'organization-invitation.revoke',
  resourceType: 'organization',
  description: 'Revoke a pending organization invitation (RevokeOrganizationInvitation).',
});

export const ORGANIZATION_MEMBER_REMOVE = declareIdentityPermission({
  key: 'organization-member.remove',
  resourceType: 'organization',
  description: "End a member's membership in an organization (RemoveOrganizationMember).",
});

export const ORGANIZATION_MEMBER_ROLES_CHANGE = declareIdentityPermission({
  key: 'organization-member.roles.change',
  resourceType: 'organization',
  description:
    'Set the partner roles a member holds in an organization (ChangeOrganizationMemberRoles); the administrator of that organization, or platform staff.',
});

export const ORGANIZATION_INVITATION_ACCEPT = declareIdentityPermission({
  key: 'organization-invitation.accept',
  description:
    'Accept an organization invitation with its one-time link (AcceptOrganizationInvitation); any signed-in, verified person.',
});

export interface OrganizationInvitationDto {
  readonly organization_invitation_id: string;
  readonly organization_id: string;
  readonly role_keys: readonly string[];
  readonly status: string;
  readonly expires_at: string;
}

function invitationDto(invitation: OrganizationInvitationState): OrganizationInvitationDto {
  return Object.freeze({
    organization_invitation_id: invitation.id,
    organization_id: invitation.organizationId,
    role_keys: Object.freeze([...invitation.roleKeys]),
    status: invitation.status,
    expires_at: iso(invitation.expiresAt),
  });
}

/** The stored DTO and the one-time secret, kept apart so the route can store the first and not the second. */
export interface CreatedOrganizationInvitation {
  readonly invitation: OrganizationInvitationDto;
  readonly acceptance_secret: string;
}

export interface InviteToOrganizationInput {
  readonly actor: UserActor;
  readonly organizationId: string;
  /**
   * `{ role_keys, invited_email }`: one or more partner organization roles, as opaque keys (R10), and
   * the address the invited person signs in with. The address is not stored, returned, logged or put
   * on an event or in an error; only its digest under the link's own secret is stored.
   */
  readonly body: unknown;
}

function readRoleKeys(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) throw requestInvalid(['role_keys']);
  const keys = value as unknown[];
  if (!keys.every(isSnakeKey) || new Set(keys).size !== keys.length) {
    throw requestInvalid(['role_keys']);
  }
  return Object.freeze([...keys]);
}

export function inviteToOrganization(
  runtime: CommandRuntime,
  tx: Transaction,
  input: InviteToOrganizationInput,
): Promise<CommandResult<CreatedOrganizationInvitation>> {
  return observe(
    runtime,
    { operation: 'InviteToOrganization', aggregateType: 'organization_invitation' },
    async () => {
      // AC-06: fail closed before any read or write while the lifetime (OD-W3-08) is not set
      const lifetime = runtime.organizationInvitationLifetimeMs;
      if (lifetime === undefined) {
        throw new AppError(IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE);
      }
      if (!isRecord(input)) throw new TypeError('InviteToOrganization: input must be an object');
      const actor = assertUserActor(input.actor, 'InviteToOrganization');
      const organizationId = readPathId(input.organizationId, 'organization_id');
      const body = readBody(input.body, ['role_keys', 'invited_email']);
      const roleKeys = readRoleKeys(body.role_keys);
      // without it nobody could accept, so no such link is made (the refusal names the field only)
      if (!isEmailAddress(body.invited_email)) throw requestInvalid(['invited_email']);
      const now = runtime.clock();
      const expiresAt = new Date(now.getTime() + lifetime);
      if (Number.isNaN(expiresAt.getTime())) {
        throw new AppError(IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE);
      }
      const secret = generateInvitationSecret();
      const result = await runtime.store.runCreateOrganizationInvitation(tx, {
        actor,
        organizationId,
        roleKeys,
        secretHash: hashInvitationSecret(secret),
        inviteeDigest: invitationInviteeDigest(secret, body.invited_email),
        expiresAt,
        now,
      });
      if (result.outcome === 'refused') throw result.error;
      const invitation = result.state;
      const dto = invitationDto(invitation);
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.organization_invitation.create',
        resource: { type: 'organization_invitation', id: invitation.id },
        before: { ...result.audit.before },
        after: {
          ...result.audit.after,
          organization_id: organizationId,
          role_keys: [...invitation.roleKeys],
          expires_at: dto.expires_at,
        },
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'created',
          aggregateId: invitation.id,
          data: Object.freeze({ invitation: dto, acceptance_secret: secret }),
          event: {
            eventType: 'ORGANIZATION_INVITATION_CREATED',
            aggregateType: 'organization_invitation',
            aggregateId: invitation.id,
            facts: {
              invitation_id: invitation.id,
              organization_id: organizationId,
              invited_by_user_id: actor.userId,
              role_keys: [...invitation.roleKeys],
              expires_at: dto.expires_at,
            },
          },
        },
      );
    },
  );
}

export interface AcceptOrganizationInvitationInput {
  readonly actor: UserActor;
  /** `{ token }`: the one-time secret from the link. */
  readonly body: unknown;
  /** The address the sign-in provider verified for the actor; absent means none, and is refused. */
  readonly verifiedEmail?: string | undefined;
}

export interface AcceptedOrganizationInvitationDto {
  readonly organization_invitation_id: string;
  readonly organization_id: string;
  readonly organization_membership_id: string;
  readonly role_keys: readonly string[];
  readonly status: 'ACCEPTED';
}

const ACCEPTANCE_REASON = 'Accepted an organization invitation.';

/**
 * `AcceptOrganizationInvitation`: the signed-in, verified person who holds the link and whose
 * provider-verified address is the invited one. A doubtful account (pending, suspended, closed,
 * erased) is refused. An invitation for another person answers as an unusable link does, so nobody
 * learns that it exists or whom it is for. A malformed, unknown, used, expired or revoked secret is
 * the one refusal `IDENTITY_INVITATION_NOT_VALID`, and so is an invitation the person issued
 * themselves (OD-SEC-H-S1-01); the membership, the roles, the audit rows and the events are written
 * in this transaction.
 */
export function acceptOrganizationInvitation(
  runtime: CommandRuntime,
  tx: Transaction,
  input: AcceptOrganizationInvitationInput,
): Promise<CommandResult<AcceptedOrganizationInvitationDto>> {
  return observe(
    runtime,
    { operation: 'AcceptOrganizationInvitation', aggregateType: 'organization_invitation' },
    async () => {
      if (!isRecord(input)) {
        throw new TypeError('AcceptOrganizationInvitation: input must be an object');
      }
      const actor = assertUserActor(input.actor, 'AcceptOrganizationInvitation');
      const body = readBody(input.body, ['token']);
      // a malformed secret cannot be valid: the same refusal as an unknown one (no enumeration)
      if (!isInvitationSecret(body.token)) throw new AppError(IDENTITY_INVITATION_NOT_VALID);
      const now = runtime.clock();
      const result = await runtime.store.runAcceptOrganizationInvitation(tx, {
        actor,
        secretHash: hashInvitationSecret(body.token),
        // no proven address matches no invitation: none is stored for an empty one
        inviteeDigest: invitationInviteeDigest(body.token, input.verifiedEmail ?? ''),
        now,
      });
      if (result.outcome === 'refused') throw result.error;
      const { invitation, membership, roles } = result.state;
      const userRef = { type: 'user' as const, id: actor.userId };
      await audit(runtime, tx, {
        actor: userRef,
        action: 'identity.organization_invitation.accept',
        resource: { type: 'organization_invitation', id: invitation.id },
        reason: ACCEPTANCE_REASON,
        before: { ...result.audit.before },
        after: {
          ...result.audit.after,
          organization_id: invitation.organizationId,
          organization_membership_id: membership.id,
        },
      });
      await audit(runtime, tx, {
        actor: userRef,
        action: 'identity.organization_membership.start',
        resource: { type: 'organization_membership', id: membership.id },
        reason: ACCEPTANCE_REASON,
        before: { state: 'none' },
        after: {
          state: 'active',
          organization_id: invitation.organizationId,
          user_id: actor.userId,
          invitation_id: invitation.id,
        },
      });
      for (const role of roles) {
        await audit(runtime, tx, {
          actor: userRef,
          action: 'identity.role_assignment.assign',
          resource: { type: 'role_assignment', id: role.assignmentId },
          reason: ACCEPTANCE_REASON,
          before: { id: role.assignmentId, state: 'none' },
          after: {
            id: role.assignmentId,
            state: 'active',
            user_id: actor.userId,
            role_key: role.roleKey,
            scope_type: 'organization',
            scope_id: invitation.organizationId,
          },
        });
      }
      const roleKeys = [...invitation.roleKeys];
      return appendCommandEvents(
        runtime,
        tx,
        userRef,
        {
          outcome: 'changed',
          aggregateId: invitation.id,
          data: Object.freeze({
            organization_invitation_id: invitation.id,
            organization_id: invitation.organizationId,
            organization_membership_id: membership.id,
            role_keys: Object.freeze(roleKeys),
            status: 'ACCEPTED' as const,
          }),
          event: {
            eventType: 'ORGANIZATION_INVITATION_ACCEPTED',
            aggregateType: 'organization_invitation',
            aggregateId: invitation.id,
            facts: {
              invitation_id: invitation.id,
              organization_id: invitation.organizationId,
              accepted_by_user_id: actor.userId,
              organization_membership_id: membership.id,
              role_keys: roleKeys,
            },
          },
          additionalEvents: [
            {
              eventType: 'ORGANIZATION_MEMBERSHIP_STARTED',
              aggregateType: 'organization_membership',
              aggregateId: membership.id,
              facts: {
                organization_membership_id: membership.id,
                organization_id: invitation.organizationId,
                user_id: actor.userId,
                invitation_id: invitation.id,
              },
            },
            ...roles.map((role) => ({
              eventType: 'ROLE_ASSIGNED',
              aggregateType: 'role_assignment',
              aggregateId: role.assignmentId,
              facts: {
                role_assignment_id: role.assignmentId,
                user_id: actor.userId,
                role_key: role.roleKey,
                scope_type: 'organization',
                scope_id: invitation.organizationId,
              },
            })),
          ],
        },
        userRef,
      );
    },
  );
}

export interface RevokeOrganizationInvitationInput {
  readonly actor: UserActor;
  readonly organizationId: string;
  readonly invitationId: string;
}

export function revokeOrganizationInvitation(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RevokeOrganizationInvitationInput,
): Promise<CommandResult<OrganizationInvitationDto>> {
  return observe(
    runtime,
    {
      operation: 'RevokeOrganizationInvitation',
      aggregateType: 'organization_invitation',
      ...(isRecord(input) && typeof input.invitationId === 'string'
        ? { aggregateId: input.invitationId }
        : {}),
    },
    async () => {
      if (!isRecord(input)) {
        throw new TypeError('RevokeOrganizationInvitation: input must be an object');
      }
      const actor = assertUserActor(input.actor, 'RevokeOrganizationInvitation');
      const organizationId = readPathId(input.organizationId, 'organization_id');
      const invitationId = readPathId(input.invitationId, 'organization_invitation_id');
      const result = await runtime.store.runRevokeOrganizationInvitation(tx, {
        actor,
        organizationId,
        invitationId,
        now: runtime.clock(),
      });
      if (result.outcome === 'refused') throw result.error;
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.organization_invitation.revoke',
        resource: { type: 'organization_invitation', id: invitationId },
        before: { ...result.audit.before },
        after: { ...result.audit.after, organization_id: organizationId },
      });
      return {
        outcome: 'changed',
        aggregateId: invitationId,
        data: invitationDto(result.state),
        event: null,
      };
    },
  );
}

export interface RemoveOrganizationMemberInput {
  readonly actor: UserActor;
  readonly organizationId: string;
  readonly membershipId: string;
  /** `{ reason? }`. */
  readonly body?: unknown;
}

export interface RemovedOrganizationMemberDto {
  readonly organization_membership_id: string;
  readonly organization_id: string;
  readonly state: 'ended';
  readonly revoked_role_keys: readonly string[];
}

export function removeOrganizationMember(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RemoveOrganizationMemberInput,
): Promise<CommandResult<RemovedOrganizationMemberDto>> {
  return observe(
    runtime,
    {
      operation: 'RemoveOrganizationMember',
      aggregateType: 'organization_membership',
      ...(isRecord(input) && typeof input.membershipId === 'string'
        ? { aggregateId: input.membershipId }
        : {}),
    },
    async () => {
      if (!isRecord(input))
        throw new TypeError('RemoveOrganizationMember: input must be an object');
      const actor = assertUserActor(input.actor, 'RemoveOrganizationMember');
      const organizationId = readPathId(input.organizationId, 'organization_id');
      const membershipId = readPathId(input.membershipId, 'organization_membership_id');
      const body = readBody(input.body, ['reason']);
      const reason = body.reason === undefined ? undefined : readReason(body);
      const result = await runtime.store.runRemoveOrganizationMember(tx, {
        actor,
        organizationId,
        membershipId,
      });
      if (result.outcome === 'refused') throw result.error;
      const { membership, revokedRoles } = result.state;
      const userRef = { type: 'user' as const, id: actor.userId };
      for (const role of revokedRoles) {
        await audit(runtime, tx, {
          actor: userRef,
          action: 'identity.role_assignment.revoke',
          resource: { type: 'role_assignment', id: role.assignmentId },
          ...(reason === undefined ? {} : { reason }),
          before: { id: role.assignmentId, state: 'active' },
          after: { id: role.assignmentId, state: 'ended', role_key: role.roleKey },
        });
      }
      await audit(runtime, tx, {
        actor: userRef,
        action: 'identity.organization_membership.end',
        resource: { type: 'organization_membership', id: membershipId },
        ...(reason === undefined ? {} : { reason }),
        before: { ...result.audit.before },
        after: {
          ...result.audit.after,
          organization_id: organizationId,
          user_id: membership.userId,
        },
      });
      return appendCommandEvents(
        runtime,
        tx,
        userRef,
        {
          outcome: 'changed',
          aggregateId: membershipId,
          data: Object.freeze({
            organization_membership_id: membershipId,
            organization_id: organizationId,
            state: 'ended' as const,
            revoked_role_keys: Object.freeze(revokedRoles.map((role) => role.roleKey)),
          }),
          event: {
            eventType: 'ORGANIZATION_MEMBERSHIP_ENDED',
            aggregateType: 'organization_membership',
            aggregateId: membershipId,
            facts: {
              organization_membership_id: membershipId,
              organization_id: organizationId,
              user_id: membership.userId,
              end_cause: 'removed',
            },
          },
          additionalEvents: revokedRoles.map((role) => ({
            eventType: 'ROLE_REVOKED',
            aggregateType: 'role_assignment',
            aggregateId: role.assignmentId,
            facts: {
              role_assignment_id: role.assignmentId,
              user_id: membership.userId,
              role_key: role.roleKey,
              scope_type: 'organization',
              scope_id: organizationId,
            },
          })),
        },
        userRef,
      );
    },
  );
}

export interface ChangeOrganizationMemberRolesInput {
  readonly actor: UserActor;
  readonly organizationId: string;
  readonly membershipId: string;
  /** `{ role_keys, reason? }`: the complete set of partner organization roles the member holds afterwards (R10: opaque keys). */
  readonly body: unknown;
}

export interface ChangedOrganizationMemberRolesDto {
  readonly organization_membership_id: string;
  readonly organization_id: string;
  readonly role_keys: readonly string[];
  readonly granted_role_keys: readonly string[];
  readonly revoked_role_keys: readonly string[];
}

/**
 * `ChangeOrganizationMemberRoles` (FIX-CON-011): sets the complete set of partner roles an active
 * member holds in the organization, in one transaction. The roles are opaque keys looked up in the
 * role catalog (ADR-0012 R10); each must be an organization role of a partner, the same rule as an
 * invitation. At least one role remains (removing a member is `RemoveOrganizationMember`). The
 * last administrator is never demoted: the runner refuses with `IDENTITY_ORGANIZATION_ADMIN_REQUIRED`
 * when the change would leave the organization with no active administrator, and the database
 * backstop (`organization_admin_last_check`) fires under the same advisory lock for a race. Access
 * changes on the member's next request, because the authoriser reads current rows (R2).
 */
export function changeOrganizationMemberRoles(
  runtime: CommandRuntime,
  tx: Transaction,
  input: ChangeOrganizationMemberRolesInput,
): Promise<CommandResult<ChangedOrganizationMemberRolesDto>> {
  return observe(
    runtime,
    {
      operation: 'ChangeOrganizationMemberRoles',
      aggregateType: 'organization_membership',
      ...(isRecord(input) && typeof input.membershipId === 'string'
        ? { aggregateId: input.membershipId }
        : {}),
    },
    async () => {
      if (!isRecord(input)) {
        throw new TypeError('ChangeOrganizationMemberRoles: input must be an object');
      }
      const actor = assertUserActor(input.actor, 'ChangeOrganizationMemberRoles');
      const organizationId = readPathId(input.organizationId, 'organization_id');
      const membershipId = readPathId(input.membershipId, 'organization_membership_id');
      const body = readBody(input.body, ['role_keys', 'reason']);
      const roleKeys = readRoleKeys(body.role_keys);
      const reason = body.reason === undefined ? undefined : readReason(body);
      const result = await runtime.store.runChangeOrganizationMemberRoles(tx, {
        actor,
        organizationId,
        membershipId,
        roleKeys,
      });
      if (result.outcome === 'refused') throw result.error;
      const { membership, granted, revoked, roleKeys: held } = result.state;
      const dto = Object.freeze({
        organization_membership_id: membershipId,
        organization_id: organizationId,
        role_keys: Object.freeze([...held]),
        granted_role_keys: Object.freeze(granted.map((role) => role.roleKey)),
        revoked_role_keys: Object.freeze(revoked.map((role) => role.roleKey)),
      });
      // nothing changed: no audit row and no event, the stored answer says so
      if (granted.length === 0 && revoked.length === 0) {
        return { outcome: 'unchanged', aggregateId: membershipId, data: dto, event: null };
      }
      const userRef = { type: 'user' as const, id: actor.userId };
      for (const role of granted) {
        await audit(runtime, tx, {
          actor: userRef,
          action: 'identity.role_assignment.assign',
          resource: { type: 'role_assignment', id: role.assignmentId },
          ...(reason === undefined ? {} : { reason }),
          before: { id: role.assignmentId, state: 'none' },
          after: {
            id: role.assignmentId,
            state: 'active',
            user_id: membership.userId,
            role_key: role.roleKey,
            scope_type: 'organization',
            scope_id: organizationId,
          },
        });
      }
      for (const role of revoked) {
        await audit(runtime, tx, {
          actor: userRef,
          action: 'identity.role_assignment.revoke',
          resource: { type: 'role_assignment', id: role.assignmentId },
          ...(reason === undefined ? {} : { reason }),
          before: { id: role.assignmentId, state: 'active' },
          after: { id: role.assignmentId, state: 'ended', role_key: role.roleKey },
        });
      }
      const events = [
        ...granted.map((role) => ({
          eventType: 'ROLE_ASSIGNED',
          aggregateType: 'role_assignment',
          aggregateId: role.assignmentId,
          facts: {
            role_assignment_id: role.assignmentId,
            user_id: membership.userId,
            role_key: role.roleKey,
            scope_type: 'organization',
            scope_id: organizationId,
          },
        })),
        ...revoked.map((role) => ({
          eventType: 'ROLE_REVOKED',
          aggregateType: 'role_assignment',
          aggregateId: role.assignmentId,
          facts: {
            role_assignment_id: role.assignmentId,
            user_id: membership.userId,
            role_key: role.roleKey,
            scope_type: 'organization',
            scope_id: organizationId,
          },
        })),
      ];
      const [first, ...rest] = events;
      if (first === undefined) throw new Error('ChangeOrganizationMemberRoles: no event to write');
      return appendCommandEvents(
        runtime,
        tx,
        userRef,
        {
          outcome: 'changed',
          aggregateId: membershipId,
          data: dto,
          event: first,
          additionalEvents: rest,
        },
        userRef,
      );
    },
  );
}
