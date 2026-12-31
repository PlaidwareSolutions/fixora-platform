import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type {
  OrganizationInvitationState,
  OrganizationMembership,
} from '../../domain/aggregates/organization.js';
import { isOrganizationInvitationStatus } from '../../domain/aggregates/organization.js';
import { IDENTITY_WRITE_REJECTED } from '../../domain/errors/identity-errors.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { assertTransaction, assertUuid, onlyRow, write } from './sql.js';

/**
 * The organization repository (FIX-ID-007) over `identity.organization_memberships` and
 * `identity.organization_invitations`. Every statement names only `identity` tables and binds every
 * value; the organization id is an opaque uuid (`supply.contractors.id`) that is never joined to a
 * table outside `identity`. The acceptance secret is looked up only by its hash and the hash never
 * leaves this module in a returned state. Loads for a change take `FOR UPDATE`, so two commands on
 * one row (two removals, an acceptance and a revocation) serialise and the second reads the first's
 * committed row.
 */

interface MembershipRow extends QueryRow {
  readonly id: string;
  readonly organization_id: string;
  readonly user_id: string;
  readonly started_at: Date;
  readonly ended_at: Date | null;
  readonly version: number;
}

interface InvitationRow extends QueryRow {
  readonly id: string;
  readonly organization_id: string;
  readonly role_keys: readonly string[];
  readonly invited_by_user_id: string;
  readonly status: string;
  readonly expires_at: Date;
  readonly sent_at: Date | null;
  readonly accepted_at: Date | null;
  readonly accepted_by_user_id: string | null;
  readonly revoked_at: Date | null;
  readonly version: number;
}

const MEMBERSHIP_COLUMNS = 'id, organization_id, user_id, started_at, ended_at, version';
const INVITATION_COLUMNS =
  'id, organization_id, role_keys, invited_by_user_id, status, expires_at, sent_at, accepted_at, accepted_by_user_id, revoked_at, version';

export const INSERT_MEMBERSHIP_SQL = `INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) RETURNING ${MEMBERSHIP_COLUMNS}`;
export const SELECT_MEMBERSHIP_FOR_UPDATE_SQL = `SELECT ${MEMBERSHIP_COLUMNS} FROM identity.organization_memberships WHERE id = $1 FOR UPDATE`;
export const SELECT_MEMBERSHIP_SQL = `SELECT ${MEMBERSHIP_COLUMNS} FROM identity.organization_memberships WHERE id = $1`;
export const LOCK_USER_MEMBERSHIPS_SQL = `SELECT ${MEMBERSHIP_COLUMNS} FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL ORDER BY id FOR UPDATE`;
export const SELECT_ACTIVE_MEMBERSHIP_SQL = `SELECT ${MEMBERSHIP_COLUMNS} FROM identity.organization_memberships WHERE organization_id = $1 AND user_id = $2 AND ended_at IS NULL`;
// now() is the ending transaction's start, which can predate a membership another transaction
// committed since; GREATEST keeps organization_memberships_ended_at_check true.
export const END_MEMBERSHIP_SQL =
  'UPDATE identity.organization_memberships SET ended_at = GREATEST(now(), started_at), version = version + 1, updated_at = now() WHERE id = $1 AND ended_at IS NULL RETURNING id';
export const SELECT_USER_MEMBERSHIPS_SQL = `SELECT ${MEMBERSHIP_COLUMNS} FROM identity.organization_memberships WHERE user_id = $1 AND ended_at IS NULL ORDER BY started_at, id`;
export const SELECT_ORGANIZATION_MEMBERS_SQL = `SELECT ${MEMBERSHIP_COLUMNS} FROM identity.organization_memberships WHERE organization_id = $1 AND ended_at IS NULL ORDER BY started_at, id`;
// the role keys a user holds in one organization (active assignments only); the keys are opaque
export const SELECT_ORGANIZATION_ROLES_SQL =
  "SELECT a.id AS assignment_id, a.user_id, r.key AS role_key FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.scope_type = 'organization' AND a.scope_id = $1 AND a.revoked_at IS NULL AND ($2::uuid IS NULL OR a.user_id = $2) ORDER BY a.assigned_at, a.id";
export const SELECT_USER_ORGANIZATION_ROLES_SQL =
  "SELECT a.id AS assignment_id, a.scope_id AS organization_id, r.key AS role_key FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.user_id = $1 AND a.scope_type = 'organization' AND a.revoked_at IS NULL ORDER BY a.assigned_at, a.id";
