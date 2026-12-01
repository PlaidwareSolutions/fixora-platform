import { type PermissionDefinition, isPermissionDefinition } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import { roleChangeRepository } from '../../infrastructure/repositories/role-change-repository.js';

/**
 * `LockActiveStaffGrant` (FIX-PLAT-010 D-16): whether a user holds a declared permission through an
 * active platform staff role now, in the caller's transaction, share-locking those grants so that a
 * racing revocation waits for the caller's transaction (or one side is refused). An `ACTIVE`, not
 * erased account only: the same rows and rule as the staff role change's proposer and approver
 * checks (FIX-ID-009 review m-2, m-A), so the two cannot drift. It names no role and returns a
 * boolean only. Reached through the composition-root entry (`./application`), never the facade,
 * because it runs in the caller's transaction (ADR-0011 T2).
 */
export async function lockActiveStaffGrant(
  tx: Transaction,
  userId: string,
  permission: PermissionDefinition,
): Promise<boolean> {
  if (!isUuid(userId)) throw new TypeError('LockActiveStaffGrant: userId must be a uuid');
  if (!isPermissionDefinition(permission)) {
    throw new TypeError('LockActiveStaffGrant: permission must be a declared permission');
  }
  return roleChangeRepository.lockActiveStaffGrant(tx, userId, permission.key);
}
