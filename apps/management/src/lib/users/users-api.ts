import type {
  AssignRoleRequest,
  ClosedAccountResponse,
  RevealedContactDetailsResponse,
  RevokedRoleAssignmentResponse,
  RoleAssignmentResponse,
  RoleChangeRequestPageResponse,
  RoleChangeRequestResponse,
  StaffRoleAssignmentPageResponse,
  StaffRoleListResponse,
  StaffUserLookupResponse,
  StaffUserPageResponse,
  StaffUserResponse,
  UserAccountResponse,
} from '@fixora/api-client';
import { refusedWith } from '@fixora/staff-shell';

import {
  type CommandDeps,
  type CommandResult,
  isExpiredForCommand,
  keyed,
  readWith,
  submit,
  submitRepeatable,
} from '../commands/command-api';
import { roleIsHeld, type UserRefusal, userRefusalOf } from './refusals';

/**
 * Every call the access screens make (FIX-MGMT-012 D-2, D-3): the Customer & Identity staff routes
 * under `/api/v1/manage/`, through the shared command layer. The reads take no key (none is
 * idempotent, FIX-ID-009: a stored answer would keep what it read); the email lookup and the reveal
 * are POST reads with no key. Every command takes one key per submission, reused on a retry of the
 * same body, so a step-up resend is the same request (FIX-API-003). Assign, revoke, propose, approve,
 * suspend, reinstate, close and the reveal are staff power actions (`POWER_ACTIONS`); a decline is
 * not.
 */

export type UsersResult<T> = CommandResult<T, UserRefusal>;

export const USERS_SCOPE = 'access';

export const readRoles = (deps: CommandDeps): Promise<UsersResult<StaffRoleListResponse>> =>
  readWith(deps, userRefusalOf, (correlationId) => deps.api.call('listRoles', { correlationId }));

export interface UserFilter {
  readonly status: '' | 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  readonly roleKey: string;
}

export const readUsers = (
  deps: CommandDeps,
  filter: UserFilter,
  after: string | undefined,
): Promise<UsersResult<StaffUserPageResponse>> =>
  readWith(deps, userRefusalOf, (correlationId) =>
    deps.api.call('listUsers', {
      query: {
        ...(filter.status === '' ? {} : { status: filter.status }),
        ...(filter.roleKey === '' ? {} : { role_key: filter.roleKey }),
        ...(after === undefined ? {} : { after }),
      },
      correlationId,
    }),
  );

/** An exact lookup; the address goes in the body, never in a URL (FIX-ID-009 D-7). */
export const findUsers = (
  deps: CommandDeps,
  email: string,
): Promise<UsersResult<StaffUserLookupResponse>> =>
  readWith(deps, userRefusalOf, (correlationId) =>
    deps.api.call('findUsersByEmail', { body: { email }, correlationId }),
  );

export const readUser = (
  deps: CommandDeps,
  userId: string,
): Promise<UsersResult<StaffUserResponse>> =>
  readWith(deps, userRefusalOf, (correlationId) =>
    deps.api.call('getUser', { params: { userId }, correlationId }),
  );

/** One user's assignments, ended ones included: the history of who held what. */
export const readAssignments = (
  deps: CommandDeps,
  userId: string,
): Promise<UsersResult<StaffRoleAssignmentPageResponse>> =>
  readWith(deps, userRefusalOf, (correlationId) =>
    deps.api.call('listRoleAssignments', {
      query: { user_id: userId, include_revoked: true },
      correlationId,
    }),
  );

export const readProposals = (
  deps: CommandDeps,
): Promise<UsersResult<RoleChangeRequestPageResponse>> =>
  readWith(deps, userRefusalOf, (correlationId) =>
    deps.api.call('listRoleChangeRequests', { query: { status: 'PROPOSED' }, correlationId }),
  );

/** The reveal: a power action with a reason, kept in the audit row only; no key (not idempotent). */
export const revealContacts = (
  deps: CommandDeps,
  userId: string,
  reason: string,
): Promise<UsersResult<RevealedContactDetailsResponse>> =>
  readWith(
    deps,
    userRefusalOf,
    (correlationId) =>
      deps.api.call('revealUserContactDetails', {
        params: { userId },
        body: { reason },
        correlationId,
      }),
    // a power action: a refusal for a fresh sign-in goes to the step-up, never to a renewal and a resend
    isExpiredForCommand,
  );

export function assignRole(
  deps: CommandDeps,
  userId: string,
  body: AssignRoleRequest,
): Promise<UsersResult<RoleAssignmentResponse>> {
  return submitRepeatable(
    deps,
    userRefusalOf,
    roleIsHeld,
    `${USERS_SCOPE}:assign:${userId}`,
    { role: body.role_key, scope: body.scope },
    body,
    (intent) => deps.api.call('assignRole', { params: { userId }, body, ...keyed(intent) }),
  );
}

export function revokeRole(
  deps: CommandDeps,
  assignmentId: string,
  reason: string,
): Promise<UsersResult<RevokedRoleAssignmentResponse>> {
  const body = { reason };
  return submit(deps, userRefusalOf, `${USERS_SCOPE}:revoke:${assignmentId}`, body, (intent) =>
    deps.api.call('revokeRole', { params: { assignmentId }, body, ...keyed(intent) }),
  );
}

export type Proposal =
  | { readonly kind: 'assign'; readonly userId: string; readonly roleKey: string }
  | { readonly kind: 'revoke'; readonly assignmentId: string };

export function proposeChange(
  deps: CommandDeps,
  proposal: Proposal,
  reason: string,
): Promise<UsersResult<RoleChangeRequestResponse>> {
  const body =
    proposal.kind === 'assign'
      ? { kind: 'assign' as const, user_id: proposal.userId, role_key: proposal.roleKey, reason }
      : { kind: 'revoke' as const, role_assignment_id: proposal.assignmentId, reason };
  const target = proposal.kind === 'assign' ? proposal.userId : proposal.assignmentId;
  return submitRepeatable(
    deps,
    userRefusalOf,
    refusedWith('IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED'),
    `${USERS_SCOPE}:propose:${target}`,
    proposal,
    body,
    (intent) => deps.api.call('proposeRoleChange', { body, ...keyed(intent) }),
  );
}

export function decideChange(
  deps: CommandDeps,
  decision: 'approve' | 'decline',
  requestId: string,
  reason: string,
): Promise<UsersResult<RoleChangeRequestResponse>> {
  const body = { reason };
  const scope = `${USERS_SCOPE}:${decision}:${requestId}`;
  return submit(deps, userRefusalOf, scope, body, (intent) =>
    decision === 'approve'
      ? deps.api.call('approveRoleChange', { params: { requestId }, body, ...keyed(intent) })
      : deps.api.call('declineRoleChange', { params: { requestId }, body, ...keyed(intent) }),
  );
}

/** Suspend, reinstate or close, at the version the screen read. */
export function changeAccount(
  deps: CommandDeps,
  step: 'suspend' | 'reinstate' | 'close',
  userId: string,
  expectedVersion: number,
  reason: string,
): Promise<UsersResult<UserAccountResponse | ClosedAccountResponse>> {
  const body = { expected_version: expectedVersion, reason };
  const scope = `${USERS_SCOPE}:${step}:${userId}`;
  return submit(deps, userRefusalOf, scope, body, (intent) => {
    const input = { params: { userId }, body, ...keyed(intent) };
    switch (step) {
      case 'suspend':
        return deps.api.call('suspendUser', input);
      case 'reinstate':
        return deps.api.call('reinstateUser', input);
      case 'close':
        return deps.api.call('closeUserAccount', input);
    }
  });
}
