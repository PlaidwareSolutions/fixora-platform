import type { QueryRow, Transaction } from '@fixora/platform-database';

import { stateInvalid } from '../../domain/state-machines/transition.js';
import { assertTransaction } from './sql.js';

/**
 * The staff administration reads (FIX-ID-009 plan decisions D-6, D-7, D-9) over `identity.users`,
 * `identity.role_assignments` and `identity.roles`, and the exact email lookup over
 * `identity.contact_addresses`. Every statement selects identifiers, status, instants and role
 * facts only: no contact address, provider subject or household is read here except the lookup's
 * bound comparison, which returns user ids. Keyset pages are ordered by id. Statements bind every
 * value and log nothing.
 */

export interface StaffUserRow {
  readonly id: string;
  readonly status: string;
  readonly statusChangedAt: Date;
  readonly createdAt: Date;
  readonly erased: boolean;
  readonly version: number;
}

export interface StaffAssignmentRow {
  readonly id: string;
  readonly userId: string;
  readonly roleKey: string;
  readonly roleKind: string;
  readonly scopeType: string;
  readonly scopeId: string | null;
  readonly assignedAt: Date;
  readonly revokedAt: Date | null;
}

interface UserRow extends QueryRow {
  readonly id: string;
  readonly status: string;
  readonly status_changed_at: Date;
  readonly created_at: Date;
  readonly erased: boolean;
  readonly version: number;
}

interface AssignmentRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly role_key: string;
  readonly role_kind: string;
  readonly scope_type: string;
  readonly scope_id: string | null;
  readonly assigned_at: Date;
  readonly revoked_at: Date | null;
}

const USER_COLUMNS =
  'u.id, u.status, u.status_changed_at, u.created_at, u.erased_at IS NOT NULL AS erased, u.version';
const ASSIGNMENT_COLUMNS =
  'ra.id, ra.user_id, r.key AS role_key, r.kind AS role_kind, ra.scope_type, ra.scope_id, ra.assigned_at, ra.revoked_at';

export const LIST_STAFF_USERS_SQL = `SELECT ${USER_COLUMNS} FROM identity.users u WHERE ($1::text IS NULL OR u.status = $1) AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM identity.role_assignments ra JOIN identity.roles r ON r.id = ra.role_id WHERE ra.user_id = u.id AND ra.revoked_at IS NULL AND r.key = $2)) AND ($3::uuid IS NULL OR u.id > $3) ORDER BY u.id LIMIT $4`;
export const SELECT_STAFF_USERS_BY_ID_SQL = `SELECT ${USER_COLUMNS} FROM identity.users u WHERE u.id = ANY($1::uuid[]) ORDER BY u.id`;
export const SELECT_ACTIVE_ASSIGNMENTS_OF_SQL = `SELECT ${ASSIGNMENT_COLUMNS} FROM identity.role_assignments ra JOIN identity.roles r ON r.id = ra.role_id WHERE ra.user_id = ANY($1::uuid[]) AND ra.revoked_at IS NULL ORDER BY ra.user_id, ra.assigned_at, ra.id`;
export const LIST_ASSIGNMENTS_SQL = `SELECT ${ASSIGNMENT_COLUMNS} FROM identity.role_assignments ra JOIN identity.roles r ON r.id = ra.role_id WHERE ($1::uuid IS NULL OR ra.user_id = $1) AND ($2::text IS NULL OR r.key = $2) AND ($3::boolean OR ra.revoked_at IS NULL) AND ($4::uuid IS NULL OR ra.id > $4) ORDER BY ra.id LIMIT $5`;
// the address is a bound comparison only; the statement returns user ids, never an address
// (G-ID-009-6)
export const FIND_USER_IDS_BY_EMAIL_SQL =
  "SELECT DISTINCT user_id FROM identity.contact_addresses WHERE channel = 'email' AND address = $1 AND state = 'VERIFIED' ORDER BY user_id LIMIT $2";

function toUser(row: UserRow): StaffUserRow {
  return Object.freeze({
    id: row.id,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    createdAt: row.created_at,
    erased: row.erased,
    version: row.version,
  });
}

function toAssignment(row: AssignmentRow): StaffAssignmentRow {
  if ((row.scope_type === 'platform') !== (row.scope_id === null)) stateInvalid();
  return Object.freeze({
    id: row.id,
    userId: row.user_id,
    roleKey: row.role_key,
    roleKind: row.role_kind,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    assignedAt: row.assigned_at,
    revokedAt: row.revoked_at,
  });
}

export const staffReadRepository = Object.freeze({
  async listUsers(
    tx: Transaction,
    input: {
      readonly status: string | null;
      readonly roleKey: string | null;
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<readonly StaffUserRow[]> {
    assertTransaction(tx, 'ListUsers');
    const result = await tx.query<UserRow>(LIST_STAFF_USERS_SQL, [
      input.status,
      input.roleKey,
      input.after,
      input.limit,
    ]);
    return Object.freeze(result.rows.map(toUser));
  },

  async usersById(tx: Transaction, ids: readonly string[]): Promise<readonly StaffUserRow[]> {
    if (ids.length === 0) return Object.freeze([]);
    const result = await tx.query<UserRow>(SELECT_STAFF_USERS_BY_ID_SQL, [ids]);
    return Object.freeze(result.rows.map(toUser));
  },

  async activeAssignmentsOf(
    tx: Transaction,
    userIds: readonly string[],
  ): Promise<readonly StaffAssignmentRow[]> {
    if (userIds.length === 0) return Object.freeze([]);
    const result = await tx.query<AssignmentRow>(SELECT_ACTIVE_ASSIGNMENTS_OF_SQL, [userIds]);
    return Object.freeze(result.rows.map(toAssignment));
  },

  async listAssignments(
    tx: Transaction,
    input: {
      readonly userId: string | null;
      readonly roleKey: string | null;
      readonly includeRevoked: boolean;
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<readonly StaffAssignmentRow[]> {
    assertTransaction(tx, 'ListRoleAssignments');
    const result = await tx.query<AssignmentRow>(LIST_ASSIGNMENTS_SQL, [
      input.userId,
      input.roleKey,
      input.includeRevoked,
      input.after,
      input.limit,
    ]);
    return Object.freeze(result.rows.map(toAssignment));
  },

  async userIdsByEmail(
    tx: Transaction,
    address: string,
    limit: number,
  ): Promise<readonly string[]> {
    assertTransaction(tx, 'FindUsersByEmail');
    const result = await tx.query<{ user_id: string }>(FIND_USER_IDS_BY_EMAIL_SQL, [
      address,
      limit,
    ]);
    return Object.freeze(result.rows.map((row) => row.user_id));
  },
});
