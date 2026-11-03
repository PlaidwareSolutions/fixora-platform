/**
 * The AC-09 test authoriser of FIX-ID-002 (plan section 1.5; critique 9): it reads current data on
 * every decision, with no cache, so a role revocation takes effect on the next request. It stands
 * in for the FIX-ID-005 `Authorizer`, which owns the real matrix; nothing here is composed by the
 * bootstrap. Test-only: excluded from the build.
 *
 * - The principal resolves to its user through the composed `ActorResolver`; an unregistered
 *   principal may only register and read its context.
 * - A key the user's active platform-scope role assignments reach (the application's
 *   `GetPermissions`, over the `RolePermission` links a suite seeds) is allowed (R17(b)). A key
 *   with no resource type that a route checks on `{ type: 'user', id }` is allowed only on the
 *   user's own id (self-service).
 * - On a `household` resource, the user's active household role in that household grants the keys
 *   `householdRoleKeys` names for it (R17(a), OD-ID-005-01: owners invite and revoke, members view).
 */
import {
  type CustomerIdentityApplication,
  IDENTITY_PERMISSIONS,
} from '@fixora/domain-customer-identity/application';
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  Authorizer,
} from '@fixora/platform-auth';
import { isAppError } from '@fixora/platform-errors';

import type { ActorResolver } from '../http/actor.js';

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

/** The household-role permission sets of OD-ID-005-01, as the suites seed them. */
export const HOUSEHOLD_ROLE_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  owner: Object.freeze([
    'household.read',
    'household-member.list',
    'household.invite',
    'property-access.revoke',
  ]),
  member: Object.freeze(['household.read', 'household-member.list']),
});

const UNREGISTERED_KEYS: ReadonlySet<string> = new Set(['account.register', 'account.read']);
const NO_RESOURCE_TYPE: ReadonlySet<string> = new Set(
  IDENTITY_PERMISSIONS.filter((entry) => entry.resourceType === null).map(
    (entry) => entry.permission.key,
  ),
);

export function createReadingAuthorizer(deps: {
  readonly resolver: ActorResolver;
  readonly application: CustomerIdentityApplication;
  readonly householdRoleKeys?: Readonly<Record<string, readonly string[]>>;
}): Authorizer & { readonly reads: number } {
  const householdRoleKeys = deps.householdRoleKeys ?? HOUSEHOLD_ROLE_KEYS;
  let reads = 0;
  return {
    name: 'reading-test-authorizer',
    get reads() {
      return reads;
    },
    async decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      const key = request.permission.key;
      const actor = await deps.resolver.resolve(
        request.principal.identity,
        new AbortController().signal,
      );
      if (actor.kind !== 'user') return UNREGISTERED_KEYS.has(key) ? ALLOW : DENY;
      reads += 1;
      const { permissions } = await deps.application.queries.getPermissions(actor.id);
      const resource = request.resource;
      if (permissions.includes(key)) {
        if (NO_RESOURCE_TYPE.has(key) && resource?.type === 'user' && resource.id !== actor.id) {
          return DENY; // a self-service key never reaches another user's account
        }
        return ALLOW;
      }
      if (resource?.type === 'household') {
        try {
          const { members } = await deps.application.queries.listHouseholdMembers(resource.id);
          const role = members.find((member) => member.user_id === actor.id)?.household_role;
          if (role !== undefined && householdRoleKeys[role]?.includes(key) === true) return ALLOW;
        } catch (error) {
          if (isAppError(error) && error.code === 'IDENTITY_HOUSEHOLD_NOT_FOUND') return DENY;
          throw error;
        }
      }
      return DENY;
    },
  };
}
