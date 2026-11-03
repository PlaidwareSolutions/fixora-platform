import type { Database } from '@fixora/platform-database';

import { declareIdentityPermission } from '../commands/permission.js';
import { assertUserId, readQueryPathId } from './query-support.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import { propertyAccessRepository } from '../../infrastructure/repositories/property-access-repository.js';

/**
 * `GetPropertyAccess` (FIX-ID-002 decision D5; ADR-0011 R1, R2): the property ids a user may access,
 * through an active grant to the user or to a household the user is an active member of, read from
 * current data with no cache, so a revocation takes effect on the next request. Possession of a
 * property id grants nothing (invariant 2). Also the resource lookup of the revoke route: the
 * household that holds a grant, which `property-access.revoke` authorises against (reading R-2).
 */

export const PROPERTY_ACCESS_LIST = declareIdentityPermission({
  key: 'property-access.list',
  description: 'List the properties one may access and the grants behind them (GetPropertyAccess).',
});

export interface PropertyAccessDto {
  /** Distinct, in uuid order. */
  readonly property_ids: readonly string[];
  readonly grants: readonly {
    readonly property_access_grant_id: string;
    readonly property_id: string;
    readonly grantee_type: string;
    readonly household_id: string | null;
  }[];
}

export async function getPropertyAccess(
  database: Database,
  userId: string,
): Promise<PropertyAccessDto> {
  const id = assertUserId(userId, 'GetPropertyAccess');
  return database.transaction(async (tx) => {
    const grants = await applicationRepository.listAccessibleGrants(tx, id);
    return Object.freeze({
      property_ids: Object.freeze([...new Set(grants.map((grant) => grant.propertyId))]),
      grants: Object.freeze(
        grants.map((grant) =>
          Object.freeze({
            property_access_grant_id: grant.grantId,
            property_id: grant.propertyId,
            grantee_type: grant.granteeType,
            household_id: grant.householdId,
          }),
        ),
      ),
    });
  });
}

/** Who holds a grant: its household (`property-access.revoke` is bound to `household`). */
export interface PropertyAccessGrantHolder {
  readonly type: 'household';
  readonly id: string;
}

/**
 * The revoke route's resource lookup (D3): the household holding the grant, or `undefined` when no
 * household holds it. An unknown grant is `undefined`, not a 404: the route then names no resource,
 * the authoriser decides (ADR-0012 R17 denies a request that omits a required resource), and an
 * unauthorised caller gets 403 whether or not the id exists, as the requirement's Failure Flows
 * state (hiding as 404 is FIX-ID-005's). A grant held by a user directly (ADR-0012 R14; refused by
 * `GrantPropertyAccess` until the user-grant wave) is `undefined` too: no Wave 1 permission can
 * revoke it on a household.
 */
export async function findPropertyAccessGrantHolder(
  database: Database,
  grantId: string,
): Promise<PropertyAccessGrantHolder | undefined> {
  const id = readQueryPathId(grantId, 'property_access_grant_id');
  const grant = await database.transaction((tx) => propertyAccessRepository.loadGrant(tx, id));
  if (grant?.grantee.type !== 'household') return undefined;
  return Object.freeze({ type: 'household' as const, id: grant.grantee.householdId });
}
