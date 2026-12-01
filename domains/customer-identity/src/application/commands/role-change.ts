import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  IDENTITY_LAST_ROLE_CHANGE_DECIDER,
  IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE,
  IDENTITY_ROLE_NOT_FOUND,
  IDENTITY_SECOND_PERSON_REQUIRED,
  IDENTITY_TRANSITION_NOT_ALLOWED,
} from '../../domain/errors/identity-errors.js';
import { isSnakeKey, isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type RoleChangeRequest,
  roleChangeRepository,
} from '../../infrastructure/repositories/role-change-repository.js';
import { type RoleChangeRequestDto, roleChangeDto } from '../queries/staff-reads.js';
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
import { applyRoleAssignment, applyRoleRevocation } from './roles.js';

/**
 * A second person for staff role changes (FIX-ID-009 plan decisions D-10 to D-13; founder round 23,
 * OD-W8-04 option B). A change of a role whose kind is `staff` (today `platform_admin` and
 * `ops_agent`) is proposed by one user and applied only when another user approves it:
 *
 * - `ProposeRoleChange` records the intent (`PROPOSED`); nothing about anyone's access changes.
 * - `ApproveRoleChange` refuses the proposer, and the subject of an assignment (`IDENTITY_SECOND_PERSON_REQUIRED`; the subject of a revocation may approve it, lead ruling M-1); it refuses a proposer who is no longer an `ACTIVE` holder of `role-change.propose` (`IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE`);
 *   then applies the assignment or revocation through the FIX-ID-002 cores (their refusals, audit
 *   row and `ROLE_ASSIGNED` or `ROLE_REVOKED` unchanged, the approver as actor) and marks the request
 *   `APPROVED`, all in one transaction.
 * - `DeclineRoleChange` closes a proposal without applying it; the proposer may withdraw their own; the subject of a proposal they did not make may not decline it.
 *
 * Each step needs a reason, recorded in its audit row only (the request holds no free text).
 */

export const ROLE_CHANGE_PROPOSE = declareIdentityPermission({
  key: 'role-change.propose',
  description:
    'Propose the assignment or revocation of a staff role, with a reason (ProposeRoleChange; privileged).',
});

export const ROLE_CHANGE_DECIDE = declareIdentityPermission({
  key: 'role-change.decide',
  description:
    "Approve (applying it) or decline a proposed staff role change, with a reason; never one's own proposal (ApproveRoleChange, DeclineRoleChange; privileged).",
});

export interface ProposeRoleChangeInput {
  readonly actor: UserActor;
  /** `{ kind: 'assign', user_id, role_key, reason }` or `{ kind: 'revoke', role_assignment_id, reason }`. */
  readonly body: unknown;
}

export interface DecideRoleChangeInput {
  readonly actor: UserActor;
  readonly requestId: string;
  /** `{ reason }`. */
  readonly body: unknown;
}

function requestAudit(
  request: RoleChangeRequest,
): Readonly<Record<string, string | number | null>> {
  return {
    kind: request.kind,
    status: request.status,
    user_id: request.userId,
    role_key: request.roleKey,
    scope_type: request.scopeType,
    role_assignment_id: request.roleAssignmentId,
  };
}

