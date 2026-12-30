import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type { Grantee } from '../../domain/aggregates/property-access.js';
import { assertAssignableScope } from '../../domain/aggregates/role-catalog-invariants.js';
import type { RoleScope } from '../../domain/aggregates/role-catalog.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import {
  type LifecycleMachine,
  endLifecycle,
  startLifecycle,
} from '../../domain/state-machines/lifecycle.js';
import type { TransitionResult } from '../../domain/state-machines/transition.js';
import { changed, refusal } from '../../domain/state-machines/transition.js';
import { IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED } from '../../domain/errors/identity-errors.js';
import { organizationRepository } from './organization-repository.js';
import { propertyAccessRepository } from './property-access-repository.js';
import { roleCatalogRepository } from './role-catalog-repository.js';
import { assertUuid } from './sql.js';
import {
  actorRefusal,
  assertActor,
  involvedUsers,
  lockUsersForShare,
  subjectRefusal,
} from './transition-support.js';

/**
 * The property access and role assignment runners (FIX-ID-003 D3 and D8): (none) -> active ->
 * revoked. Each locks the acting user, and a user it gives access to, `FOR SHARE` before reading
 * their status. A grant or assignment to a `CLOSED` user is refused; revocations pass against any
 * subject, because they only narrow access. The partial unique indexes keep one active grant per
 * grantee and property and one active assignment per user, role and scope: a repeat is the
 * `alreadyInState` refusal. An assignment scope is checked before the repository (AC-09).
 */

export interface StreamState {
  readonly id: string;
}

function started(
  machine: LifecycleMachine,
  outcome: { readonly outcome: string; readonly id: string },
  newOutcome: string,
): TransitionResult<StreamState> {
  if (outcome.outcome !== newOutcome) {
    const repeat = startLifecycle(machine, 'active', outcome.id);
    if (repeat.outcome === 'refused') return repeat;
  }
  const result = startLifecycle(machine, 'none', outcome.id);
  if (result.outcome === 'refused') return result;
  return changed(Object.freeze({ id: outcome.id }), result.audit.before, result.audit.after);
}

function ended(
  machine: LifecycleMachine,
  id: string,
  outcome: 'revoked' | 'already-revoked' | 'not-found',
): TransitionResult<StreamState> {
  const current =
    outcome === 'revoked' ? 'active' : outcome === 'already-revoked' ? 'ended' : 'none';
  const result = endLifecycle(machine, current, id);
  if (result.outcome === 'refused') return result;
  return changed(Object.freeze({ id }), result.audit.before, result.audit.after);
}

export interface AssignRoleInput {
  readonly actor: IdentityActor;
  readonly userId: string;
  readonly roleId: string;
  readonly scope: RoleScope;
}

export async function runAssignRole(
  tx: Transaction,
  input: AssignRoleInput,
): Promise<TransitionResult<StreamState>> {
  const operation = 'AssignRole';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const refusedScope = assertAssignableScope(input.scope);
  if (refusedScope !== undefined) return refusedScope;
  const actor = assertActor(input.actor, operation);
  const userId = assertUuid(input.userId, operation, 'input.userId');
  const locked = await lockUsersForShare(tx, involvedUsers(actor, userId));
  const refused =
    actorRefusal(locked, actor, operation, undefined) ?? subjectRefusal(locked, userId, operation);
  if (refused !== undefined) return refused;
  // ADR-0012 R8: an organization role grants only while the user has an active membership there
  if (
    input.scope.type === 'organization' &&
    (await organizationRepository.findActiveMembership(tx, input.scope.id, userId)) === undefined
  ) {
    return refusal(IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED);
  }
  const outcome = await roleCatalogRepository.assignRole(tx, {
    userId,
    roleId: input.roleId,
    scope: input.scope,
  });
  return started('role_assignment', outcome, 'assigned');
}

export interface RevokeInput {
  readonly actor: IdentityActor;
}

export async function runRevokeRole(
  tx: Transaction,
  input: RevokeInput & { readonly assignmentId: string },
): Promise<TransitionResult<StreamState>> {
  const operation = 'RevokeRole';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const assignmentId = assertUuid(input.assignmentId, operation, 'input.assignmentId');
  if (actor.type === 'user') {
    const refused = actorRefusal(
      await lockUsersForShare(tx, [actor.userId]),
      actor,
      operation,
      undefined,
    );
    if (refused !== undefined) return refused;
  }
  const outcome = await roleCatalogRepository.revokeAssignment(tx, assignmentId);
  return ended('role_assignment', assignmentId, outcome);
}

export interface GrantPropertyAccessInput {
  readonly actor: IdentityActor;
  readonly propertyId: string;
  /** Explicit grantee only (invariant 2). */
  readonly grantee: Grantee;
}

export async function runGrantPropertyAccess(
  tx: Transaction,
  input: GrantPropertyAccessInput,
): Promise<TransitionResult<StreamState>> {
  const operation = 'GrantPropertyAccess';
  if (!isRecord(input) || !isRecord(input.grantee)) {
    throw new TypeError(`${operation}: input must be { actor, propertyId, grantee }`);
  }
  const actor = assertActor(input.actor, operation);
  const granteeUser =
    input.grantee.type === 'user'
      ? assertUuid(input.grantee.userId, operation, 'input.grantee.userId')
      : undefined;
  const subjects = granteeUser === undefined ? [] : [granteeUser];
  const ids = involvedUsers(actor, ...subjects);
  const locked = ids.length === 0 ? [] : await lockUsersForShare(tx, ids);
  const refused =
    actorRefusal(locked, actor, operation, undefined) ??
    (granteeUser === undefined ? undefined : subjectRefusal(locked, granteeUser, operation));
  if (refused !== undefined) return refused;
  const outcome = await propertyAccessRepository.grantAccess(tx, {
    propertyId: input.propertyId,
    grantee: input.grantee,
    // a person may decide anew; the system never decides over what was decided before
    onlyIfNeverDecided: actor.type === 'system',
  });
  return started('property_access_grant', outcome, 'granted');
}

export async function runRevokePropertyAccess(
  tx: Transaction,
  input: RevokeInput & { readonly grantId: string },
): Promise<TransitionResult<StreamState>> {
  const operation = 'RevokePropertyAccess';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const grantId = assertUuid(input.grantId, operation, 'input.grantId');
  if (actor.type === 'user') {
    const refused = actorRefusal(
      await lockUsersForShare(tx, [actor.userId]),
      actor,
      operation,
      undefined,
    );
    if (refused !== undefined) return refused;
  }
  const outcome = await propertyAccessRepository.revokeAccess(tx, grantId);
  return ended('property_access_grant', grantId, outcome);
}