export const SELECT_ACTIVE_ADMINS_SQL =
  "SELECT a.user_id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE r.key = 'contractor_admin' AND a.scope_type = 'organization' AND a.scope_id = $1 AND a.revoked_at IS NULL ORDER BY a.assigned_at, a.id";

// FIX-CON-013 Part 3: who administers the company now. A suspended, closed or erased account does not count; that a
// membership ends only after its roles is the table's own rule (organization_memberships_end_guard).
export const SELECT_CURRENT_ADMINISTRATORS_SQL =
  "SELECT a.user_id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id JOIN identity.users u ON u.id = a.user_id AND u.status = 'ACTIVE' AND u.erased_at IS NULL WHERE r.key = 'contractor_admin' AND a.scope_type = 'organization' AND a.scope_id = $1 AND a.revoked_at IS NULL ORDER BY a.user_id";

export const INSERT_INVITATION_SQL = `INSERT INTO identity.organization_invitations (organization_id, role_keys, invited_by_user_id, secret_hash, status, expires_at) VALUES ($1, $2, $3, $4, 'CREATED', $5) RETURNING ${INVITATION_COLUMNS}`;
export const SELECT_INVITATION_FOR_UPDATE_SQL = `SELECT ${INVITATION_COLUMNS} FROM identity.organization_invitations WHERE id = $1 FOR UPDATE`;
export const SELECT_INVITATION_BY_HASH_FOR_UPDATE_SQL = `SELECT ${INVITATION_COLUMNS} FROM identity.organization_invitations WHERE secret_hash = $1 FOR UPDATE`;
export const SELECT_ORGANIZATION_OF_HASH_SQL =
  'SELECT organization_id FROM identity.organization_invitations WHERE secret_hash = $1';
export const SAVE_INVITATION_SQL =
  'UPDATE identity.organization_invitations SET status = $2, sent_at = $3, accepted_at = $4, accepted_by_user_id = $5, revoked_at = $6, version = version + 1, updated_at = now() WHERE id = $1 AND version = $7 RETURNING version';
export const SELECT_EXPIRABLE_INVITATIONS_SQL =
  "SELECT id FROM identity.organization_invitations WHERE status = 'SENT' AND expires_at <= $1 ORDER BY expires_at, id LIMIT $2";
export const SELECT_PENDING_OF_INVITER_SQL =
  "SELECT id FROM identity.organization_invitations WHERE invited_by_user_id = $1 AND status IN ('CREATED', 'SENT') ORDER BY id FOR UPDATE";

function toMembership(row: MembershipRow): OrganizationMembership {
  return Object.freeze({
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    version: row.version,
  });
}

function toInvitation(row: InvitationRow): OrganizationInvitationState {
  if (!isOrganizationInvitationStatus(row.status)) return stateInvalid();
  return Object.freeze({
    id: row.id,
    organizationId: row.organization_id,
    roleKeys: Object.freeze([...row.role_keys]),
    invitedByUserId: row.invited_by_user_id,
    status: row.status,
    expiresAt: row.expires_at,
    sentAt: row.sent_at,
    acceptedAt: row.accepted_at,
    acceptedByUserId: row.accepted_by_user_id,
    revokedAt: row.revoked_at,
    version: row.version,
  });
}

export interface OrganizationRoleRow {
  readonly assignmentId: string;
  readonly userId: string;
  readonly roleKey: string;
}

export interface NewOrganizationInvitation {
  readonly organizationId: string;
  readonly roleKeys: readonly string[];
  readonly invitedByUserId: string;
  readonly secretHash: string;
  readonly expiresAt: Date;
}

