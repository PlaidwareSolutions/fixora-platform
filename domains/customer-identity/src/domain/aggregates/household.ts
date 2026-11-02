import type { Transaction } from '@fixora/platform-database';

/**
 * The Household aggregate (FIX-ID-001, decision D5): the household root with its version, its
 * memberships and its invitations, in `identity.households`, `identity.household_members` and
 * `identity.household_invitations`. Household roles are the vocabulary `identity.household_roles`,
 * never Role rows (ADR-0012 R13), and none implies payment authority (R15). Invitations are children
 * of the household; specification section 3 does not list them yet (OD-ID-001-02). Transition rules
 * and invariants are FIX-ID-003's; this aggregate stores the states.
 */

/** ADR-0012 R20 (OD-0012-1, decided by the founder on 2026-11-02): exactly these two, seeded by `0007`. */
export const HOUSEHOLD_ROLES = Object.freeze(['owner', 'member'] as const);

export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number];

export function isHouseholdRole(value: unknown): value is HouseholdRole {
  return typeof value === 'string' && (HOUSEHOLD_ROLES as readonly string[]).includes(value);
}

/** Specification section 5, Household invitation: a closed set, refused by `household_invitations_status_check` too. */
export const INVITATION_STATUSES = Object.freeze([
  'CREATED',
  'SENT',
  'ACCEPTED',
  'EXPIRED',
  'REVOKED',
] as const);

export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export function isInvitationStatus(value: unknown): value is InvitationStatus {
  return typeof value === 'string' && (INVITATION_STATUSES as readonly string[]).includes(value);
}

/** The aggregate root. Saving it increments `version`, which guards every change to its children. */
export interface Household {
  readonly id: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One membership; `endedAt` closes it. At most one active membership per household and user. */
export interface HouseholdMember {
  readonly id: string;
  readonly householdId: string;
  readonly userId: string;
  readonly householdRole: HouseholdRole;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** `expiresAt` has no default: the validity period is OD-ID-002-01. */
export interface HouseholdInvitation {
  readonly id: string;
  readonly householdId: string;
  readonly invitedByUserId: string;
  readonly status: InvitationStatus;
  readonly expiresAt: Date | null;
  readonly sentAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly acceptedByUserId: string | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface HouseholdAggregate {
  readonly household: Household;
  /** Every membership, active and ended, by start time then id (the R20 promotion order). */
  readonly members: readonly HouseholdMember[];
  /** Every invitation, oldest first. */
  readonly invitations: readonly HouseholdInvitation[];
}

export interface NewHouseholdMember {
  readonly householdId: string;
  readonly userId: string;
  readonly householdRole: HouseholdRole;
}

/**
 * `already-active`: an active membership of that user in that household existed, possibly with
 * another household role; `id` is the existing membership's, and the caller compares.
 */
export interface MembershipOutcome {
  readonly outcome: 'added' | 'already-active';
  readonly id: string;
}

export type EndMembershipOutcome = 'ended' | 'already-ended' | 'not-found';

/** An active membership with its start in microseconds since the epoch (FIX-ID-003 D4). */
export interface PromotionCandidate {
  readonly id: string;
  readonly userId: string;
  readonly householdRole: HouseholdRole;
  readonly startedAtMicros: bigint;
}

export interface NewHouseholdInvitation {
  readonly householdId: string;
  readonly invitedByUserId: string;
  readonly expiresAt?: Date;
}

/** The state of an invitation to store; which transitions are allowed is FIX-ID-003's. */
export interface HouseholdInvitationState {
  readonly id: string;
  readonly status: InvitationStatus;
  readonly expiresAt: Date | null;
  readonly sentAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly acceptedByUserId: string | null;
  readonly revokedAt: Date | null;
}

/**
 * The Household repository; the same conventions as the User account repository. Expected
 * duplicates are outcomes, not errors (D11): `addMember` relies on the partial unique index of one
 * active membership per household and user.
 */
export interface HouseholdRepository {
  createHousehold(tx: Transaction, input?: { readonly id?: string }): Promise<Household>;
  /** The whole aggregate, or `undefined` when no household has the id. Takes no lock. */
  loadHousehold(tx: Transaction, householdId: string): Promise<HouseholdAggregate | undefined>;
  /**
   * Increments the household's version from the one the caller read and returns the new version.
   * A stale version is `IDENTITY_HOUSEHOLD_VERSION_CONFLICT`, an absent household
   * `IDENTITY_HOUSEHOLD_NOT_FOUND`.
   */
  saveHousehold(tx: Transaction, household: Household): Promise<number>;
  addMember(tx: Transaction, input: NewHouseholdMember): Promise<MembershipOutcome>;
  endMembership(tx: Transaction, memberId: string): Promise<EndMembershipOutcome>;
  /** A new invitation in `CREATED`. */
  addInvitation(tx: Transaction, input: NewHouseholdInvitation): Promise<HouseholdInvitation>;
  /** Stores the invitation's status and timestamps; `undefined` when no invitation has the id. */
  saveInvitation(
    tx: Transaction,
    state: HouseholdInvitationState,
  ): Promise<HouseholdInvitation | undefined>;
  /**
   * FIX-ID-003 D1 and D8: the R20 promotion, the only household role transition (`member ->
   * owner`); `not-promotable` when the membership is absent, ended or already an owner. There is no
   * demotion, and the `0012` backstop refuses one by any path, as it refuses the promotion of a
   * `CLOSED` account.
   */
  promoteMemberToOwner(tx: Transaction, memberId: string): Promise<'promoted' | 'not-promotable'>;
  /** The ids of the households where the user has an active membership, ascending (uuid order). */
  listActiveHouseholdsOfUser(tx: Transaction, userId: string): Promise<readonly string[]>;
  /**
   * The household's active memberships in R20 promotion order (`started_at`, then id), each with
   * its start as integer microseconds, never a millisecond `Date` (D4).
   */
  listPromotionCandidates(
    tx: Transaction,
    householdId: string,
  ): Promise<readonly PromotionCandidate[]>;
}
