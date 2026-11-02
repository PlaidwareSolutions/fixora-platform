import type { TransitionResult, TransitionRule } from './transition.js';
import { applyRule, changed, isRefused, ruleFor, refusal, stateInvalid } from './transition.js';
import {
  type HouseholdInvitationState,
  type InvitationStatus,
  isInvitationStatus,
} from '../aggregates/household.js';
import {
  IDENTITY_INVITATION_NOT_EXPIRED,
  IDENTITY_INVITATION_NOT_VALID,
} from '../errors/identity-errors.js';

/**
 * The Household invitation state machine (specification section 5; FIX-ID-003 D1). Revoking a
 * `CREATED` invitation is the reading of the diagram's branches; expiry applies to `SENT` only.
 * `markInvitationSent` exists for the delivery step, which no Wave 1 caller invokes while
 * OD-ID-003-01 is open. With no `expires_at` (OD-ID-002-01 open) an invitation can be neither
 * accepted nor expired: both fail closed.
 */

export const INVITATION_OPERATIONS = Object.freeze([
  'MarkInvitationSent',
  'AcceptHouseholdInvitation',
  'ExpireHouseholdInvitation',
  'RevokeHouseholdInvitation',
] as const);

export type InvitationOperation = (typeof INVITATION_OPERATIONS)[number];

export const INVITATION_TRANSITIONS: Readonly<
  Record<InvitationOperation, TransitionRule<InvitationStatus>>
> = Object.freeze({
  MarkInvitationSent: Object.freeze({ from: Object.freeze(['CREATED'] as const), to: 'SENT' }),
  AcceptHouseholdInvitation: Object.freeze({
    from: Object.freeze(['SENT'] as const),
    to: 'ACCEPTED',
  }),
  ExpireHouseholdInvitation: Object.freeze({
    from: Object.freeze(['SENT'] as const),
    to: 'EXPIRED',
  }),
  RevokeHouseholdInvitation: Object.freeze({
    from: Object.freeze(['CREATED', 'SENT'] as const),
    to: 'REVOKED',
  }),
});

export interface InvitationInput {
  readonly now: Date;
  /** `AcceptHouseholdInvitation` only: the authenticated accepting User. */
  readonly acceptedByUserId?: string;
}

function assertNow(now: unknown, operation: string): Date {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError(`${operation}: now must be a valid Date`);
  }
  return now;
}

/** One invitation transition with the timestamps `household_invitations_timestamps_check` expects. */
export function transitionInvitation(
  invitation: HouseholdInvitationState,
  operation: InvitationOperation,
  input: InvitationInput,
): TransitionResult<HouseholdInvitationState> {
  const current = isInvitationStatus(invitation.status) ? invitation.status : stateInvalid();
  const rule = ruleFor(INVITATION_TRANSITIONS, operation, 'transitionInvitation');
  const now = assertNow(input.now, operation);
  const outcome = applyRule('household_invitation', operation, rule, current);
  if (isRefused(outcome)) return outcome;
  const base = {
    id: invitation.id,
    status: outcome.to,
    expiresAt: invitation.expiresAt,
    sentAt: invitation.sentAt,
    acceptedAt: invitation.acceptedAt,
    acceptedByUserId: invitation.acceptedByUserId,
    revokedAt: invitation.revokedAt,
  };
  let next: HouseholdInvitationState;
  switch (operation) {
    case 'MarkInvitationSent':
      next = { ...base, sentAt: now };
      break;
    case 'AcceptHouseholdInvitation': {
      if (typeof input.acceptedByUserId !== 'string') {
        throw new TypeError(`${operation}: acceptedByUserId is required`);
      }
      if (invitation.expiresAt === null || now.getTime() >= invitation.expiresAt.getTime()) {
        return refusal(IDENTITY_INVITATION_NOT_VALID);
      }
      next = { ...base, acceptedAt: now, acceptedByUserId: input.acceptedByUserId };
      break;
    }
    case 'ExpireHouseholdInvitation':
      if (invitation.expiresAt === null || now.getTime() < invitation.expiresAt.getTime()) {
        return refusal(IDENTITY_INVITATION_NOT_EXPIRED);
      }
      next = base;
      break;
    case 'RevokeHouseholdInvitation':
      next = { ...base, revokedAt: now };
      break;
  }
  return changed(
    Object.freeze(next),
    { invitation_id: invitation.id, status: current },
    { invitation_id: invitation.id, status: outcome.to },
  );
}

export const markInvitationSent = (
  invitation: HouseholdInvitationState,
  input: { readonly now: Date },
): TransitionResult<HouseholdInvitationState> =>
  transitionInvitation(invitation, 'MarkInvitationSent', input);

export const acceptHouseholdInvitation = (
  invitation: HouseholdInvitationState,
  input: { readonly now: Date; readonly acceptedByUserId: string },
): TransitionResult<HouseholdInvitationState> =>
  transitionInvitation(invitation, 'AcceptHouseholdInvitation', input);

export const expireHouseholdInvitation = (
  invitation: HouseholdInvitationState,
  input: { readonly now: Date },
): TransitionResult<HouseholdInvitationState> =>
  transitionInvitation(invitation, 'ExpireHouseholdInvitation', input);

export const revokeHouseholdInvitation = (
  invitation: HouseholdInvitationState,
  input: { readonly now: Date },
): TransitionResult<HouseholdInvitationState> =>
  transitionInvitation(invitation, 'RevokeHouseholdInvitation', input);
