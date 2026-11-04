import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type {
  AssignmentOutcome,
  NewPermission,
  NewRole,
  NewRoleAssignment,
  Permission,
  RevokeAssignmentOutcome,
  Role,
  RoleAssignment,
  RoleAssignmentFacts,
  RoleCatalogRepository,
  RoleKind,
  RoleScope,
  ScopeType,
} from '../../domain/aggregates/role-catalog.js';
import { isPermissionKey, isRoleKind, isScopeType } from '../../domain/aggregates/role-catalog.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { isSnakeKey, isUuid } from '../../domain/value-objects/identifiers.js';
import { assertTransaction, assertUuid, onlyRow, write } from './sql.js';

/**
 * The Role catalog repository (FIX-ID-001, decisions D5, D6 and D11; ADR-0012 R8 to R18) over
 * `identity.roles`, `identity.permissions`, `identity.role_permissions` and
 * `identity.role_assignments`. See `RoleCatalogRepository`.
 */

interface RoleRow extends QueryRow {
  readonly id: string;
  readonly key: string;
  readonly kind: RoleKind;
  readonly scope_type: ScopeType;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface PermissionRow extends QueryRow {
  readonly id: string;
  readonly key: string;
  readonly resource_type: string | null;
  readonly recovery_allowed: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface AssignmentRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly role_id: string;
  /** Read as text: an unknown value fails closed in `toAssignment` (D10). */
  readonly scope_type: string;
  readonly scope_id: string | null;
  readonly assigned_at: Date;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const ROLE_COLUMNS = 'id, key, kind, scope_type, created_at, updated_at';
const PERMISSION_COLUMNS = 'id, key, resource_type, recovery_allowed, created_at, updated_at';
const ASSIGNMENT_COLUMNS =
  'id, user_id, role_id, scope_type, scope_id, assigned_at, revoked_at, created_at, updated_at';

export const SELECT_ROLES_SQL = `SELECT ${ROLE_COLUMNS} FROM identity.roles ORDER BY key`;
export const SELECT_ROLE_BY_KEY_SQL = `SELECT ${ROLE_COLUMNS} FROM identity.roles WHERE key = $1`;
export const INSERT_ROLE_SQL = `INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, $2, $3) RETURNING ${ROLE_COLUMNS}`;
export const SELECT_PERMISSION_BY_KEY_SQL = `SELECT ${PERMISSION_COLUMNS} FROM identity.permissions WHERE key = $1`;
export const INSERT_PERMISSION_SQL = `INSERT INTO identity.permissions (key, resource_type, recovery_allowed) VALUES ($1, $2, $3) RETURNING ${PERMISSION_COLUMNS}`;
export const INSERT_ROLE_PERMISSION_SQL =
  'INSERT INTO identity.role_permissions (role_id, permission_id) VALUES ($1, $2) ON CONFLICT (role_id, permission_id) DO NOTHING';
export const SELECT_ROLE_PERMISSIONS_SQL =
  'SELECT p.id, p.key, p.resource_type, p.recovery_allowed, p.created_at, p.updated_at FROM identity.role_permissions rp JOIN identity.permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1 ORDER BY p.key';
export const INSERT_ASSIGNMENT_SQL =
  'INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, role_id, scope_id) WHERE revoked_at IS NULL DO NOTHING RETURNING id';
export const SELECT_ACTIVE_ASSIGNMENT_SQL =
  'SELECT id FROM identity.role_assignments WHERE user_id = $1 AND role_id = $2 AND scope_id IS NOT DISTINCT FROM $3 AND revoked_at IS NULL';
// now() is the revoking transaction's start, which can predate an assignment another transaction
// committed since; GREATEST keeps role_assignments_revoked_at_check true for that assignment.
export const REVOKE_ASSIGNMENT_SQL =
  'UPDATE identity.role_assignments SET revoked_at = GREATEST(now(), assigned_at), updated_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id';
export const SELECT_ASSIGNMENT_SQL = 'SELECT id FROM identity.role_assignments WHERE id = $1';
export const SELECT_ASSIGNMENT_FACTS_SQL =
  'SELECT a.user_id, r.key AS role_key, a.scope_type, a.scope_id FROM identity.role_assignments a JOIN identity.roles r ON r.id = a.role_id WHERE a.id = $1';
export const SELECT_ACTIVE_ASSIGNMENTS_SQL = `SELECT ${ASSIGNMENT_COLUMNS} FROM identity.role_assignments WHERE user_id = $1 AND revoked_at IS NULL ORDER BY assigned_at, id`;

function toRole(row: RoleRow): Role {
  return Object.freeze({
    id: row.id,
    key: row.key,
    kind: row.kind,
    scopeType: row.scope_type,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toPermission(row: PermissionRow): Permission {
  return Object.freeze({
    id: row.id,
    key: row.key,
    resourceType: row.resource_type,
    recoveryAllowed: row.recovery_allowed,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** D10: an unknown scope type, or a scope id breaking `role_assignments_scope_id_check`, fails closed. */
export function toAssignment(row: AssignmentRow): RoleAssignment {
  let scope: RoleScope;
  if (row.scope_type === 'platform') {
    scope = { type: 'platform' };
  } else if (
    (row.scope_type === 'market' || row.scope_type === 'organization') &&
    row.scope_id !== null
  ) {
    scope = { type: row.scope_type, id: row.scope_id };
  } else {
    return stateInvalid();
  }
  return Object.freeze({
    id: row.id,
    userId: row.user_id,
    roleId: row.role_id,
    scope: Object.freeze(scope),
    assignedAt: row.assigned_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** The scope columns: no id for `platform`, a uuid otherwise (R8; `role_assignments_scope_id_check`). */
function scopeColumns(value: unknown, operation: string): readonly [ScopeType, string | null] {
  if (isRecord(value) && value.type === 'platform' && value.id === undefined) {
    return ['platform', null];
  }
  if (
    isRecord(value) &&
    (value.type === 'market' || value.type === 'organization') &&
    isUuid(value.id)
  ) {
    return [value.type, value.id];
  }
  throw new TypeError(
    `${operation}: input.scope must be { type: 'platform' } or { type: 'market' | 'organization', id } with a uuid`,
  );
}

export const roleCatalogRepository: RoleCatalogRepository = Object.freeze({
  async listRoles(tx: Transaction): Promise<readonly Role[]> {
    assertTransaction(tx, 'listRoles');
    return Object.freeze((await tx.query<RoleRow>(SELECT_ROLES_SQL, [])).rows.map(toRole));
  },

  async findRoleByKey(tx: Transaction, key: string): Promise<Role | undefined> {
    assertTransaction(tx, 'findRoleByKey');
    if (!isSnakeKey(key)) throw new TypeError('findRoleByKey: key must be a snake_case role key');
    const row = (await tx.query<RoleRow>(SELECT_ROLE_BY_KEY_SQL, [key])).rows[0];
    return row === undefined ? undefined : toRole(row);
  },

  async addRole(tx: Transaction, input: NewRole): Promise<Role> {
    const operation = 'addRole';
    assertTransaction(tx, operation);
    if (
      !isRecord(input) ||
      !isSnakeKey(input.key) ||
      !isRoleKind(input.kind) ||
      !isScopeType(input.scopeType)
    ) {
      throw new TypeError(
        `${operation}: input must be { key, kind, scopeType } with a snake_case key, an R8 kind and an R8 scope type`,
      );
    }
    const result = await write<RoleRow>(tx, INSERT_ROLE_SQL, [
      input.key,
      input.kind,
      input.scopeType,
    ]);
    return toRole(onlyRow(result, operation));
  },

  async findPermissionByKey(tx: Transaction, key: string): Promise<Permission | undefined> {
    assertTransaction(tx, 'findPermissionByKey');
    if (!isPermissionKey(key)) {
      throw new TypeError('findPermissionByKey: key must be a platform/auth permission key');
    }
    const row = (await tx.query<PermissionRow>(SELECT_PERMISSION_BY_KEY_SQL, [key])).rows[0];
    return row === undefined ? undefined : toPermission(row);
  },

  async addPermission(tx: Transaction, input: NewPermission): Promise<Permission> {
    const operation = 'addPermission';
    assertTransaction(tx, operation);
    if (
      !isRecord(input) ||
      !isPermissionKey(input.key) ||
      !(input.resourceType === undefined || isSnakeKey(input.resourceType)) ||
      !(input.recoveryAllowed === undefined || typeof input.recoveryAllowed === 'boolean')
    ) {
      throw new TypeError(
        `${operation}: input must be { key, resourceType?, recoveryAllowed? } with a platform/auth key, a snake_case resource type and a boolean mark`,
      );
    }
    const result = await write<PermissionRow>(tx, INSERT_PERMISSION_SQL, [
      input.key,
      input.resourceType ?? null,
      input.recoveryAllowed ?? false,
    ]);
    return toPermission(onlyRow(result, operation));
  },

  async linkPermission(
    tx: Transaction,
    roleId: string,
    permissionId: string,
  ): Promise<'linked' | 'already-linked'> {
    const operation = 'linkPermission';
    assertTransaction(tx, operation);
    assertUuid(roleId, operation, 'roleId');
    assertUuid(permissionId, operation, 'permissionId');
    const result = await write(tx, INSERT_ROLE_PERMISSION_SQL, [roleId, permissionId]);
    return result.rowCount === 1 ? 'linked' : 'already-linked';
  },

  async listRolePermissions(tx: Transaction, roleId: string): Promise<readonly Permission[]> {
    assertTransaction(tx, 'listRolePermissions');
    assertUuid(roleId, 'listRolePermissions', 'roleId');
    const result = await tx.query<PermissionRow>(SELECT_ROLE_PERMISSIONS_SQL, [roleId]);
    return Object.freeze(result.rows.map(toPermission));
  },

  async assignRole(tx: Transaction, input: NewRoleAssignment): Promise<AssignmentOutcome> {
    const operation = 'assignRole';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const userId = assertUuid(input.userId, operation, 'input.userId');
    const roleId = assertUuid(input.roleId, operation, 'input.roleId');
    const [scopeType, scopeId] = scopeColumns(input.scope, operation);
    // Twice at most: the active assignment the insert conflicted with can be revoked before the read.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const inserted = await write<{ id: string }>(tx, INSERT_ASSIGNMENT_SQL, [
        userId,
        roleId,
        scopeType,
        scopeId,
      ]);
      const created = inserted.rows[0];
      if (created !== undefined) return Object.freeze({ outcome: 'assigned', id: created.id });
      const active = (
        await tx.query<{ id: string }>(SELECT_ACTIVE_ASSIGNMENT_SQL, [userId, roleId, scopeId])
      ).rows[0];
      if (active !== undefined) return Object.freeze({ outcome: 'already-active', id: active.id });
    }
    throw new Error(`${operation}: the assignment neither inserted nor found`);
  },

  async revokeAssignment(tx: Transaction, assignmentId: string): Promise<RevokeAssignmentOutcome> {
    const operation = 'revokeAssignment';
    assertTransaction(tx, operation);
    assertUuid(assignmentId, operation, 'assignmentId');
    if ((await write(tx, REVOKE_ASSIGNMENT_SQL, [assignmentId])).rowCount === 1) return 'revoked';
    const exists = (await tx.query(SELECT_ASSIGNMENT_SQL, [assignmentId])).rows.length > 0;
    return exists ? 'already-revoked' : 'not-found';
  },

  /** The user, role key and scope of an assignment, for its events (FIX-ID-004 D3); `undefined` when unknown. */
  async loadAssignmentFacts(
    tx: Transaction,
    assignmentId: string,
  ): Promise<RoleAssignmentFacts | undefined> {
    const operation = 'loadAssignmentFacts';
    assertTransaction(tx, operation);
    assertUuid(assignmentId, operation, 'assignmentId');
    const row = (
      await tx.query<{
        user_id: string;
        role_key: string;
        scope_type: string;
        scope_id: string | null;
      }>(SELECT_ASSIGNMENT_FACTS_SQL, [assignmentId])
    ).rows[0];
    if (row === undefined) return undefined;
    return Object.freeze({
      userId: row.user_id,
      roleKey: row.role_key,
      scopeType: row.scope_type,
      scopeId: row.scope_id,
    });
  },

  async listActiveAssignments(tx: Transaction, userId: string): Promise<readonly RoleAssignment[]> {
    assertTransaction(tx, 'listActiveAssignments');
    assertUuid(userId, 'listActiveAssignments', 'userId');
    const result = await tx.query<AssignmentRow>(SELECT_ACTIVE_ASSIGNMENTS_SQL, [userId]);
    return Object.freeze(result.rows.map(toAssignment));
  },
});
