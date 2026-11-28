import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type { RoleScope } from '../../domain/aggregates/role-catalog.js';
import {
  IDENTITY_ROLE_NOT_FOUND,
  IDENTITY_SECOND_PERSON_REQUIRED,
  IDENTITY_ROLE_SCOPE_NOT_ALLOWED,
} from '../../domain/errors/identity-errors.js';
import { isSnakeKey } from '../../domain/value-objects/identifiers.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  observe,
  readBody,
  readPathId,
  readReason,
  requestInvalid,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `AssignRole` and `RevokeRole` (FIX-ID-002 decision D2; ADR-0012 R8 to R12; AC-09): privileged,
 * reason required. The role is named by its key, looked up in the catalog (an unknown key is
 * `IDENTITY_ROLE_NOT_FOUND`); the scope must be the role's scope type, and the FIX-ID-003 runner
 * refuses a missing or misplaced scope id and every `organization` scope
 * (`IDENTITY_ROLE_SCOPE_NOT_ALLOWED`). A repeat of an active assignment, or the revocation of an
 * ended one, answers the FIX-ID-003 refusal (D6). A revocation takes effect on the next request:
 * nothing caches an assignment (ADR-0011 R2).
 */

export const ROLE_ASSIGN = declareIdentityPermission({
  key: 'role.assign',
  description: 'Assign a role to a user in a scope, with a reason (AssignRole; privileged).',
});

export const ROLE_REVOKE = declareIdentityPermission({
  key: 'role.revoke',
  description: 'Revoke a role assignment, with a reason (RevokeRole; privileged).',
});

export interface AssignRoleCommandInput {
  readonly actor: UserActor;
  readonly userId: string;
  /** `{ role_key, scope: { type, id? }, reason }`. */
  readonly body: unknown;
}

export interface RoleAssignmentDto {
  readonly role_assignment_id: string;
  readonly user_id: string;
  readonly role_key: string;
  readonly scope: { readonly type: string; readonly id?: string };
}

function readScope(value: unknown): { readonly type: string; readonly id?: string } | undefined {
  if (!isRecord(value) || Array.isArray(value)) return undefined;
  if (Object.keys(value).some((key) => key !== 'type' && key !== 'id')) return undefined;
  if (typeof value.type !== 'string') return undefined;
  if (value.id !== undefined && typeof value.id !== 'string') return undefined;
  return value.id === undefined ? { type: value.type } : { type: value.type, id: value.id };
}

export function assignRole(
  runtime: CommandRuntime,
  tx: Transaction,
  input: AssignRoleCommandInput,
): Promise<CommandResult<RoleAssignmentDto>> {
  return observe(
    runtime,
    { operation: 'AssignRole', aggregateType: 'role_assignment' },
    async () => {
      if (!isRecord(input)) throw new TypeError('AssignRole: input must be an object');
      const actor = assertUserActor(input.actor, 'AssignRole');
      const userId = readPathId(input.userId, 'user_id');
      const body = readBody(input.body, ['role_key', 'scope', 'reason']);
      const scope = readScope(body.scope);
      const invalid: string[] = [];
      if (!isSnakeKey(body.role_key)) invalid.push('role_key');
      if (scope === undefined) invalid.push('scope');
      if (invalid.length > 0 || scope === undefined) throw requestInvalid(invalid);
      const reason = readReason(body);
      const role = await runtime.store.findRoleByKey(tx, body.role_key as string);
      if (role === undefined) throw new AppError(IDENTITY_ROLE_NOT_FOUND);
      if (scope.type !== role.scopeType) throw new AppError(IDENTITY_ROLE_SCOPE_NOT_ALLOWED);
      // FIX-ID-009 D-14 (OD-W8-04 B): a staff role is changed only by ApproveRoleChange
      if (role.kind === 'staff') throw new AppError(IDENTITY_SECOND_PERSON_REQUIRED);
      return applyRoleAssignment(runtime, tx, {
        actor,
        userId,
        role,
        scope: scope as RoleScope,
        reason,
      });
    },
  );
}

/**
 * The assignment itself (FIX-ID-002 D2), shared by `AssignRole` and `ApproveRoleChange`
 * (FIX-ID-009 D-12): the runner, its audit row and `ROLE_ASSIGNED`, in the caller's transaction,
 * with `actor` as the acting user. The caller has validated the input and the role.
 */
