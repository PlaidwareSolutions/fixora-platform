import type { TransitionResult, TransitionRule } from './transition.js';
import { applyRule, changed, isRefused, refusal, ruleFor, stateInvalid } from './transition.js';
import {
  type OrganizationInvitationState,
  type OrganizationInvitationStatus,
  isOrganizationInvitationStatus,
} from '../aggregates/organization.js';
import {
  IDENTITY_INVITATION_NOT_EXPIRED,
  IDENTITY_INVITATION_NOT_VALID,
} from '../errors/identity-errors.js';

/**
 * The organization invitation state machine (FIX-ID-007; the household machine of FIX-ID-003 D1
 * with organization names). The answer to OD-ID-003-01 for organizations: the link is handed over
 * when the creation response is written, so the creating transaction moves the invitation
 * `CREATED -> SENT` and `sent_at` records that moment (OD-W3-14 option A). Expiry applies to `SENT`
 * only. Acceptance needs `SENT` and a clock before `expires_at`; every other case, an unknown
 * secret included, is the one refusal `IDENTITY_INVITATION_NOT_VALID`, so a caller learns nothing
 * about which case it met.
 */

export const ORGANIZATION_INVITATION_OPERATIONS = Object.freeze([
  'MarkOrganizationInvitationSent',
  'AcceptOrganizationInvitation',
  'ExpireOrganizationInvitation',
  'RevokeOrganizationInvitation',
] as const);

export type OrganizationInvitationOperation = (typeof ORGANIZATION_INVITATION_OPERATIONS)[number];

export const ORGANIZATION_INVITATION_TRANSITIONS: Readonly<
  Record<OrganizationInvitationOperation, TransitionRule<OrganizationInvitationStatus>>
> = Object.freeze({
  MarkOrganizationInvitationSent: Object.freeze({
    from: Object.freeze(['CREATED'] as const),
    to: 'SENT',
  }),
  AcceptOrganizationInvitation: Object.freeze({
    from: Object.freeze(['SENT'] as const),
    to: 'ACCEPTED',
  }),
  ExpireOrganizationInvitation: Object.freeze({
    from: Object.freeze(['SENT'] as const),
    to: 'EXPIRED',
  }),
  RevokeOrganizationInvitation: Object.freeze({
    from: Object.freeze(['CREATED', 'SENT'] as const),
    to: 'REVOKED',
  }),
});

export interface OrganizationInvitationInput {
  readonly now: Date;
  /** `AcceptOrganizationInvitation` only: the authenticated accepting User. */
  readonly acceptedByUserId?: string;
}

/** The refusal an acceptance answers in every case that is not a valid acceptance. */
export const ORGANIZATION_INVITATION_NOT_VALID = () => refusal(IDENTITY_INVITATION_NOT_VALID);

function assertNow(now: unknown, operation: string): Date {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError(`${operation}: now must be a valid Date`);
  }
  return now;
}

export function transitionOrganizationInvitation(
  invitation: OrganizationInvitationState,
  operation: OrganizationInvitationOperation,
  input: OrganizationInvitationInput,
): TransitionResult<OrganizationInvitationState> {
  const current = isOrganizationInvitationStatus(invitation.status)
    ? invitation.status
    : stateInvalid();
  const rule = ruleFor(
    ORGANIZATION_INVITATION_TRANSITIONS,
    operation,
    'transitionOrganizationInvitation',
  );
  const now = assertNow(input.now, operation);
  const outcome = applyRule('organization_invitation', operation, rule, current);
  const accepting = operation === 'AcceptOrganizationInvitation';
  if (isRefused(outcome)) return accepting ? ORGANIZATION_INVITATION_NOT_VALID() : outcome;
  const base = {
    id: invitation.id,
    organizationId: invitation.organizationId,
    roleKeys: invitation.roleKeys,
    invitedByUserId: invitation.invitedByUserId,
    status: outcome.to,
    expiresAt: invitation.expiresAt,
    sentAt: invitation.sentAt,
    acceptedAt: invitation.acceptedAt,
    acceptedByUserId: invitation.acceptedByUserId,
    revokedAt: invitation.revokedAt,
    version: invitation.version,
  };
  let next: OrganizationInvitationState;
  switch (operation) {
    case 'MarkOrganizationInvitationSent':
      next = { ...base, sentAt: now };
      break;
    case 'AcceptOrganizationInvitation': {
      if (typeof input.acceptedByUserId !== 'string') {
        throw new TypeError(`${operation}: acceptedByUserId is required`);
      }
      if (now.getTime() >= invitation.expiresAt.getTime())
        return ORGANIZATION_INVITATION_NOT_VALID();
      next = { ...base, acceptedAt: now, acceptedByUserId: input.acceptedByUserId };
      break;
    }
    case 'ExpireOrganizationInvitation':
      if (now.getTime() < invitation.expiresAt.getTime())
        return refusal(IDENTITY_INVITATION_NOT_EXPIRED);
      next = base;
      break;
    case 'RevokeOrganizationInvitation':
      next = { ...base, revokedAt: now };
      break;
  }
  return changed(
    Object.freeze(next),
    { invitation_id: invitation.id, status: current },
    { invitation_id: invitation.id, status: outcome.to },
  );
}
