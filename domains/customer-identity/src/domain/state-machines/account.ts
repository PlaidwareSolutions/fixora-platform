import type { Refused, TransitionResult, TransitionRule } from './transition.js';
import { applyRule, changed, isRefused, ruleFor, refusal, stateInvalid } from './transition.js';
import { type User, type UserStatus, isUserStatus } from '../aggregates/user-account.js';
import {
  IDENTITY_ACCOUNT_RESTRICTED,
  IDENTITY_REASON_REQUIRED,
} from '../errors/identity-errors.js';

/**
 * The Account state machine (specification section 5 and the amendment of 2026-11-02; FIX-ID-003
 * decisions D1 to D3) and the account-status guards of invariant 5. `CLOSED` is reachable from
 * every non-closed state and is terminal. `ReinstateUser` is the only way back to `ACTIVE` from
 * `SUSPENDED` and needs a reason.
 */

export const ACCOUNT_OPERATIONS = Object.freeze([
  'VerifyUser',
  'SuspendUser',
  'ReinstateUser',
  'CloseAccount',
] as const);

export type AccountOperation = (typeof ACCOUNT_OPERATIONS)[number];

/** D1, Account, verbatim from the requirement. */
export const ACCOUNT_TRANSITIONS: Readonly<Record<AccountOperation, TransitionRule<UserStatus>>> =
  Object.freeze({
    VerifyUser: Object.freeze({
      from: Object.freeze(['PENDING_VERIFICATION'] as const),
      to: 'ACTIVE',
    }),
    SuspendUser: Object.freeze({ from: Object.freeze(['ACTIVE'] as const), to: 'SUSPENDED' }),
    ReinstateUser: Object.freeze({ from: Object.freeze(['SUSPENDED'] as const), to: 'ACTIVE' }),
    CloseAccount: Object.freeze({
      from: Object.freeze(['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED'] as const),
      to: 'CLOSED',
    }),
  });

export const MAX_REASON_LENGTH = 500;

const CONTROL_CHARACTER = /\p{Cc}/u;

/** A `ReinstateUser` reason: not blank, at most 500 characters, no control character. */
export function isReason(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_REASON_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

function knownStatus(status: unknown): UserStatus {
  return isUserStatus(status) ? status : stateInvalid();
}

/**
 * One account transition: the user with its new status (same id and version, so the repository
 * saves it at the version read), or the D2 refusal. The reason of `ReinstateUser` is checked by
 * `reinstateUser`, never echoed into the audit summary.
 */
export function transitionAccount(user: User, operation: AccountOperation): TransitionResult<User> {
  const current = knownStatus(user.status);
  const rule = ruleFor(ACCOUNT_TRANSITIONS, operation, 'transitionAccount');
  const outcome = applyRule('account', operation, rule, current);
  if (isRefused(outcome)) return outcome;
  return changed(
    Object.freeze({ ...user, status: outcome.to }),
    { user_id: user.id, status: current },
    { user_id: user.id, status: outcome.to },
  );
}

export const verifyUser = (user: User): TransitionResult<User> =>
  transitionAccount(user, 'VerifyUser');

export const suspendUser = (user: User): TransitionResult<User> =>
  transitionAccount(user, 'SuspendUser');

/** `SUSPENDED -> ACTIVE` with a required reason (OD-ID-003-02). */
export function reinstateUser(
  user: User,
  input: { readonly reason: string },
): TransitionResult<User> {
  const result = transitionAccount(user, 'ReinstateUser');
  if (result.outcome === 'refused') return result;
  if (!isReason(input.reason)) return refusal(IDENTITY_REASON_REQUIRED);
  return result;
}

export const closeUserAccount = (user: User): TransitionResult<User> =>
  transitionAccount(user, 'CloseAccount');

/**
 * The protected mutations of this domain an account performs (specification section 7, plus
 * `ReinstateUser` and the household's invitation revocation). `RegisterUser` has no acting account.
 */
export const ACTOR_OPERATIONS = Object.freeze([
  'VerifyUser',
  'SuspendUser',
  'ReinstateUser',
  'CloseAccount',
  'CreateHousehold',
  'InviteHouseholdMember',
  'AcceptHouseholdInvitation',
  'RevokeHouseholdInvitation',
  'GrantPropertyAccess',
  'RevokePropertyAccess',
  'GrantConsent',
  'WithdrawConsent',
  'AcceptTerms',
  'UpdateCommunicationPreference',
  'AssignRole',
  'RevokeRole',
  'InviteToOrganization',
  'AcceptOrganizationInvitation',
  'RevokeOrganizationInvitation',
  'RemoveOrganizationMember',
  'ChangeOrganizationMemberRoles',
  // FIX-ID-008 (plan D-13): an ACTIVE account sets its own contact address; no restricted status may
  'SetContactAddress',
] as const);

export type ActorOperation = (typeof ACTOR_OPERATIONS)[number];

/**
 * The ADR-0012 R18 recovery and privacy flows FIX-ID-003 approves, per account status (D3 1a):
 * `SUSPENDED` may close the account and withdraw consent (invariant 5); `PENDING_VERIFICATION`
 * keeps FIX-ID-002's fail-closed list until OD-ID-002-02 is decided; `CLOSED` keeps nothing (FD-14
 * F-1 goes to counsel); `ACTIVE` performs every operation. Each exception covers the restricted
 * account's own account only: invariant 5 allows privacy flows for the suspended account itself,
 * never a closure or withdrawal of another user's account or consent.
 */
export const RESTRICTED_ACCOUNT_ALLOWS: Readonly<
  Record<Exclude<UserStatus, 'ACTIVE'>, readonly ActorOperation[]>
> = Object.freeze({
  PENDING_VERIFICATION: Object.freeze([
    'AcceptTerms',
    'GrantConsent',
    'WithdrawConsent',
    'CloseAccount',
  ] as const),
  SUSPENDED: Object.freeze(['CloseAccount', 'WithdrawConsent'] as const),
  CLOSED: Object.freeze([] as const),
});

function assertOperation<O extends string>(list: readonly O[], value: unknown, guard: string): O {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) {
    throw new TypeError(`${guard}: unknown operation ${String(value)}`);
  }
  return value as O;
}

