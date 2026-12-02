/**
 * @fixora/domain-customer-identity - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The canonical events Customer & Identity publishes (FIX-ID-004, decisions D1 to D3): their
 * identities, producer and aggregate types, and the TypeScript shapes of their registered payloads,
 * which live in `@fixora/event-types` and are re-exported here so both paths agree. The
 * machine-readable contracts are `contracts/events/customer-identity/*.v1.schema.json`, registered
 * in `contracts/events/registry.json`. A consumer in another domain reads a payload through the
 * registered schema (ADR-0011 E1), never through this entry. Types and constants only: no runtime
 * dependency, no `Transaction`.
 */

export type {
  AccountStatusV1,
  CommunicationPreferenceChangedPayloadV1,
  ConsentGrantedPayloadV1,
  ConsentPayloadV1,
  ConsentTypeV1,
  ConsentWithdrawnPayloadV1,
  HouseholdCreatedPayloadV1,
  HouseholdMemberInvitedPayloadV1,
  HouseholdMemberJoinedPayloadV1,
  HouseholdOwnerPromotedPayloadV1,
  OrganizationInvitationAcceptedPayloadV1,
  OrganizationInvitationCreatedPayloadV1,
  OrganizationMembershipEndedPayloadV1,
  OrganizationMembershipStartedPayloadV1,
  PropertyAccessPayloadV1,
  RoleAssignmentPayloadV1,
  TermsAcceptedPayloadV1,
  UserAccountPayloadV1,
  UserClosedPayloadV1,
  UserDeletionDuePayloadV1,
  AccountDeletionRequestedPayloadV1,
  AccountDeletionCancelledPayloadV1,
  PrivacyExportRequestedPayloadV1,
  PrivacyExportReadyPayloadV1,
} from '@fixora/event-types';

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface CustomerIdentityEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string, version = 1): CustomerIdentityEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.customer_identity.${constant.toLowerCase()}`,
    version,
  });

/**
 * Version 2 (FIX-ENG-008 Part B, plan D-6): version 1 plus the optional opaque referral reference
 * the sign-up carried. Version 1 stays registered and is no longer published.
 */
export const USER_REGISTERED = identity('USER_REGISTERED', 2);
export const USER_VERIFIED = identity('USER_VERIFIED');
export const USER_SUSPENDED = identity('USER_SUSPENDED');
/** `ReinstateUser` (specification amendment of 2026-11-02). */
export const USER_REINSTATED = identity('USER_REINSTATED');
export const USER_CLOSED = identity('USER_CLOSED');
export const HOUSEHOLD_CREATED = identity('HOUSEHOLD_CREATED');
/** Registered; no Wave 1 producer (invitations fail closed: OD-ID-002-01, OD-ID-003-01). */
export const HOUSEHOLD_MEMBER_INVITED = identity('HOUSEHOLD_MEMBER_INVITED');
/** Registered; no Wave 1 producer (invitations fail closed: OD-ID-002-01, OD-ID-003-01). */
export const HOUSEHOLD_MEMBER_JOINED = identity('HOUSEHOLD_MEMBER_JOINED');
/** The ADR-0012 R20 promotion when a last owner closes their account (D2). */
export const HOUSEHOLD_OWNER_PROMOTED = identity('HOUSEHOLD_OWNER_PROMOTED');
export const PROPERTY_ACCESS_GRANTED = identity('PROPERTY_ACCESS_GRANTED');
export const PROPERTY_ACCESS_REVOKED = identity('PROPERTY_ACCESS_REVOKED');
export const CONSENT_GRANTED = identity('CONSENT_GRANTED');
export const CONSENT_WITHDRAWN = identity('CONSENT_WITHDRAWN');
export const TERMS_ACCEPTED = identity('TERMS_ACCEPTED');
export const COMMUNICATION_PREFERENCE_CHANGED = identity('COMMUNICATION_PREFERENCE_CHANGED');
export const ROLE_ASSIGNED = identity('ROLE_ASSIGNED');
export const ROLE_REVOKED = identity('ROLE_REVOKED');
/** `AccountDeletionWorkflow` (ADR-0011 "Account deletion"; D2, D10): nothing publishes it while OD-0011-2 is open. */
export const USER_DELETION_DUE = identity('USER_DELETION_DUE');
/** `RequestAccountDeletion` (FIX-ID-006 Part A, proposed amendment A-5). Identifiers and the instant only. */
export const ACCOUNT_DELETION_REQUESTED = identity('ACCOUNT_DELETION_REQUESTED');
/** ADR-0017 phase 1 (FIX-ID-006 Part B): an erasure intent for a due deletion request; nothing is erased yet. */
export const ACCOUNT_ERASURE_REQUESTED = identity('ACCOUNT_ERASURE_REQUESTED');
/** `RequestDataExport` (FIX-ID-006 Part C): fans out to the contributing domains. Ids and an instant only. */
export const PRIVACY_EXPORT_REQUESTED = identity('PRIVACY_EXPORT_REQUESTED');
/** The bundle is complete (FIX-ID-006 Part C): the hook for the notification of Wave 7. Ids and an instant only. */
export const PRIVACY_EXPORT_READY = identity('PRIVACY_EXPORT_READY');
/** `CancelAccountDeletion` (FIX-ID-006 Part A, proposed amendment A-5). */
export const ACCOUNT_DELETION_CANCELLED = identity('ACCOUNT_DELETION_CANCELLED');

/** `AcceptOrganizationInvitation` (FIX-ID-007; amendment of 2026-11-07). */
export const ORGANIZATION_MEMBERSHIP_STARTED = identity('ORGANIZATION_MEMBERSHIP_STARTED');
/** `RemoveOrganizationMember` and `CloseAccount` (FIX-ID-007; amendment of 2026-11-07). */
export const ORGANIZATION_MEMBERSHIP_ENDED = identity('ORGANIZATION_MEMBERSHIP_ENDED');
/** `InviteToOrganization` (FIX-ID-007; amendment of 2026-11-07). Never carries the link. */
export const ORGANIZATION_INVITATION_CREATED = identity('ORGANIZATION_INVITATION_CREATED');
/** `AcceptOrganizationInvitation` (FIX-ID-007; amendment of 2026-11-07). */
export const ORGANIZATION_INVITATION_ACCEPTED = identity('ORGANIZATION_INVITATION_ACCEPTED');

/** The twenty-seven registered events, in registry order. */
export const CUSTOMER_IDENTITY_EVENTS: readonly CustomerIdentityEventIdentity[] = Object.freeze([
  USER_REGISTERED,
  USER_VERIFIED,
  USER_SUSPENDED,
  USER_REINSTATED,
  USER_CLOSED,
  HOUSEHOLD_CREATED,
  HOUSEHOLD_MEMBER_INVITED,
  HOUSEHOLD_MEMBER_JOINED,
  HOUSEHOLD_OWNER_PROMOTED,
  PROPERTY_ACCESS_GRANTED,
  PROPERTY_ACCESS_REVOKED,
  CONSENT_GRANTED,
  CONSENT_WITHDRAWN,
  TERMS_ACCEPTED,
  COMMUNICATION_PREFERENCE_CHANGED,
  ROLE_ASSIGNED,
  ROLE_REVOKED,
  USER_DELETION_DUE,
  ACCOUNT_DELETION_REQUESTED,
  ACCOUNT_DELETION_CANCELLED,
  ACCOUNT_ERASURE_REQUESTED,
  PRIVACY_EXPORT_REQUESTED,
  PRIVACY_EXPORT_READY,
  ORGANIZATION_MEMBERSHIP_STARTED,
  ORGANIZATION_MEMBERSHIP_ENDED,
  ORGANIZATION_INVITATION_CREATED,
  ORGANIZATION_INVITATION_ACCEPTED,
]);

/** The `producer` and registry owner of every Customer & Identity event. */
export const CUSTOMER_IDENTITY_PRODUCER = 'customer-identity';