export const organizationRepository = Object.freeze({
  async insertMembership(
    tx: Transaction,
    input: { readonly organizationId: string; readonly userId: string },
  ): Promise<OrganizationMembership> {
    const operation = 'insertMembership';
    assertTransaction(tx, operation);
    const organizationId = assertUuid(input.organizationId, operation, 'organizationId');
    const userId = assertUuid(input.userId, operation, 'userId');
    const result = await write<MembershipRow>(tx, INSERT_MEMBERSHIP_SQL, [organizationId, userId]);
    return toMembership(onlyRow(result, operation));
  },

  /** Locks the membership row; any state, so a repeated removal reads the ended row. */
  async loadMembershipForUpdate(
    tx: Transaction,
    membershipId: string,
  ): Promise<OrganizationMembership | undefined> {
    const operation = 'loadMembershipForUpdate';
    assertTransaction(tx, operation);
    assertUuid(membershipId, operation, 'membershipId');
    const row = (await tx.query<MembershipRow>(SELECT_MEMBERSHIP_FOR_UPDATE_SQL, [membershipId]))
      .rows[0];
    return row === undefined ? undefined : toMembership(row);
  },

  async findMembership(
    tx: Transaction,
    membershipId: string,
  ): Promise<OrganizationMembership | undefined> {
    const operation = 'findMembership';
    assertTransaction(tx, operation);
    assertUuid(membershipId, operation, 'membershipId');
    const row = (await tx.query<MembershipRow>(SELECT_MEMBERSHIP_SQL, [membershipId])).rows[0];
    return row === undefined ? undefined : toMembership(row);
  },

  /** The user's active memberships, locked in id order, for the closure of their account. */
  async lockUserMemberships(
    tx: Transaction,
    userId: string,
  ): Promise<readonly OrganizationMembership[]> {
    const operation = 'lockUserMemberships';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const rows = (await tx.query<MembershipRow>(LOCK_USER_MEMBERSHIPS_SQL, [userId])).rows;
    return Object.freeze(rows.map(toMembership));
  },

  async findActiveMembership(
    tx: Transaction,
    organizationId: string,
    userId: string,
  ): Promise<OrganizationMembership | undefined> {
    const operation = 'findActiveMembership';
    assertTransaction(tx, operation);
    const row = (
      await tx.query<MembershipRow>(SELECT_ACTIVE_MEMBERSHIP_SQL, [
        assertUuid(organizationId, operation, 'organizationId'),
        assertUuid(userId, operation, 'userId'),
      ])
    ).rows[0];
    return row === undefined ? undefined : toMembership(row);
  },

  async endMembership(tx: Transaction, membershipId: string): Promise<'ended' | 'already-ended'> {
    const operation = 'endMembership';
    assertTransaction(tx, operation);
    assertUuid(membershipId, operation, 'membershipId');
    return (await write(tx, END_MEMBERSHIP_SQL, [membershipId])).rowCount === 1
      ? 'ended'
      : 'already-ended';
  },

  async listUserMemberships(
    tx: Transaction,
    userId: string,
  ): Promise<readonly OrganizationMembership[]> {
    assertTransaction(tx, 'listUserMemberships');
    assertUuid(userId, 'listUserMemberships', 'userId');
    const rows = (await tx.query<MembershipRow>(SELECT_USER_MEMBERSHIPS_SQL, [userId])).rows;
    return Object.freeze(rows.map(toMembership));
  },

  async listOrganizationMembers(
    tx: Transaction,
    organizationId: string,
  ): Promise<readonly OrganizationMembership[]> {
    assertTransaction(tx, 'listOrganizationMembers');
    assertUuid(organizationId, 'listOrganizationMembers', 'organizationId');
    const rows = (await tx.query<MembershipRow>(SELECT_ORGANIZATION_MEMBERS_SQL, [organizationId]))
      .rows;
    return Object.freeze(rows.map(toMembership));
  },

  /** Active assignments inside one organization, of one user or of all members. */
  async listOrganizationRoles(
    tx: Transaction,
    organizationId: string,
    userId: string | null,
  ): Promise<readonly OrganizationRoleRow[]> {
    const operation = 'listOrganizationRoles';
    assertTransaction(tx, operation);
    assertUuid(organizationId, operation, 'organizationId');
    if (userId !== null) assertUuid(userId, operation, 'userId');
    const rows = (
      await tx.query<{ assignment_id: string; user_id: string; role_key: string }>(
        SELECT_ORGANIZATION_ROLES_SQL,
        [organizationId, userId],
      )
    ).rows;
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          assignmentId: row.assignment_id,
          userId: row.user_id,
          roleKey: row.role_key,
        }),
      ),
    );
  },

  async listUserOrganizationRoles(
    tx: Transaction,
    userId: string,
  ): Promise<readonly { assignmentId: string; organizationId: string; roleKey: string }[]> {
    assertTransaction(tx, 'listUserOrganizationRoles');
    assertUuid(userId, 'listUserOrganizationRoles', 'userId');
    const rows = (
      await tx.query<{ assignment_id: string; organization_id: string; role_key: string }>(
        SELECT_USER_ORGANIZATION_ROLES_SQL,
        [userId],
      )
    ).rows;
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          assignmentId: row.assignment_id,
          organizationId: row.organization_id,
          roleKey: row.role_key,
        }),
      ),
    );
  },

  /** The users holding `contractor_admin` in the organization (several are allowed, founder round 8). */
  async listActiveAdmins(tx: Transaction, organizationId: string): Promise<readonly string[]> {
    assertTransaction(tx, 'listActiveAdmins');
    assertUuid(organizationId, 'listActiveAdmins', 'organizationId');
    const rows = (await tx.query<{ user_id: string }>(SELECT_ACTIVE_ADMINS_SQL, [organizationId]))
      .rows;
    return Object.freeze(rows.map((row) => row.user_id));
  },

  /** The accounts that administer the company now (FIX-CON-013 Part 3), in a fixed order. */
  async listCurrentAdministrators(
    tx: Transaction,
    organizationId: string,
  ): Promise<readonly string[]> {
    assertTransaction(tx, 'listCurrentAdministrators');
    assertUuid(organizationId, 'listCurrentAdministrators', 'organizationId');
    const { rows } = await tx.query<{ user_id: string }>(SELECT_CURRENT_ADMINISTRATORS_SQL, [
      organizationId,
    ]);
    return Object.freeze(rows.map((row) => row.user_id));
  },

  async insertInvitation(
    tx: Transaction,
    input: NewOrganizationInvitation,
  ): Promise<OrganizationInvitationState> {
    const operation = 'insertInvitation';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const organizationId = assertUuid(input.organizationId, operation, 'organizationId');
    const invitedBy = assertUuid(input.invitedByUserId, operation, 'invitedByUserId');
    if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime())) {
      throw new TypeError(`${operation}: expiresAt must be a valid Date`);
    }
    const result = await write<InvitationRow>(tx, INSERT_INVITATION_SQL, [
      organizationId,
      [...input.roleKeys],
      invitedBy,
      input.secretHash,
      input.expiresAt,
    ]);
    return toInvitation(onlyRow(result, operation));
  },

  async loadInvitationForUpdate(
    tx: Transaction,
    invitationId: string,
  ): Promise<OrganizationInvitationState | undefined> {
    const operation = 'loadInvitationForUpdate';
    assertTransaction(tx, operation);
    assertUuid(invitationId, operation, 'invitationId');
    const row = (await tx.query<InvitationRow>(SELECT_INVITATION_FOR_UPDATE_SQL, [invitationId]))
      .rows[0];
    return row === undefined ? undefined : toInvitation(row);
  },

  /** Looks an invitation up by the hash of its secret and locks it; the hash is never returned. */
  async loadInvitationBySecretHashForUpdate(
    tx: Transaction,
    secretHash: string,
  ): Promise<OrganizationInvitationState | undefined> {
    assertTransaction(tx, 'loadInvitationBySecretHashForUpdate');
    const row = (
      await tx.query<InvitationRow>(SELECT_INVITATION_BY_HASH_FOR_UPDATE_SQL, [secretHash])
    ).rows[0];
    return row === undefined ? undefined : toInvitation(row);
  },

  /** The organization an invitation names, by the hash of its secret; any status. */
  async findOrganizationOfSecretHash(
    tx: Transaction,
    secretHash: string,
  ): Promise<string | undefined> {
    assertTransaction(tx, 'findOrganizationOfSecretHash');
    const row = (
      await tx.query<{ organization_id: string }>(SELECT_ORGANIZATION_OF_HASH_SQL, [secretHash])
    ).rows[0];
    return row?.organization_id;
  },

  /** Saves a transitioned invitation at the version read; a stale or missing row is a programming error. */
  async saveInvitation(tx: Transaction, next: OrganizationInvitationState): Promise<number> {
    const operation = 'saveInvitation';
    assertTransaction(tx, operation);
    const result = await write<{ version: number }>(tx, SAVE_INVITATION_SQL, [
      assertUuid(next.id, operation, 'id'),
      next.status,
      next.sentAt,
      next.acceptedAt,
      next.acceptedByUserId,
      next.revokedAt,
      next.version,
    ]);
    const row = result.rows[0];
    if (row === undefined) throw new AppError(IDENTITY_WRITE_REJECTED);
    return row.version;
  },

  async listExpirableInvitations(
    tx: Transaction,
    now: Date,
    limit: number,
  ): Promise<readonly string[]> {
    assertTransaction(tx, 'listExpirableInvitations');
    const rows = (await tx.query<{ id: string }>(SELECT_EXPIRABLE_INVITATIONS_SQL, [now, limit]))
      .rows;
    return Object.freeze(rows.map((row) => row.id));
  },

  /** The pending (CREATED or SENT) invitations a user created, locked, for the closure of their account. */
  async lockPendingInvitationsOf(tx: Transaction, userId: string): Promise<readonly string[]> {
    assertTransaction(tx, 'lockPendingInvitationsOf');
    assertUuid(userId, 'lockPendingInvitationsOf', 'userId');
    const rows = (await tx.query<{ id: string }>(SELECT_PENDING_OF_INVITER_SQL, [userId])).rows;
    return Object.freeze(rows.map((row) => row.id));
  },
});