/**
 * The actor rule (invariant 5): may an account in `status` perform `operation`? Applied to the
 * acting user only; a `system` actor has no account status. `ownAccount` is true exactly when the
 * operation targets the acting user's own account (the user whose status changes, or whose consent,
 * terms or preference is written); the restricted-status exceptions apply only then. `undefined`
 * when allowed.
 */
export function accountMayAct(
  status: UserStatus,
  operation: ActorOperation,
  ownAccount: boolean,
): Refused | undefined {
  const current = knownStatus(status);
  const op = assertOperation(ACTOR_OPERATIONS, operation, 'accountMayAct');
  if (typeof ownAccount !== 'boolean') {
    throw new TypeError('accountMayAct: ownAccount must be a boolean');
  }
  if (current === 'ACTIVE') return undefined;
  if (ownAccount && (RESTRICTED_ACCOUNT_ALLOWS[current] as readonly string[]).includes(op)) {
    return undefined;
  }
  return refusal(IDENTITY_ACCOUNT_RESTRICTED, { operation: op, account_status: current });
}

/**
 * Operations that target a user other than through the account machine (D3 1b). A communication
 * preference write is `EnableCommunicationPreference` or `DisableCommunicationPreference` by the
 * value it stores.
 */
export const SUBJECT_OPERATIONS = Object.freeze([
  'AssignRole',
  'RevokeRole',
  'GrantPropertyAccess',
  'RevokePropertyAccess',
  'AddMembership',
  'EndMembership',
  'PromoteMember',
  'GrantConsent',
  'WithdrawConsent',
  'AcceptTerms',
  'EnableCommunicationPreference',
  'DisableCommunicationPreference',
  // FIX-ID-008 (plan D-13): the verifier records a proven address on the subject's behalf
  'VerifyContactAddress',
] as const);

export type SubjectOperation = (typeof SUBJECT_OPERATIONS)[number];

/**
 * The subject operations that give the subject access or data, or record something new on its
 * behalf: refused for a `CLOSED` subject (AC-02). A consent withdrawal and disabling a channel
 * narrow and stay open (FD-14 statement 1).
 */
export const GRANTING_SUBJECT_OPERATIONS: readonly SubjectOperation[] = Object.freeze([
  'AssignRole',
  'GrantPropertyAccess',
  'AddMembership',
  'PromoteMember',
  'GrantConsent',
  'AcceptTerms',
  'EnableCommunicationPreference',
  'VerifyContactAddress',
] as const);

/**
 * The subject rule: may `operation` target a user whose account is in `status`? Only a `CLOSED`
 * subject is restricted, and only for granting operations; revocations, the end of a membership, a
 * consent withdrawal and disabling a channel narrow access and pass against any subject (fail
 * closed). `undefined` when allowed.
 */
export function subjectAccountAllows(
  status: UserStatus,
  operation: SubjectOperation,
): Refused | undefined {
  const current = knownStatus(status);
  const op = assertOperation(SUBJECT_OPERATIONS, operation, 'subjectAccountAllows');
  if (current !== 'CLOSED' || !GRANTING_SUBJECT_OPERATIONS.includes(op)) return undefined;
  return refusal(IDENTITY_ACCOUNT_RESTRICTED, { operation: op, account_status: current });
}

/**
 * Who performs an operation, as the guards see it (ADR-0012 R2): a User, whose account status the
 * actor rule reads, or the `system`, which has none. Authorisation is FIX-ID-005's, not this.
 */
export type IdentityActor =
  { readonly type: 'user'; readonly userId: string } | { readonly type: 'system' };
