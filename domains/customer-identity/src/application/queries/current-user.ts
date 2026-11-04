import { type AuthIdentity, isAuthIdentity } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';

import { declareIdentityPermission } from '../commands/permission.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * The actor resolution of every authenticated request and `GetCurrentUserContext` (FIX-ID-002
 * decisions D4 and D16; ADR-0012 R3, R19). Both read on their own transaction before any request
 * transaction opens (ADR-0011 T2). A principal no identity reference maps, or one whose user was
 * erased (the erase deletes the references), is `unregistered`, never an error; a lookup that
 * cannot be made rejects with its own code and is never read as unregistered. A `CLOSED` or
 * `SUSPENDED` user resolves with its status: reads stay open to it (D8), and the domain guards and
 * the R18 rule refuse its mutations. Effective permissions are the keys the user's active
 * `platform`-scope role assignments reach through `RolePermission` (R9), read from current data with
 * no cache; empty until FIX-ID-005 seeds the matrix, which also adds the household-role permission
 * sets. Household roles cross as opaque strings for display (R10).
 */

export const ACCOUNT_READ = declareIdentityPermission({
  key: 'account.read',
  ownContext: true,
  description:
    "Read one's own account context: status, households and effective permissions (GetCurrentUserContext). Allowed to a principal no user maps yet.",
});

export type ResolvedIdentityActor =
  | { readonly kind: 'user'; readonly id: string; readonly status: string }
  | { readonly kind: 'unregistered' };

const UNREGISTERED: ResolvedIdentityActor = Object.freeze({ kind: 'unregistered' });

function assertIdentity(identity: unknown, operation: string): AuthIdentity {
  if (!isAuthIdentity(identity)) {
    throw new TypeError(`${operation}: identity must be a verified { provider, subject }`);
  }
  return identity;
}

/** The internal actor of a verified identity (D4). */
export async function resolveActor(
  database: Database,
  identity: AuthIdentity,
): Promise<ResolvedIdentityActor> {
  const verified = assertIdentity(identity, 'resolveActor');
  return database.transaction(async (tx) => {
    const lookup = await userAccountRepository.findUserIdByIdentity(tx, verified);
    if (!lookup.mapped) return UNREGISTERED;
    const account = await userAccountRepository.loadAccount(tx, lookup.userId);
    if (account?.user.erasedAt !== null) return UNREGISTERED;
    return Object.freeze({ kind: 'user', id: account.user.id, status: account.user.status });
  });
}

export interface CurrentUserContextDto {
  readonly registered: boolean;
  readonly user_id?: string;
  readonly account_status?: string;
  readonly version?: number;
  readonly households?: readonly {
    readonly household_id: string;
    readonly household_role: string;
  }[];
  readonly permissions?: readonly string[];
}

/** `GET /me`: `{ registered: false }` for an unmapped principal, else the context (D16). */
export async function getCurrentUserContext(
  database: Database,
  identity: AuthIdentity,
): Promise<CurrentUserContextDto> {
  const verified = assertIdentity(identity, 'GetCurrentUserContext');
  return database.transaction(async (tx) => {
    const lookup = await userAccountRepository.findUserIdByIdentity(tx, verified);
    if (!lookup.mapped) return Object.freeze({ registered: false });
    const account = await userAccountRepository.loadAccount(tx, lookup.userId);
    if (account?.user.erasedAt !== null) return Object.freeze({ registered: false });
    const { user } = account;
    const memberships = await applicationRepository.listActiveMemberships(tx, user.id);
    const permissions = await applicationRepository.listEffectivePermissionKeys(tx, user.id);
    return Object.freeze({
      registered: true,
      user_id: user.id,
      account_status: user.status,
      version: user.version,
      households: Object.freeze(
        memberships.map((membership) =>
          Object.freeze({
            household_id: membership.householdId,
            household_role: membership.householdRole,
          }),
        ),
      ),
      permissions: Object.freeze([...permissions]),
    });
  });
}