export async function applyRoleAssignment(
  runtime: CommandRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly userId: string;
    readonly role: { readonly id: string; readonly key: string };
    readonly scope: RoleScope;
    readonly reason: string;
  },
): Promise<CommandResult<RoleAssignmentDto>> {
  const { actor, userId, role, reason } = input;
  const scope: { readonly type: string; readonly id?: string } = input.scope;
  const result = await runtime.store.runAssignRole(tx, {
    actor,
    userId,
    roleId: role.id,
    // the runner refuses a scope id on `platform`, a missing one elsewhere, and `organization`
    scope: input.scope,
  });
  if (result.outcome === 'refused') throw result.error;
  const assignmentId = result.state.id;
  const scopeId = scope.id ?? null;
  await audit(runtime, tx, {
    actor: { type: 'user', id: actor.userId },
    action: 'identity.role_assignment.assign',
    resource: { type: 'role_assignment', id: assignmentId },
    reason,
    before: { ...result.audit.before },
    after: {
      ...result.audit.after,
      user_id: userId,
      role_key: role.key,
      scope_type: scope.type,
      scope_id: scopeId,
    },
  });
  const data: RoleAssignmentDto = Object.freeze({
    role_assignment_id: assignmentId,
    user_id: userId,
    role_key: role.key,
    scope: Object.freeze(scope.id === undefined ? { type: scope.type } : { ...scope }),
  });
  return appendCommandEvents(
    runtime,
    tx,
    { type: 'user', id: actor.userId },
    {
      outcome: 'created',
      aggregateId: assignmentId,
      data,
      event: {
        eventType: 'ROLE_ASSIGNED',
        aggregateType: 'role_assignment',
        aggregateId: assignmentId,
        facts: {
          role_assignment_id: assignmentId,
          user_id: userId,
          role_key: role.key,
          scope_type: scope.type,
          scope_id: scopeId,
        },
      },
    },
  );
}

export interface RevokeRoleCommandInput {
  readonly actor: UserActor;
  readonly assignmentId: string;
  /** `{ reason }`. */
  readonly body: unknown;
}

export interface RevokedRoleAssignmentDto {
  readonly role_assignment_id: string;
  readonly state: 'revoked';
}

export function revokeRole(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RevokeRoleCommandInput,
): Promise<CommandResult<RevokedRoleAssignmentDto>> {
  return observe(
    runtime,
    {
      operation: 'RevokeRole',
      aggregateType: 'role_assignment',
      ...(isRecord(input) && typeof input.assignmentId === 'string'
        ? { aggregateId: input.assignmentId }
        : {}),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('RevokeRole: input must be an object');
      const actor = assertUserActor(input.actor, 'RevokeRole');
      const assignmentId = readPathId(input.assignmentId, 'role_assignment_id');
      const reason = readReason(readBody(input.body, ['reason']));
      // D3: the revocation event names the assignment's user, role and scope, read before the change
      const existing = await runtime.store.loadAssignmentFacts(tx, assignmentId);
      // FIX-ID-009 D-14 (OD-W8-04 B): a staff role is changed only by ApproveRoleChange
      if (
        existing !== undefined &&
        (await runtime.store.findRoleByKey(tx, existing.roleKey))?.kind === 'staff'
      ) {
        throw new AppError(IDENTITY_SECOND_PERSON_REQUIRED);
      }
      return applyRoleRevocation(runtime, tx, { actor, assignmentId, reason, existing });
    },
  );
}

/**
 * The revocation itself (FIX-ID-002 D2, D3), shared by `RevokeRole` and `ApproveRoleChange`
 * (FIX-ID-009 D-12): the runner, its audit row and `ROLE_REVOKED`, in the caller's transaction.
 * `existing` is the assignment's facts read before the change.
 */
export async function applyRoleRevocation(
  runtime: CommandRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly assignmentId: string;
    readonly reason: string;
    readonly existing: Awaited<ReturnType<CommandRuntime['store']['loadAssignmentFacts']>>;
  },
): Promise<CommandResult<RevokedRoleAssignmentDto>> {
  const { actor, assignmentId, reason, existing } = input;
  const result = await runtime.store.runRevokeRole(tx, { actor, assignmentId });
  if (result.outcome === 'refused') throw result.error;
  await audit(runtime, tx, {
    actor: { type: 'user', id: actor.userId },
    action: 'identity.role_assignment.revoke',
    resource: { type: 'role_assignment', id: assignmentId },
    reason,
    before: { ...result.audit.before },
    after: { ...result.audit.after },
  });
  if (existing === undefined) throw new Error('RevokeRole: a revoked assignment was not readable');
  return appendCommandEvents(
    runtime,
    tx,
    { type: 'user', id: actor.userId },
    {
      outcome: 'changed',
      aggregateId: assignmentId,
      data: Object.freeze({ role_assignment_id: assignmentId, state: 'revoked' as const }),
      event: {
        eventType: 'ROLE_REVOKED',
        aggregateType: 'role_assignment',
        aggregateId: assignmentId,
        facts: {
          role_assignment_id: assignmentId,
          user_id: existing.userId,
          role_key: existing.roleKey,
          scope_type: existing.scopeType,
          scope_id: existing.scopeId,
        },
      },
    },
  );
}