export function proposeRoleChange(
  runtime: CommandRuntime,
  tx: Transaction,
  input: ProposeRoleChangeInput,
): Promise<CommandResult<RoleChangeRequestDto>> {
  return observe(
    runtime,
    { operation: 'ProposeRoleChange', aggregateType: 'role_change_request' },
    async () => {
      if (!isRecord(input)) throw new TypeError('ProposeRoleChange: input must be an object');
      const actor = assertUserActor(input.actor, 'ProposeRoleChange');
      const raw = input.body;
      const kind = isRecord(raw) ? raw.kind : undefined;
      if (kind !== 'assign' && kind !== 'revoke') {
        readBody(raw, ['kind', 'user_id', 'role_key', 'role_assignment_id', 'reason']);
        throw requestInvalid(['kind']);
      }
      const body =
        kind === 'assign'
          ? readBody(raw, ['kind', 'user_id', 'role_key', 'reason'])
          : readBody(raw, ['kind', 'role_assignment_id', 'reason']);
      let target: {
        readonly userId: string;
        readonly roleKey: string;
        readonly assignmentId: string | null;
      };
      if (kind === 'assign') {
        const invalid: string[] = [];
        if (!isUuid(body.user_id)) invalid.push('user_id');
        if (!isSnakeKey(body.role_key)) invalid.push('role_key');
        if (invalid.length > 0) throw requestInvalid(invalid);
        target = {
          userId: body.user_id as string,
          roleKey: body.role_key as string,
          assignmentId: null,
        };
      } else {
        if (!isUuid(body.role_assignment_id)) throw requestInvalid(['role_assignment_id']);
        const assignmentId = body.role_assignment_id;
        const facts = await runtime.store.loadAssignmentFacts(tx, assignmentId);
        const active = await roleChangeRepository.isActiveAssignment(tx, assignmentId);
        // an unknown or ended assignment cannot be revoked (the FIX-ID-003 refusal of RevokeRole)
        if (facts === undefined || !active) throw new AppError(IDENTITY_TRANSITION_NOT_ALLOWED);
        target = { userId: facts.userId, roleKey: facts.roleKey, assignmentId };
      }
      const reason = readReason(body);
      const role = await runtime.store.findRoleByKey(tx, target.roleKey);
      if (role === undefined) throw new AppError(IDENTITY_ROLE_NOT_FOUND);
      // D-12: only a staff role goes through a proposal; any other role is assignRole's
      if (role.kind !== 'staff' || role.scopeType !== 'platform') {
        throw requestInvalid([kind === 'assign' ? 'role_key' : 'role_assignment_id']);
      }
      const proposed = await roleChangeRepository.propose(tx, actor, {
        kind: kind === 'assign' ? 'ASSIGN' : 'REVOKE',
        userId: target.userId,
        roleId: role.id,
        roleAssignmentId: target.assignmentId,
        proposedBy: actor.userId,
      });
      if ('refused' in proposed) throw proposed.refused.error;
      const request = proposed.request;
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.role_change.propose',
        resource: { type: 'role_change_request', id: request.id },
        reason,
        after: requestAudit(request),
      });
      return {
        outcome: 'created',
        aggregateId: request.id,
        data: roleChangeDto(request),
        event: null,
      };
    },
  );
}

/** The request, locked, still `PROPOSED`; the actor allowed to act. */
async function openRequest(
  tx: Transaction,
  actor: UserActor,
  requestId: string,
  operation: 'ApproveRoleChange' | 'DeclineRoleChange',
): Promise<RoleChangeRequest> {
  const locked = await roleChangeRepository.lockForDecision(tx, actor, requestId, operation);
  if ('refused' in locked) throw locked.refused.error;
  if (locked.request.status !== 'PROPOSED') throw new AppError(IDENTITY_TRANSITION_NOT_ALLOWED);
  return locked.request;
}

