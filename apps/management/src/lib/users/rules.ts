import type { StaffRoleListResponse, StaffUserResponse } from '@fixora/api-client';

/**
 * The presentation rules of the access screens (FIX-MGMT-012 D-3 to D-6). None of them decides: each
 * route authorises its own call and the server's refusal is shown. They only keep the screen from
 * offering what the server would refuse: a step the person's permission list does not hold, a
 * transition the account's state does not allow, a role the catalog does not list (AC-3), and, for a
 * staff role, the one-person path the server refuses (OD-W8-04 B). No role name is tested here: the
 * catalog's kind and scope type are data (ADR-0012 R10, R19).
 */

export type AccountStep = 'suspend' | 'reinstate' | 'close';

export const ACCOUNT_STEP_PERMISSION: Readonly<Record<AccountStep, string>> = Object.freeze({
  suspend: 'user.suspend',
  reinstate: 'user.reinstate',
  close: 'user.close',
});

/**
 * The identity routes' other keys (FIX-ID-009; migration 0102, `platform_admin`); the page key,
 * `user.read`, is in `../access`.
 */
export const USER_FIND_BY_EMAIL_PERMISSION = 'user.find-by-email';
export const USER_CONTACT_REVEAL_PERMISSION = 'user.contact.reveal';
export const ROLE_ASSIGNMENT_READ_PERMISSION = 'role-assignment.read';
export const ROLE_ASSIGN_PERMISSION = 'role.assign';
export const ROLE_REVOKE_PERMISSION = 'role.revoke';
export const ROLE_CHANGE_PROPOSE_PERMISSION = 'role-change.propose';
export const ROLE_CHANGE_DECIDE_PERMISSION = 'role-change.decide';

/**
 * The account's state machine (Customer & Identity D1): suspend from ACTIVE, reinstate from
 * SUSPENDED, close from every state but CLOSED. An erased account takes nothing.
 */
export function accountStepsFor(status: string, erased: boolean): readonly AccountStep[] {
  if (erased) return [];
  switch (status) {
    case 'ACTIVE':
      return ['suspend', 'close'];
    case 'SUSPENDED':
      return ['reinstate', 'close'];
    case 'PENDING_VERIFICATION':
      return ['close'];
    default:
      return [];
  }
}

/** The reason every one of these commands takes: not blank, at most 500 characters, one line. */
export const MAX_REASON_LENGTH = 500;

// eslint-disable-next-line no-control-regex -- the server's own rule: no control character
const CONTROL = /[\u0000-\u001f\u007f]/;

export function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return 'Give a reason.';
  if (reason.length > MAX_REASON_LENGTH) return `At most ${String(MAX_REASON_LENGTH)} characters.`;
  if (CONTROL.test(reason)) return 'One line, with no control characters.';
  return undefined;
}

export type CatalogRole = StaffRoleListResponse['roles'][number];

/** How a role is given or taken: directly, or proposed by one person and approved by another. */
export type RolePath = 'direct' | 'two_person';

/** A staff role is changed only through a proposal and another person's approval (OD-W8-04 B). */
export const pathOf = (kind: string): RolePath => (kind === 'staff' ? 'two_person' : 'direct');

/** The permission the path of a role kind needs, to give or to take it. */
export function changePermission(kind: string, change: 'assign' | 'revoke'): string {
  if (pathOf(kind) === 'two_person') return ROLE_CHANGE_PROPOSE_PERMISSION;
  return change === 'assign' ? ROLE_ASSIGN_PERMISSION : ROLE_REVOKE_PERMISSION;
}

/**
 * The roles the screen offers to give (AC-3): only roles the server's catalog lists, only at a scope
 * the command takes (platform, or market when markets can be named; an organization role is given in
 * the organization, ADR-0012 R8), a staff role only at platform scope (a proposal names no scope),
 * only on a path this person's list holds, and never a platform role the user already holds.
 */
export function offerableRoles(
  catalog: readonly CatalogRole[],
  user: Pick<StaffUserResponse, 'role_assignments'>,
  permissions: readonly string[],
  marketsKnown: boolean,
): readonly CatalogRole[] {
  const heldAtPlatform = new Set(
    user.role_assignments
      .filter((assignment) => assignment.scope.type === 'platform')
      .map((assignment) => assignment.role_key),
  );
  return catalog.filter((role) => {
    if (!permissions.includes(changePermission(role.role_kind, 'assign'))) return false;
    if (role.scope_type === 'platform') return !heldAtPlatform.has(role.role_key);
    if (role.scope_type === 'market') return marketsKnown && pathOf(role.role_kind) === 'direct';
    return false;
  });
}

export interface RequestView {
  readonly kind: 'assign' | 'revoke';
  readonly user_id: string;
  readonly proposed_by: string;
}

/**
 * Which decisions on a proposed change the screen offers to `me` (FIX-ID-009 D-12, D-13): the proposer
 * and the subject of an assignment may not approve; the subject of a proposal they did not make may
 * not decline it (the proposer may withdraw their own). The server decides again.
 */
export function decisionsFor(
  request: RequestView,
  me: string | undefined,
): { readonly approve: boolean; readonly decline: boolean } {
  if (me === undefined) return { approve: false, decline: false };
  const proposer = request.proposed_by === me;
  const subject = request.user_id === me;
  return {
    approve: !proposer && !(subject && request.kind === 'assign'),
    decline: proposer || !subject,
  };
}

/** A short form of an identifier for a table cell; the full one stays in the link and its title. */
export const shortId = (id: string): string => id.slice(0, 8);
