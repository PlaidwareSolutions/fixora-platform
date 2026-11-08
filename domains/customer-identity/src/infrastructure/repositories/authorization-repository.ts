import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Permission } from '../../domain/aggregates/role-catalog.js';
import { assertTransaction, assertUuid } from './sql.js';

/**
 * The reads of the Customer & Identity `Authorizer` and the sole-holder facade query (FIX-ID-005
 * decisions D2, D4 and D9; ADR-0012 R9, R14, R17, R18, R20). Every statement runs in the caller's
 * transaction, names only `identity` tables, binds every value and reads current rows: nothing is
 * cached (ADR-0011 R2). Each is one indexed point read (the plan's section 1.2.3):
 *
 * - `platformRoleHoldsPermission`: an active `platform`-scope assignment of the user links a role
 *   (optionally of kind `staff`, R17 (b)) to the permission (`role_assignments_user_id_idx`, the
 *   `role_permissions` primary key, the `roles` primary key). R9: no other scope grants anything.
 * - `householdRoleHoldsPermission`: the user's active membership in the household has a household
 *   role linked to the permission (`household_members_household_id_user_id_key`, the
 *   `household_role_permissions` primary key; R17 (a), R20).
 * - `householdGrantHoldsPermission`: an active household grant on the property is held by a
 *   household in which the user has an active membership whose role is linked to the permission
 *   (`property_access_grants_property_id_idx`, then as above; R14, R17 (a)). A grant to a user
 *   directly grants nothing in Wave 1 (FIX-ID-005 reading R-D).
 * - `organizationRoleHoldsPermission`: the user's active membership in the organization and an
 *   active `organization`-scope assignment there of a role linked to the permission
 *   (`organization_memberships_organization_id_user_id_key`, `role_assignments_user_id_idx`).
 * - `countActivePlatformHolders`: how many `ACTIVE` users hold the permission through an active
 *   `platform`-scope assignment, and whether the given user is one of them (ADR-0010 PE-19).
 */

export const SELECT_PERMISSION_FOR_AUTHORIZATION_SQL =
  'SELECT id, key, resource_type, recovery_allowed, created_at, updated_at FROM identity.permissions WHERE key = $1';

export const PLATFORM_ROLE_HOLDS_PERMISSION_SQL =
  "SELECT EXISTS (SELECT 1 FROM identity.role_assignments ra JOIN identity.role_permissions rp ON rp.role_id = ra.role_id JOIN identity.roles r ON r.id = ra.role_id WHERE ra.user_id = $1 AND ra.revoked_at IS NULL AND ra.scope_type = 'platform' AND rp.permission_id = $2 AND ($3::boolean = false OR r.kind = 'staff')) AS holds";

export const HOUSEHOLD_ROLE_HOLDS_PERMISSION_SQL =
  'SELECT EXISTS (SELECT 1 FROM identity.household_members m JOIN identity.household_role_permissions hrp ON hrp.household_role = m.household_role WHERE m.household_id = $1 AND m.user_id = $2 AND m.ended_at IS NULL AND hrp.permission_id = $3) AS holds';

export const HOUSEHOLD_GRANT_HOLDS_PERMISSION_SQL =
  "SELECT EXISTS (SELECT 1 FROM identity.property_access_grants g JOIN identity.household_members m ON m.household_id = g.household_id AND m.user_id = $2 AND m.ended_at IS NULL JOIN identity.household_role_permissions hrp ON hrp.household_role = m.household_role WHERE g.property_id = $1 AND g.grantee_type = 'household' AND g.revoked_at IS NULL AND hrp.permission_id = $3) AS holds";

export const ORGANIZATION_ROLE_HOLDS_PERMISSION_SQL =
  "SELECT EXISTS (SELECT 1 FROM identity.organization_memberships m JOIN identity.role_assignments ra ON ra.user_id = m.user_id AND ra.scope_type = 'organization' AND ra.scope_id = m.organization_id AND ra.revoked_at IS NULL JOIN identity.roles r ON r.id = ra.role_id AND r.scope_type = 'organization' AND r.kind = 'partner' JOIN identity.role_permissions rp ON rp.role_id = ra.role_id WHERE m.organization_id = $1 AND m.user_id = $2 AND m.ended_at IS NULL AND rp.permission_id = $3) AS holds";

export const COUNT_ACTIVE_PLATFORM_HOLDERS_SQL =
  "SELECT count(DISTINCT ra.user_id)::text AS holders, bool_or(ra.user_id = $1) AS includes_user FROM identity.role_assignments ra JOIN identity.role_permissions rp ON rp.role_id = ra.role_id JOIN identity.permissions p ON p.id = rp.permission_id JOIN identity.users u ON u.id = ra.user_id WHERE p.key = $2 AND ra.revoked_at IS NULL AND ra.scope_type = 'platform' AND u.status = 'ACTIVE' AND u.erased_at IS NULL";

