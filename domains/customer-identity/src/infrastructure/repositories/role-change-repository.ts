import type { QueryRow, Transaction } from '@fixora/platform-database';

import { IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND } from '../../domain/errors/identity-errors.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import { type Refused, refusal, stateInvalid } from '../../domain/state-machines/transition.js';
import { assertTransaction, assertUuid, onlyRow, write } from './sql.js';
import { actorRefusal, lockUsersForShare } from './transition-support.js';

/**
 * The role-change request repository (FIX-ID-009 plan decisions D-10 to D-12) over
 * `identity.role_change_requests`. A request is inserted `PROPOSED` and decided once, under a
 * `FOR UPDATE` lock on its row; the guard trigger repeats the one-way rule and the
 * `role_change_requests_second_person_check` CHECK repeats the second-person rule. The acting user
 * is locked `FOR SHARE` and must be allowed to act (an `ACTIVE` account), as the role runners do.
 * Statements bind every value and log nothing.
 */

export type RoleChangeKind = 'ASSIGN' | 'REVOKE';
export type RoleChangeStatus = 'PROPOSED' | 'APPROVED' | 'DECLINED';

export interface RoleChangeRequest {
  readonly id: string;
  readonly kind: RoleChangeKind;
  readonly userId: string;
  readonly roleId: string;
  readonly roleKey: string;
  readonly scopeType: 'platform';
  readonly roleAssignmentId: string | null;
  readonly status: RoleChangeStatus;
  readonly proposedBy: string;
  readonly proposedAt: Date;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly version: number;
}

interface RequestRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly user_id: string;
  readonly role_id: string;
  readonly role_key: string;
  readonly scope_type: string;
  readonly role_assignment_id: string | null;
  readonly status: string;
  readonly proposed_by: string;
  readonly proposed_at: Date;
  readonly decided_by: string | null;
  readonly decided_at: Date | null;
  readonly version: number;
}

const COLUMNS =
  'q.id, q.kind, q.user_id, q.role_id, r.key AS role_key, q.scope_type, q.role_assignment_id, q.status, q.proposed_by, q.proposed_at, q.decided_by, q.decided_at, q.version';

export const INSERT_ROLE_CHANGE_SQL = `WITH inserted AS (INSERT INTO identity.role_change_requests (kind, user_id, role_id, scope_type, role_assignment_id, proposed_by) VALUES ($1, $2, $3, 'platform', $4, $5) RETURNING *) SELECT ${COLUMNS} FROM inserted q JOIN identity.roles r ON r.id = q.role_id`;
export const LOCK_ROLE_CHANGE_SQL = `SELECT ${COLUMNS} FROM identity.role_change_requests q JOIN identity.roles r ON r.id = q.role_id WHERE q.id = $1 FOR UPDATE OF q`;
export const DECIDE_ROLE_CHANGE_SQL = `WITH updated AS (UPDATE identity.role_change_requests SET status = $2, decided_by = $3, decided_at = GREATEST(now(), proposed_at), role_assignment_id = COALESCE($4, role_assignment_id), version = version + 1, updated_at = now() WHERE id = $1 AND status = 'PROPOSED' RETURNING *) SELECT ${COLUMNS} FROM updated q JOIN identity.roles r ON r.id = q.role_id`;
export const LIST_ROLE_CHANGES_SQL = `SELECT ${COLUMNS} FROM identity.role_change_requests q JOIN identity.roles r ON r.id = q.role_id WHERE ($1::text IS NULL OR q.status = $1) AND ($2::uuid IS NULL OR q.id > $2) ORDER BY q.id LIMIT $3`;

export const PROPOSER_ELIGIBLE_SQL =
  "SELECT EXISTS (SELECT 1 FROM identity.users u JOIN identity.role_assignments ra ON ra.user_id = u.id AND ra.revoked_at IS NULL AND ra.scope_type = 'platform' JOIN identity.role_permissions rp ON rp.role_id = ra.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE u.id = $1 AND u.status = 'ACTIVE' AND u.erased_at IS NULL AND p.key = 'role-change.propose') AS eligible";
export const ACTIVE_ASSIGNMENT_SQL =
  'SELECT revoked_at IS NULL AS active FROM identity.role_assignments WHERE id = $1';

function toRequest(row: RequestRow): RoleChangeRequest {
  if (
    (row.kind !== 'ASSIGN' && row.kind !== 'REVOKE') ||
    (row.status !== 'PROPOSED' && row.status !== 'APPROVED' && row.status !== 'DECLINED') ||
    row.scope_type !== 'platform'
  ) {
    stateInvalid();
  }
  return Object.freeze({
    id: row.id,
    kind: row.kind,
    userId: row.user_id,
    roleId: row.role_id,
    roleKey: row.role_key,
    scopeType: 'platform',
    roleAssignmentId: row.role_assignment_id,
    status: row.status,
    proposedBy: row.proposed_by,
    proposedAt: row.proposed_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    version: row.version,
  });
}

