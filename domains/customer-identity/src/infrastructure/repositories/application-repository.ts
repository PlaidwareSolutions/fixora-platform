import { type AuthIdentity, isAuthIdentity } from '@fixora/platform-auth';
import type { QueryRow, Transaction } from '@fixora/platform-database';

import { type HouseholdRole, isHouseholdRole } from '../../domain/aggregates/household.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { assertTransaction, assertUuid } from './sql.js';

/**
 * The reads and the lock the FIX-ID-002 application layer needs beyond the FIX-ID-001
 * repositories (decisions D7 and D16): the registration lock, a user's active memberships with
 * their household roles, the permission keys a user's active `platform`-scope assignments reach,
 * and the active property access grants a user holds directly or through a household. Every
 * statement runs in the caller's transaction, names only `identity` tables and binds every value.
 * Text ordering uses `COLLATE "C"`, so the order is bytewise whatever the server's collation.
 */

/**
 * A transaction-scoped advisory lock on the hash of `(provider, subject)` (D7): two registrations
 * of one principal serialise, so the second finds the first's mapping. A hash collision only
 * serialises two unrelated registrations. No table is written (ADR-0011 T1 holds).
 */
export const REGISTRATION_LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

export const SELECT_USER_EXISTS_SQL = 'SELECT 1 FROM identity.users WHERE id = $1';

export const SELECT_ACTIVE_MEMBERSHIPS_OF_USER_SQL =
  'SELECT household_id, household_role FROM identity.household_members WHERE user_id = $1 AND ended_at IS NULL ORDER BY household_id';

/**
 * R9: only `platform`-scope assignments grant anything in Wave 1; since FIX-ID-005 (D10, R19) the
 * keys the user's active household roles hold are listed too, for navigation only: the Authorizer
 * decides each per resource. Distinct keys in bytewise order.
 */
export const SELECT_EFFECTIVE_PERMISSION_KEYS_SQL =
  'SELECT key FROM (SELECT p.key FROM identity.role_assignments ra JOIN identity.role_permissions rp ON rp.role_id = ra.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE ra.user_id = $1 AND ra.revoked_at IS NULL AND ra.scope_type = \'platform\' UNION SELECT p.key FROM identity.household_members m JOIN identity.household_role_permissions hrp ON hrp.household_role = m.household_role JOIN identity.permissions p ON p.id = hrp.permission_id WHERE m.user_id = $1 AND m.ended_at IS NULL) keys ORDER BY key COLLATE "C"';

export const SELECT_ACCESSIBLE_GRANTS_SQL =
  'SELECT g.id, g.property_id, g.grantee_type, g.household_id FROM identity.property_access_grants g WHERE g.revoked_at IS NULL AND (g.user_id = $1 OR g.household_id IN (SELECT m.household_id FROM identity.household_members m WHERE m.user_id = $1 AND m.ended_at IS NULL)) ORDER BY g.property_id, g.id';

export interface ActiveMembership {
  readonly householdId: string;
  readonly householdRole: HouseholdRole;
}

export interface AccessibleGrant {
  readonly grantId: string;
  readonly propertyId: string;
  readonly granteeType: 'household' | 'user';
  /** The household that holds the grant; `null` for a grant to the user directly. */
  readonly householdId: string | null;
}

interface MembershipRow extends QueryRow {
  readonly household_id: string;
  readonly household_role: string;
}

interface GrantRow extends QueryRow {
  readonly id: string;
  readonly property_id: string;
  readonly grantee_type: string;
  readonly household_id: string | null;
}

/** The lock key: the provider's length first, so no two pairs share a key text. */
export function registrationLockKey(identity: AuthIdentity): string {
  return `identity.registration:${String(identity.provider.length)}:${identity.provider}:${identity.subject}`;
}

export const applicationRepository = Object.freeze({
  async lockRegistration(tx: Transaction, identity: AuthIdentity): Promise<void> {
    const operation = 'lockRegistration';
    assertTransaction(tx, operation);
    if (!isAuthIdentity(identity)) {
      throw new TypeError(`${operation}: identity must be a verified { provider, subject }`);
    }
    await tx.query(REGISTRATION_LOCK_SQL, [registrationLockKey(identity)]);
  },

  /** Whether an account row has this id, in any status (FIX-RISK-005, amendment of 2027-01-02). */
  async userExists(tx: Transaction, userId: string): Promise<boolean> {
    const operation = 'userExists';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    return (await tx.query(SELECT_USER_EXISTS_SQL, [userId])).rows.length > 0;
  },

  async listActiveMemberships(
    tx: Transaction,
    userId: string,
  ): Promise<readonly ActiveMembership[]> {
    const operation = 'listActiveMemberships';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<MembershipRow>(SELECT_ACTIVE_MEMBERSHIPS_OF_USER_SQL, [userId]);
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          householdId: row.household_id,
          householdRole: isHouseholdRole(row.household_role) ? row.household_role : stateInvalid(),
        }),
      ),
    );
  },

  async listEffectivePermissionKeys(tx: Transaction, userId: string): Promise<readonly string[]> {
    const operation = 'listEffectivePermissionKeys';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<{ key: string }>(SELECT_EFFECTIVE_PERMISSION_KEYS_SQL, [userId]);
    return Object.freeze(result.rows.map((row) => row.key));
  },

  async listAccessibleGrants(tx: Transaction, userId: string): Promise<readonly AccessibleGrant[]> {
    const operation = 'listAccessibleGrants';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<GrantRow>(SELECT_ACCESSIBLE_GRANTS_SQL, [userId]);
    return Object.freeze(
      result.rows.map((row) => {
        if (row.grantee_type !== 'household' && row.grantee_type !== 'user') stateInvalid();
        return Object.freeze({
          grantId: row.id,
          propertyId: row.property_id,
          granteeType: row.grantee_type,
          householdId: row.household_id,
        });
      }),
    );
  },
});
