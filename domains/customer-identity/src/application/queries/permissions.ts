import type { Database } from '@fixora/platform-database';

import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId } from './query-support.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';

/**
 * `GetPermissions` (FIX-ID-002 decision D16; ADR-0012 R19): the permission keys the acting user's
 * active `platform`-scope role assignments reach through `RolePermission`, in bytewise order, read
 * from current data with no cache, for navigation only: a client role or permission cache grants
 * nothing (Client Experience Standard section 6). Empty until FIX-ID-005 seeds the matrix.
 */

export const PERMISSION_LIST = declareIdentityPermission({
  key: 'permission.list',
  description: "List one's own effective permissions, for navigation (GetPermissions).",
});

export interface PermissionsDto {
  readonly permissions: readonly string[];
}

export async function getPermissions(database: Database, userId: string): Promise<PermissionsDto> {
  const id = assertUserId(userId, 'GetPermissions');
  return database.transaction(async (tx) =>
    Object.freeze({
      permissions: Object.freeze([
        ...(await applicationRepository.listEffectivePermissionKeys(tx, id)),
      ]),
    }),
  );
}