/** The acting user may act (an `ACTIVE` account), or the refusal. */
async function actingRefusal(
  tx: Transaction,
  actor: IdentityActor & { readonly type: 'user' },
  operation: 'AssignRole' | 'RevokeRole',
): Promise<Refused | undefined> {
  return actorRefusal(await lockUsersForShare(tx, [actor.userId]), actor, operation, undefined);
}

export interface NewRoleChange {
  readonly kind: RoleChangeKind;
  readonly userId: string;
  readonly roleId: string;
  /** The assignment a revocation ends; `null` for an assignment. */
  readonly roleAssignmentId: string | null;
  readonly proposedBy: string;
}

export const roleChangeRepository = Object.freeze({
  /** Locks the actor and inserts a `PROPOSED` request; a second open one is a refusal (D-11). */
  async propose(
    tx: Transaction,
    actor: IdentityActor & { readonly type: 'user' },
    input: NewRoleChange,
  ): Promise<{ readonly refused: Refused } | { readonly request: RoleChangeRequest }> {
    assertTransaction(tx, 'ProposeRoleChange');
    const refused = await actingRefusal(
      tx,
      actor,
      input.kind === 'ASSIGN' ? 'AssignRole' : 'RevokeRole',
    );
    if (refused !== undefined) return { refused };
    const result = await write<RequestRow>(tx, INSERT_ROLE_CHANGE_SQL, [
      input.kind,
      assertUuid(input.userId, 'ProposeRoleChange', 'userId'),
      assertUuid(input.roleId, 'ProposeRoleChange', 'roleId'),
      input.roleAssignmentId,
      assertUuid(input.proposedBy, 'ProposeRoleChange', 'proposedBy'),
    ]);
    return { request: toRequest(onlyRow(result, 'ProposeRoleChange')) };
  },

  /** Locks the actor, then the request `FOR UPDATE`; an unknown id is a 404 refusal. */
  async lockForDecision(
    tx: Transaction,
    actor: IdentityActor & { readonly type: 'user' },
    requestId: string,
    operation: 'ApproveRoleChange' | 'DeclineRoleChange',
  ): Promise<{ readonly refused: Refused } | { readonly request: RoleChangeRequest }> {
    assertTransaction(tx, operation);
    // the account rule of the role commands: an ACTIVE account may act
    const refused = await actingRefusal(tx, actor, 'AssignRole');
    if (refused !== undefined) return { refused };
    const result = await tx.query<RequestRow>(LOCK_ROLE_CHANGE_SQL, [
      assertUuid(requestId, operation, 'requestId'),
    ]);
    const row = result.rows[0];
    if (row === undefined) {
      return { refused: refusal(IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND) };
    }
    return { request: toRequest(row) };
  },

  /** `PROPOSED -> APPROVED` or `-> DECLINED`, once; the caller holds the row lock. */
  async decide(
    tx: Transaction,
    input: {
      readonly requestId: string;
      readonly status: 'APPROVED' | 'DECLINED';
      readonly decidedBy: string;
      readonly roleAssignmentId: string | null;
    },
  ): Promise<RoleChangeRequest> {
    const result = await write<RequestRow>(tx, DECIDE_ROLE_CHANGE_SQL, [
      input.requestId,
      input.status,
      input.decidedBy,
      input.roleAssignmentId,
    ]);
    return toRequest(
      onlyRow(result, input.status === 'APPROVED' ? 'ApproveRoleChange' : 'DeclineRoleChange'),
    );
  },

  /**
   * Whether the proposer may still propose at the approval (FIX-ID-009 review m-2): an `ACTIVE`,
   * not erased account holding `role-change.propose` through an active platform role now.
   */
  async proposerStillEligible(tx: Transaction, proposerId: string): Promise<boolean> {
    const result = await tx.query<{ eligible: boolean }>(PROPOSER_ELIGIBLE_SQL, [
      assertUuid(proposerId, 'ApproveRoleChange', 'proposedBy'),
    ]);
    return result.rows[0]?.eligible === true;
  },

  /** Whether the assignment exists and has not ended. */
  async isActiveAssignment(tx: Transaction, assignmentId: string): Promise<boolean> {
    const result = await tx.query<{ active: boolean }>(ACTIVE_ASSIGNMENT_SQL, [
      assertUuid(assignmentId, 'ProposeRoleChange', 'assignmentId'),
    ]);
    return result.rows[0]?.active === true;
  },

  /** One keyset page, ordered by id; `limit` rows at most. */
  async list(
    tx: Transaction,
    input: {
      readonly status: RoleChangeStatus | null;
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<readonly RoleChangeRequest[]> {
    const result = await tx.query<RequestRow>(LIST_ROLE_CHANGES_SQL, [
      input.status,
      input.after,
      input.limit,
    ]);
    return Object.freeze(result.rows.map(toRequest));
  },
});