interface PermissionRow extends QueryRow {
  readonly id: string;
  readonly key: string;
  readonly resource_type: string | null;
  readonly recovery_allowed: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface HoldsRow extends QueryRow {
  readonly holds: boolean;
}

interface HoldersRow extends QueryRow {
  readonly holders: string;
  readonly includes_user: boolean | null;
}

export interface PlatformHolders {
  /** Distinct `ACTIVE` users holding the key through an active `platform`-scope assignment. */
  readonly holders: number;
  readonly includesUser: boolean;
}

async function holds(
  tx: Transaction,
  sql: string,
  params: readonly (string | boolean)[],
): Promise<boolean> {
  const result = await tx.query<HoldsRow>(sql, params);
  return result.rows[0]?.holds === true;
}

export const authorizationRepository = Object.freeze({
  async findPermission(tx: Transaction, key: string): Promise<Permission | undefined> {
    const operation = 'findPermission';
    assertTransaction(tx, operation);
    if (typeof key !== 'string' || key === '') {
      throw new TypeError(`${operation}: key must be a non-empty string`);
    }
    const result = await tx.query<PermissionRow>(SELECT_PERMISSION_FOR_AUTHORIZATION_SQL, [key]);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return Object.freeze({
      id: row.id,
      key: row.key,
      resourceType: row.resource_type,
      recoveryAllowed: row.recovery_allowed,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  },

  async platformRoleHoldsPermission(
    tx: Transaction,
    input: { readonly userId: string; readonly permissionId: string; readonly staffOnly: boolean },
  ): Promise<boolean> {
    const operation = 'platformRoleHoldsPermission';
    assertTransaction(tx, operation);
    return holds(tx, PLATFORM_ROLE_HOLDS_PERMISSION_SQL, [
      assertUuid(input.userId, operation, 'userId'),
      assertUuid(input.permissionId, operation, 'permissionId'),
      input.staffOnly,
    ]);
  },

  async householdRoleHoldsPermission(
    tx: Transaction,
    input: { readonly householdId: string; readonly userId: string; readonly permissionId: string },
  ): Promise<boolean> {
    const operation = 'householdRoleHoldsPermission';
    assertTransaction(tx, operation);
    return holds(tx, HOUSEHOLD_ROLE_HOLDS_PERMISSION_SQL, [
      assertUuid(input.householdId, operation, 'householdId'),
      assertUuid(input.userId, operation, 'userId'),
      assertUuid(input.permissionId, operation, 'permissionId'),
    ]);
  },

  async householdGrantHoldsPermission(
    tx: Transaction,
    input: { readonly propertyId: string; readonly userId: string; readonly permissionId: string },
  ): Promise<boolean> {
    const operation = 'householdGrantHoldsPermission';
    assertTransaction(tx, operation);
    return holds(tx, HOUSEHOLD_GRANT_HOLDS_PERMISSION_SQL, [
      assertUuid(input.propertyId, operation, 'propertyId'),
      assertUuid(input.userId, operation, 'userId'),
      assertUuid(input.permissionId, operation, 'permissionId'),
    ]);
  },

  /**
   * FIX-ID-007, ADR-0012 R8 and the R9 amendment: an `organization` role grants only while the user
   * has an active membership in exactly this organization and an active assignment of a role linked
   * to the permission there. A membership that ended, a role revoked, another organization's role
   * and a `platform` or `market` assignment all fail the join.
   */
  async organizationRoleHoldsPermission(
    tx: Transaction,
    input: {
      readonly organizationId: string;
      readonly userId: string;
      readonly permissionId: string;
    },
  ): Promise<boolean> {
    const operation = 'organizationRoleHoldsPermission';
    assertTransaction(tx, operation);
    return holds(tx, ORGANIZATION_ROLE_HOLDS_PERMISSION_SQL, [
      assertUuid(input.organizationId, operation, 'organizationId'),
      assertUuid(input.userId, operation, 'userId'),
      assertUuid(input.permissionId, operation, 'permissionId'),
    ]);
  },

  async countActivePlatformHolders(
    tx: Transaction,
    input: { readonly userId: string; readonly permissionKey: string },
  ): Promise<PlatformHolders> {
    const operation = 'countActivePlatformHolders';
    assertTransaction(tx, operation);
    const userId = assertUuid(input.userId, operation, 'userId');
    if (typeof input.permissionKey !== 'string' || input.permissionKey === '') {
      throw new TypeError(`${operation}: permissionKey must be a non-empty string`);
    }
    const result = await tx.query<HoldersRow>(COUNT_ACTIVE_PLATFORM_HOLDERS_SQL, [
      userId,
      input.permissionKey,
    ]);
    const row = result.rows[0];
    return Object.freeze({
      holders: Number(row?.holders ?? '0'),
      includesUser: row?.includes_user === true,
    });
  },
});
