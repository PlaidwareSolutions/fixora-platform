/**
 * The registered Customer & Identity payloads, version 1 (FIX-ID-004 decisions D1 to D4). The
 * machine-readable contracts are `contracts/events/customer-identity/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Identifiers, closed values and keys only (Canonical Event Catalog
 * section 12; FD-14 statement 3): never a name, an e-mail address, a phone number, a provider
 * subject or a reason.
 */

/** Customer & Identity specification section 5: the account statuses. */
export type AccountStatusV1 = 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';

/** FD-14 statement 1 as amended: the five consent types of FIX-ID-001, and `voice_input` (FIX-ID-010). */
export type ConsentTypeV1 =
  | 'media_capture'
  | 'audio_narration'
  | 'ai_training_evaluation'
  | 'marketing'
  | 'waitlist'
  | 'voice_input';

/**
 * The account events: `USER_VERIFIED`, `USER_SUSPENDED`, `USER_REINSTATED`, and `USER_REGISTERED`
 * version 1 (superseded by version 2, `UserRegisteredPayloadV2`).
 */
export interface UserAccountPayloadV1 {
  readonly user_id: string;
  readonly account_status: AccountStatusV1;
  readonly user_version: number;
}

/**
 * `USER_REGISTERED` version 2 (FIX-ENG-008 D-6): the account fields and, only when the sign-up
 * carried a well-formed one, the referral reference (`^[A-Za-z0-9_-]{27}$`).
 */
export interface UserRegisteredPayloadV2 extends UserAccountPayloadV1 {
  readonly referral_reference?: string;
}

export interface UserClosedPayloadV1 {
  readonly user_id: string;
  readonly account_status: 'CLOSED';
  readonly user_version: number;
  readonly ended_memberships: readonly {
    readonly household_id: string;
    readonly household_member_id: string;
  }[];
  readonly promotions: readonly {
    readonly household_id: string;
    readonly household_member_id: string;
    readonly user_id: string;
  }[];
}

export interface HouseholdCreatedPayloadV1 {
  readonly household_id: string;
  readonly created_by_user_id: string;
  readonly household_member_id: string;
  readonly household_role: string;
}

export interface HouseholdMemberInvitedPayloadV1 {
  readonly household_id: string;
  readonly invitation_id: string;
  readonly invited_by_user_id: string;
}

export interface HouseholdMemberJoinedPayloadV1 {
  readonly household_id: string;
  readonly invitation_id: string;
  readonly household_member_id: string;
  readonly user_id: string;
  readonly household_role: string;
}

export interface HouseholdOwnerPromotedPayloadV1 {
  readonly household_id: string;
  readonly household_member_id: string;
  readonly user_id: string;
  readonly household_role: string;
  readonly closed_user_id: string;
}

/** `PROPERTY_ACCESS_GRANTED` and `PROPERTY_ACCESS_REVOKED`. */
export interface PropertyAccessPayloadV1 {
  readonly property_access_grant_id: string;
  readonly property_id: string;
  readonly grantee_type: 'household';
  readonly grantee_id: string;
}

/** `CONSENT_GRANTED` and `CONSENT_WITHDRAWN`. */
export interface ConsentPayloadV1<S extends 'granted' | 'withdrawn' = 'granted' | 'withdrawn'> {
  readonly user_id: string;
  readonly household_id: string | null;
  readonly consent_type: ConsentTypeV1;
  readonly scope: string;
  readonly status: S;
  readonly policy_or_terms_version?: string;
  readonly effective_at: string;
}

export type ConsentWithdrawnPayloadV1 = ConsentPayloadV1<'withdrawn'>;

export interface TermsAcceptedPayloadV1 {
  readonly user_id: string;
  readonly terms_acceptance_id: string;
  readonly document_type: string;
  readonly terms_version: string;
  readonly accepted_at: string;
}

export interface CommunicationPreferenceChangedPayloadV1 {
  readonly user_id: string;
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
}

/** `ROLE_ASSIGNED` and `ROLE_REVOKED`. */
export interface RoleAssignmentPayloadV1 {
  readonly role_assignment_id: string;
  readonly user_id: string;
  readonly role_key: string;
  readonly scope_type: 'platform' | 'market' | 'organization';
  readonly scope_id: string | null;
}

/** `ORGANIZATION_MEMBERSHIP_STARTED` (FIX-ID-007). */
export interface OrganizationMembershipStartedPayloadV1 {
  readonly organization_membership_id: string;
  readonly organization_id: string;
  readonly user_id: string;
  readonly invitation_id: string;
}

/** `ORGANIZATION_MEMBERSHIP_ENDED` (FIX-ID-007). */
export interface OrganizationMembershipEndedPayloadV1 {
  readonly organization_membership_id: string;
  readonly organization_id: string;
  readonly user_id: string;
  readonly end_cause: 'removed' | 'account_closed';
}

/** `ORGANIZATION_INVITATION_CREATED` (FIX-ID-007): never the link, the secret or its hash. */
export interface OrganizationInvitationCreatedPayloadV1 {
  readonly invitation_id: string;
  readonly organization_id: string;
  readonly invited_by_user_id: string;
  readonly role_keys: readonly string[];
  readonly expires_at: string;
}

/** `ORGANIZATION_INVITATION_ACCEPTED` (FIX-ID-007). */
export interface OrganizationInvitationAcceptedPayloadV1 {
  readonly invitation_id: string;
  readonly organization_id: string;
  readonly accepted_by_user_id: string;
  readonly organization_membership_id: string;
  readonly role_keys: readonly string[];
}

export interface UserDeletionDuePayloadV1 {
  readonly user_id: string;
  readonly effective_at: string;
}

/** `RequestAccountDeletion` (FIX-ID-006 Part A). Identifiers and the instant only. */
export interface AccountDeletionRequestedPayloadV1 {
  readonly deletion_request_id: string;
  readonly user_id: string;
  /** `REQUEST`: the user asked; `CLOSURE`: closing the account opened it (counsel round 14). */
  readonly origin: 'REQUEST' | 'CLOSURE';
  readonly requested_at: string;
}

/** `CancelAccountDeletion` (FIX-ID-006 Part A). Identifiers and the instant only. */
export interface AccountDeletionCancelledPayloadV1 {
  readonly deletion_request_id: string;
  readonly user_id: string;
  readonly cancelled_at: string;
}

/** `ACCOUNT_ERASURE_REQUESTED` (FIX-ID-006 Part B): ADR-0017 phase 1, nothing erased yet. */
export interface AccountErasureRequestedPayloadV1 {
  readonly intent_id: string;
  readonly generation: number;
  readonly user_id: string;
  readonly trigger: 'ACCOUNT_DELETION';
  readonly requested_at: string;
}

/** `RequestDataExport` (FIX-ID-006 Part C). Identifiers and the instant only. */
export interface PrivacyExportRequestedPayloadV1 {
  readonly export_id: string;
  readonly user_id: string;
  readonly requested_at: string;
}

/** The export bundle is complete (FIX-ID-006 Part C). Identifiers and the instant only. */
export interface PrivacyExportReadyPayloadV1 {
  readonly export_id: string;
  readonly user_id: string;
  readonly ready_at: string;
}