export function approveRoleChange(
  runtime: CommandRuntime,
  tx: Transaction,
  input: DecideRoleChangeInput,
): Promise<CommandResult<RoleChangeRequestDto>> {
  return observe(
    runtime,
    {
      operation: 'ApproveRoleChange',
      aggregateType: 'role_change_request',
      ...(isRecord(input) && typeof input.requestId === 'string'
        ? { aggregateId: input.requestId }
        : {}),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('ApproveRoleChange: input must be an object');
      const actor = assertUserActor(input.actor, 'ApproveRoleChange');
      const requestId = readPathId(input.requestId, 'role_change_request_id');
      const reason = readReason(readBody(input.body, ['reason']));
      const request = await openRequest(tx, actor, requestId, 'ApproveRoleChange');
      // OD-W8-04 B: a second person, who did not propose it. Lead ruling M-1 (2026-11-28): for an
      // assignment the subject may not approve it either (no one grants themselves staff
      // authority); a revocation only removes access, so its subject may approve it
      if (
        actor.userId === request.proposedBy ||
        (request.kind === 'ASSIGN' && actor.userId === request.userId)
      ) {
        throw new AppError(IDENTITY_SECOND_PERSON_REQUIRED);
      }
      // review m-2: the proposer must still be an ACTIVE account allowed to propose; otherwise the
      // request stays PROPOSED for a decline (no expiry period is set: none is decided)
      // review round m-A: the approver's own grant is share-locked too, so two approvals that
      // revoke each other's grants serialise (the second then finds its proposer ineligible)
      await roleChangeRepository.lockApproverGrant(tx, actor.userId);
      if (!(await roleChangeRepository.proposerStillEligible(tx, request.proposedBy))) {
        throw new AppError(IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE);
      }
      let assignmentId: string;
      if (request.kind === 'ASSIGN') {
        const applied = await applyRoleAssignment(runtime, tx, {
          actor,
          userId: request.userId,
          role: { id: request.roleId, key: request.roleKey },
          scope: { type: 'platform' },
          reason,
        });
        assignmentId = applied.data.role_assignment_id;
      } else {
        if (request.roleAssignmentId === null) throw new Error('a revocation names no assignment');
        assignmentId = request.roleAssignmentId;
        await applyRoleRevocation(runtime, tx, {
          actor,
          assignmentId,
          reason,
          existing: await runtime.store.loadAssignmentFacts(tx, assignmentId),
        });
        // review round m-A: never the last ACTIVE holder of role-change.decide (fail closed; the
        // whole approval rolls back and the request stays PROPOSED)
        if ((await roleChangeRepository.countDeciders(tx)) === 0) {
          throw new AppError(IDENTITY_LAST_ROLE_CHANGE_DECIDER);
        }
      }
      const decided = await roleChangeRepository.decide(tx, {
        requestId,
        status: 'APPROVED',
        decidedBy: actor.userId,
        roleAssignmentId: assignmentId,
      });
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.role_change.approve',
        resource: { type: 'role_change_request', id: requestId },
        reason,
        before: { status: request.status },
        after: requestAudit(decided),
      });
      return {
        outcome: 'changed',
        aggregateId: requestId,
        data: roleChangeDto(decided),
        // the assignment's event was appended by the core, in this transaction
        event: null,
      };
    },
  );
}

export function declineRoleChange(
  runtime: CommandRuntime,
  tx: Transaction,
  input: DecideRoleChangeInput,
): Promise<CommandResult<RoleChangeRequestDto>> {
  return observe(
    runtime,
    {
      operation: 'DeclineRoleChange',
      aggregateType: 'role_change_request',
      ...(isRecord(input) && typeof input.requestId === 'string'
        ? { aggregateId: input.requestId }
        : {}),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('DeclineRoleChange: input must be an object');
      const actor = assertUserActor(input.actor, 'DeclineRoleChange');
      const requestId = readPathId(input.requestId, 'role_change_request_id');
      const reason = readReason(readBody(input.body, ['reason']));
      const request = await openRequest(tx, actor, requestId, 'DeclineRoleChange');
      // review m-1: the subject may not decline a proposal about themselves, unless they proposed
      // it (a proposer may always withdraw their own proposal)
      if (actor.userId === request.userId && actor.userId !== request.proposedBy) {
        throw new AppError(IDENTITY_SECOND_PERSON_REQUIRED);
      }
      const decided = await roleChangeRepository.decide(tx, {
        requestId,
        status: 'DECLINED',
        decidedBy: actor.userId,
        roleAssignmentId: null,
      });
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.role_change.decline',
        resource: { type: 'role_change_request', id: requestId },
        reason,
        before: { status: request.status },
        after: requestAudit(decided),
      });
      return {
        outcome: 'changed',
        aggregateId: requestId,
        data: roleChangeDto(decided),
        event: null,
      };
    },
  );
}
