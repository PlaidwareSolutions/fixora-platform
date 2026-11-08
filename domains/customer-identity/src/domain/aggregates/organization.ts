/**
 * Organization membership and invitations (FIX-ID-007; Customer & Identity specification section 3,
 * `OrganizationMembership`; ADR-0012 R8 and the R9 amendment of 2026-11-07). The organization is a
 * contractor company of Marketplace Supply: its id is `supply.contractors.id`, held here as an
 * opaque uuid with no foreign key and no read of the `supply` schema. Role keys cross as opaque
 * strings (R10); the partner roles themselves are catalog data.
 */

/** An organization membership: active while `endedAt` is null. */
export interface OrganizationMembership {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  readonly version: number;
}

export const ORGANIZATION_INVITATION_STATUSES = Object.freeze([
  'CREATED',
  'SENT',
  'ACCEPTED',
  'EXPIRED',
  'REVOKED',
] as const);

export type OrganizationInvitationStatus = (typeof ORGANIZATION_INVITATION_STATUSES)[number];

export function isOrganizationInvitationStatus(
  value: unknown,
): value is OrganizationInvitationStatus {
  return (
    typeof value === 'string' &&
    (ORGANIZATION_INVITATION_STATUSES as readonly string[]).includes(value)
  );
}

/** An organization invitation as the state machine sees it; the secret hash never leaves the repository. */
export interface OrganizationInvitationState {
  readonly id: string;
  readonly organizationId: string;
  readonly roleKeys: readonly string[];
  readonly invitedByUserId: string;
  readonly status: OrganizationInvitationStatus;
  readonly expiresAt: Date;
  readonly sentAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly acceptedByUserId: string | null;
  readonly revokedAt: Date | null;
  readonly version: number;
}
