import { AppError } from '@fixora/platform-errors';

import { IDENTITY_INVITATIONS_UNAVAILABLE } from '../../domain/errors/identity-errors.js';
import type { HouseholdRole } from '../../domain/aggregates/household.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  observe,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';

/**
 * `InviteHouseholdMember` and `AcceptHouseholdInvitation` (FIX-ID-002 decision D9; AC-13). Both are
 * declared, routed and authorised, and fail closed with `IDENTITY_INVITATIONS_UNAVAILABLE` before
 * any read or write while OD-ID-002-01 (the invitation validity period) and OD-ID-003-01 (what
 * marks an invitation `SENT` without a messaging channel) are open; both are open. No invitation is
 * created, so no acceptance secret exists to hash, and the invitee's identity stays IDN3-F1's. The
 * wave that ships invitations replaces these bodies (follow-ups IDN2-F1, IDN3-F1).
 */

export const HOUSEHOLD_INVITE = declareIdentityPermission({
  key: 'household.invite',
  resourceType: 'household',
  description: 'Invite a person to a household one owns (InviteHouseholdMember).',
});

export const HOUSEHOLD_INVITATION_ACCEPT = declareIdentityPermission({
  key: 'household-invitation.accept',
  description: 'Accept a household invitation addressed to oneself (AcceptHouseholdInvitation).',
});

export interface InviteHouseholdMemberInput {
  readonly actor: UserActor;
  readonly householdId: string;
  /** `{ household_role }`, one of the two ADR-0012 R20 household roles (R10). */
  readonly body: unknown;
}

export interface AcceptHouseholdInvitationInput {
  readonly actor: UserActor;
  readonly invitationId: string;
  readonly body?: unknown;
}

/** The invitation the request would create, as the route's contract describes it. */
export interface HouseholdInvitationDto {
  readonly household_invitation_id: string;
  readonly household_id: string;
  readonly household_role: HouseholdRole;
  readonly status: string;
}

function unavailable(
  runtime: CommandRuntime,
  operation: string,
): Promise<CommandResult<HouseholdInvitationDto>> {
  return observe(runtime, { operation, aggregateType: 'household_invitation' }, () =>
    Promise.reject(new AppError(IDENTITY_INVITATIONS_UNAVAILABLE)),
  );
}

/** Refused with `IDENTITY_INVITATIONS_UNAVAILABLE`; reads and writes nothing. */
export function inviteHouseholdMember(
  runtime: CommandRuntime,
): Promise<CommandResult<HouseholdInvitationDto>> {
  return unavailable(runtime, 'InviteHouseholdMember');
}

/** Refused with `IDENTITY_INVITATIONS_UNAVAILABLE`; reads and writes nothing. */
export function acceptHouseholdInvitation(
  runtime: CommandRuntime,
): Promise<CommandResult<HouseholdInvitationDto>> {
  return unavailable(runtime, 'AcceptHouseholdInvitation');
}
