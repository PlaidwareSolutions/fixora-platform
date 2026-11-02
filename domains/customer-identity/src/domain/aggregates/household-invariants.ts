import { type HouseholdRole, isHouseholdRole } from './household.js';
import {
  IDENTITY_ALREADY_MEMBER,
  IDENTITY_HOUSEHOLD_OWNER_REQUIRED,
} from '../errors/identity-errors.js';
import type { Refused, TransitionResult, TransitionRule } from '../state-machines/transition.js';
import {
  applyRule,
  changed,
  isRefused,
  refusal,
  stateInvalid,
} from '../state-machines/transition.js';

/**
 * The household-role invariants of ADR-0012 R20 (OD-0012-1; FIX-ID-003 D3 and D4): roles are
 * exactly `owner` and `member`, a household may have several owners, a household with members keeps
 * an active owner, the last owner is never removed or demoted, and the last owner's closure promotes
 * the remaining member with the earliest membership start (lowest membership id on a tie). Pure:
 * the members are passed in.
 */

/** An active membership as the guards read it. `startedAtMicros` is the stored microsecond value. */
export interface ActiveMember {
  readonly id: string;
  readonly userId: string;
  readonly householdRole: HouseholdRole;
  /** Microseconds since the epoch, read as text by SQL: a JavaScript Date keeps milliseconds only. */
  readonly startedAtMicros: bigint;
}

function knownRole(role: unknown): HouseholdRole {
  return isHouseholdRole(role) ? role : stateInvalid();
}

/** A change the owner guard checks. A Wave 1 command only accepts; `end` and `demote` are for later waves and `CloseAccount`. */
export type MembershipChange =
  | { readonly kind: 'accept' }
  | { readonly kind: 'end'; readonly memberId: string }
  | { readonly kind: 'demote'; readonly memberId: string };

/**
 * Refuses ending or demoting the last active owner while another active member remains, and an
 * acceptance into a household with no active owner, whether or not it has members (R20: a household
 * left without members gives no access, so an outstanding invitation cannot re-open it).
 */
export function assertOwnerRemains(
  members: readonly ActiveMember[],
  change: MembershipChange,
): Refused | undefined {
  const owners = members.filter((member) => knownRole(member.householdRole) === 'owner');
  if (change.kind === 'accept') {
    return owners.length > 0 ? undefined : refusal(IDENTITY_HOUSEHOLD_OWNER_REQUIRED);
  }
  const target = members.find((member) => member.id === change.memberId);
  if (target?.householdRole !== 'owner') return undefined;
  const othersRemain = members.some((member) => member.id !== target.id);
  const otherOwner = owners.some((owner) => owner.id !== target.id);
  return othersRemain && !otherOwner ? refusal(IDENTITY_HOUSEHOLD_OWNER_REQUIRED) : undefined;
}

/** AC-08: an invitation is accepted only by a User who is not already an active member. */
export function assertNotActiveMember(
  members: readonly ActiveMember[],
  userId: string,
): Refused | undefined {
  return members.some((member) => member.userId === userId)
    ? refusal(IDENTITY_ALREADY_MEMBER)
    : undefined;
}

/** `a` before `b` in the R20 promotion order: earlier start, then lower id (uuid byte order). */
export function promotionOrder(a: ActiveMember, b: ActiveMember): number {
  if (a.startedAtMicros !== b.startedAtMicros)
    return a.startedAtMicros < b.startedAtMicros ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * The member R20 promotes when `closingUserId` leaves: `undefined` unless that user is the last
 * active owner and another active member remains. Literal reading of R20 (D4; OD-ID-003-03 raised):
 * the earliest remaining member whatever their account status. Input order never decides.
 */
export function choosePromotion(
  members: readonly ActiveMember[],
  closingUserId: string,
): ActiveMember | undefined {
  const leaving = members.filter((member) => member.userId === closingUserId);
  const remaining = members.filter((member) => member.userId !== closingUserId);
  for (const member of members) knownRole(member.householdRole);
  const closerOwns = leaving.some((member) => member.householdRole === 'owner');
  const ownerRemains = remaining.some((member) => member.householdRole === 'owner');
  if (!closerOwns || ownerRemains || remaining.length === 0) return undefined;
  let earliest: ActiveMember | undefined;
  for (const member of remaining) {
    if (earliest === undefined || promotionOrder(member, earliest) < 0) earliest = member;
  }
  return earliest;
}

/** The household role machine: `member -> owner` only, as the R20 promotion. No demotion. */
export const HOUSEHOLD_ROLE_TRANSITIONS: Readonly<
  Record<'PromoteMember', TransitionRule<HouseholdRole>>
> = Object.freeze({
  PromoteMember: Object.freeze({ from: Object.freeze(['member'] as const), to: 'owner' }),
});

export function promoteMember(member: ActiveMember): TransitionResult<ActiveMember> {
  const current = knownRole(member.householdRole);
  const outcome = applyRule(
    'household_role',
    'PromoteMember',
    HOUSEHOLD_ROLE_TRANSITIONS.PromoteMember,
    current,
  );
  if (isRefused(outcome)) return outcome;
  return changed(
    Object.freeze({ ...member, householdRole: outcome.to }),
    { member_id: member.id, household_role: current },
    { member_id: member.id, household_role: outcome.to },
  );
}
