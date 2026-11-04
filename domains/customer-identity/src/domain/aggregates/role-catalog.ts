import type { Transaction } from '@fixora/platform-database';

/**
 * The Role catalog aggregate (FIX-ID-001, decision D5; ADR-0012 R8 to R18): roles, declared
 * permissions, the links between them and the users' scoped role assignments, in `identity.roles`,
 * `identity.permissions`, `identity.role_permissions` and `identity.role_assignments`. Role keys are
 * data, never exported constants (R10); a handler checks permissions, never role names (R16). Role
 * assignments are protected by a unique index rather than a version and are not listed in
 * specification section 3 yet (OD-ID-001-02). Seeded by `0007` with `homeowner` and `platform_admin`
 * and no permission link (R12).
 */

export const ROLE_KINDS = Object.freeze(['customer', 'partner', 'staff'] as const);

export type RoleKind = (typeof ROLE_KINDS)[number];

export function isRoleKind(value: unknown): value is RoleKind {
  return typeof value === 'string' && (ROLE_KINDS as readonly string[]).includes(value);
}

/** R8: a role has one scope type, and an assignment names its scope id, none for `platform`. */
export const SCOPE_TYPES = Object.freeze(['platform', 'market', 'organization'] as const);

export type ScopeType = (typeof SCOPE_TYPES)[number];

export function isScopeType(value: unknown): value is ScopeType {
  return typeof value === 'string' && (SCOPE_TYPES as readonly string[]).includes(value);
}

export const MAX_PERMISSION_KEY_LENGTH = 128;

/** The `platform/auth` permission key grammar: lowercase dotted segments, at least two. */
const PERMISSION_KEY = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

export function isPermissionKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PERMISSION_KEY_LENGTH &&
    PERMISSION_KEY.test(value)
  );
}

/** The scope of an assignment: none for `platform`, a market or organization id otherwise. */
export type RoleScope =
  { readonly type: 'platform' } | { readonly type: 'market' | 'organization'; readonly id: string };

export interface Role {
  readonly id: string;
  /** Lowercase snake case (`roles_key_check`). */
  readonly key: string;
  readonly kind: RoleKind;
  readonly scopeType: ScopeType;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface Permission {
  readonly id: string;
  readonly key: string;
  /** No resource type, or exactly one (R17). */
  readonly resourceType: string | null;
  /** The R18 recovery mark: usable in an approved recovery or privacy flow (FIX-ID-003 decides which). */
  readonly recoveryAllowed: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RoleAssignment {
  readonly id: string;
  readonly userId: string;
  readonly roleId: string;
  readonly scope: RoleScope;
  readonly assignedAt: Date;
  /** Set when the assignment ends. */
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewRole {
  readonly key: string;
  readonly kind: RoleKind;
  readonly scopeType: ScopeType;
}

export interface NewPermission {
  readonly key: string;
  readonly resourceType?: string;
  readonly recoveryAllowed?: boolean;
}

/** The assignment's scope type must be its role's (`role_assignments_role_id_scope_type_fkey`). */
export interface NewRoleAssignment {
  readonly userId: string;
  readonly roleId: string;
  readonly scope: RoleScope;
}

/** `already-active`: an active assignment of that role to that user in that scope existed; its id. */
export interface AssignmentOutcome {
  readonly outcome: 'assigned' | 'already-active';
  readonly id: string;
}

export type RevokeAssignmentOutcome = 'revoked' | 'already-revoked' | 'not-found';

/**
 * The Role catalog repository; the same conventions as the User account repository. Catalog rows
 * are written only by Customer & Identity (R11): its migrations and, through this repository, its
 * commands.
 */
/** What a role event names about an assignment (FIX-ID-004 D3). */
export interface RoleAssignmentFacts {
  readonly userId: string;
  readonly roleKey: string;
  readonly scopeType: string;
  readonly scopeId: string | null;
}

export interface RoleCatalogRepository {
  /** The user, role key and scope of an assignment, revoked or not; `undefined` when unknown. */
  loadAssignmentFacts(
    tx: Transaction,
    assignmentId: string,
  ): Promise<RoleAssignmentFacts | undefined>;
  /** Every role, by key. */
  listRoles(tx: Transaction): Promise<readonly Role[]>;
  findRoleByKey(tx: Transaction, key: string): Promise<Role | undefined>;
  addRole(tx: Transaction, input: NewRole): Promise<Role>;
  findPermissionByKey(tx: Transaction, key: string): Promise<Permission | undefined>;
  addPermission(tx: Transaction, input: NewPermission): Promise<Permission>;
  linkPermission(
    tx: Transaction,
    roleId: string,
    permissionId: string,
  ): Promise<'linked' | 'already-linked'>;
  /** The permissions linked to one role, by key. */
  listRolePermissions(tx: Transaction, roleId: string): Promise<readonly Permission[]>;
  assignRole(tx: Transaction, input: NewRoleAssignment): Promise<AssignmentOutcome>;
  revokeAssignment(tx: Transaction, assignmentId: string): Promise<RevokeAssignmentOutcome>;
  /** The active assignments of one user, oldest first. */
  listActiveAssignments(tx: Transaction, userId: string): Promise<readonly RoleAssignment[]>;
}
