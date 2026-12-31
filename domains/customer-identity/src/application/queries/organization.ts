import type { Database } from '@fixora/platform-database';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  hashInvitationSecret,
  isInvitationSecret,
} from '../../domain/value-objects/invitation-secret.js';
import { organizationRepository } from '../../infrastructure/repositories/organization-repository.js';
import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId, readQueryPathId } from './query-support.js';

/**
 * `GetOrganizationMemberships` (specification section 8) and the organization member list for the
 * contractor app (FIX-ID-007 AC-10): purpose-built DTOs, active memberships only, role keys as
 * opaque strings (ADR-0012 R10). The own list is authorised by the acting user (`GET /me/...`); the
 * member list is authorised against the organization (`organization-member.list`, resource type
 * `organization`), whose id the route confirmed through the Supply facade. Neither reads the
 * `supply` schema, and neither returns a person's contact details: this domain holds none.
 */

export const ORGANIZATION_MEMBERSHIP_LIST = declareIdentityPermission({
  key: 'organization-membership.list',
  description: "List the acting user's own organization memberships (GetOrganizationMemberships).",
});

export const ORGANIZATION_MEMBER_LIST = declareIdentityPermission({
  key: 'organization-member.list',
  resourceType: 'organization',
  description: 'List the members of an organization (ListOrganizationMembers).',
});

export interface OrganizationMembershipDto {
  readonly organization_membership_id: string;
  readonly organization_id: string;
  readonly started_at: string;
  readonly role_keys: readonly string[];
}

export interface OrganizationMembershipsDto {
  readonly user_id: string;
  readonly memberships: readonly OrganizationMembershipDto[];
}

export interface OrganizationMemberDto {
  readonly organization_membership_id: string;
  readonly user_id: string;
  readonly started_at: string;
  readonly role_keys: readonly string[];
}

export interface OrganizationMembersDto {
  readonly organization_id: string;
  readonly members: readonly OrganizationMemberDto[];
}

export async function getOrganizationMemberships(
  database: Database,
  userId: string,
): Promise<OrganizationMembershipsDto> {
  const id = assertUserId(userId, 'GetOrganizationMemberships');
  const { memberships, roles } = await database.transaction(async (tx) => ({
    memberships: await organizationRepository.listUserMemberships(tx, id),
    roles: await organizationRepository.listUserOrganizationRoles(tx, id),
  }));
  return Object.freeze({
    user_id: id,
    memberships: Object.freeze(
      memberships.map((membership) =>
        Object.freeze({
          organization_membership_id: membership.id,
          organization_id: membership.organizationId,
          started_at: membership.startedAt.toISOString(),
          role_keys: Object.freeze(
            roles
              .filter((role) => role.organizationId === membership.organizationId)
              .map((role) => role.roleKey),
          ),
        }),
      ),
    ),
  });
}

export async function listOrganizationMembers(
  database: Database,
  organizationId: string,
): Promise<OrganizationMembersDto> {
  const id = readQueryPathId(organizationId, 'organization_id');
  const { members, roles } = await database.transaction(async (tx) => ({
    members: await organizationRepository.listOrganizationMembers(tx, id),
    roles: await organizationRepository.listOrganizationRoles(tx, id, null),
  }));
  return Object.freeze({
    organization_id: id,
    members: Object.freeze(
      members.map((member) =>
        Object.freeze({
          organization_membership_id: member.id,
          user_id: member.userId,
          started_at: member.startedAt.toISOString(),
          role_keys: Object.freeze(
            roles.filter((role) => role.userId === member.userId).map((role) => role.roleKey),
          ),
        }),
      ),
    ),
  });
}

/**
 * The organization an invitation secret names, for the acceptance route's confirmation through the
 * Supply facade before the transaction opens; `undefined` for a malformed or unknown secret. Any
 * invitation status answers: the command, not this lookup, decides validity.
 */
export async function findOrganizationOfInvitationSecret(
  database: Database,
  secret: unknown,
): Promise<string | undefined> {
  if (!isInvitationSecret(secret)) return undefined;
  const organizationId = await database.transaction((tx) =>
    organizationRepository.findOrganizationOfSecretHash(tx, hashInvitationSecret(secret)),
  );
  return isUuid(organizationId) ? organizationId : undefined;
}

/**
 * `ListOrganizationAdministrators` (FIX-CON-013 Part 3), for the public facade only: the accounts that administer
 * this company now. The role stays inside this domain (ADR-0012 R16); an unknown company has none.
 */
export async function listOrganizationAdministrators(
  database: Database,
  organizationId: string,
): Promise<readonly string[]> {
  if (!isUuid(organizationId)) {
    throw new TypeError('ListOrganizationAdministrators: organizationId must be a uuid');
  }
  return database.transaction((tx) =>
    organizationRepository.listCurrentAdministrators(tx, organizationId),
  );
}
