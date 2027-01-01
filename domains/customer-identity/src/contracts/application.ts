/**
 * @fixora/domain-customer-identity/application - the composition-root entry (`./application`).
 *
 * FIX-ID-002 decision D5 (owner-visible as OD-ID-002-04): the commands must run in the caller's
 * request transaction (FIX-API-003 D2), so they cannot sit behind the cross-domain facade of
 * `public.ts`, which never accepts a `Transaction` (ADR-0011 T2). This entry is imported only by the
 * bootstraps and route modules of `apps/*` (`ARCH_DOMAIN_APPLICATION_IMPORT`), and a route module
 * imports one domain's application entry at most (`ARCH_ROUTE_SINGLE_APPLICATION`), so no route
 * can call two domains' commands in one transaction. Commands take `(tx, input)`; queries take
 * their arguments and read on their own transaction. Authorisation happens before, at the route's
 * `access` declaration (ADR-0011 S5); nothing here holds an `Authorizer`.
 */
import type { AuthIdentity, PermissionDefinition } from '@fixora/platform-auth';
import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { EventConsumer } from '@fixora/platform-idempotency';
import type { Outbox } from '@fixora/platform-outbox';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import {
  acceptTerms,
  type AcceptTermsCommandInput,
  TERMS_ACCEPT,
} from '../application/commands/accept-terms.js';
import {
  ACCOUNT_DELETION_CANCEL,
  ACCOUNT_DELETION_REQUEST,
  type AccountDeletionInput,
  cancelAccountDeletion,
  requestAccountDeletion,
} from '../application/commands/account-deletion-request.js';
import {
  ACCOUNT_CLOSE,
  type CloseOwnAccountInput,
  type PrivilegedAccountInput,
  USER_CLOSE,
  USER_REINSTATE,
  USER_SUSPEND,
  VERIFY_USER_SYSTEM_ACTOR_KEYS,
  type VerifyUserInput,
  closeOwnAccount,
  closeUserAccount,
  reinstateUser,
  suspendUser,
  verifyUser,
} from '../application/commands/account-status.js';
import {
  type PrivacyExportRuntime,
  type SystemActorsOverride,
  createCommandRuntime,
} from '../application/commands/command-support.js';
import {
  DATA_EXPORT_DOWNLOAD,
  DATA_EXPORT_REQUEST,
  type DataExportInput,
  issueExportDownloadLink,
  requestDataExport,
} from '../application/commands/privacy-export.js';
import {
  type ExportCleanupSummary,
  type PrivacyExportSettings,
  createPrivacyExportPreparationJob,
  exportSectionState,
  openHomes,
  runExportObjectCleanupPass,
} from '../application/commands/privacy-export-preparation.js';
import {
  COMMUNICATION_PREFERENCE_UPDATE,
  type UpdateCommunicationPreferenceInput,
  updateCommunicationPreference,
} from '../application/commands/communication-preference.js';
import {
  type RecordMarketingOptOutInput,
  recordMarketingOptOut,
} from '../application/commands/marketing-opt-out.js';
import {
  CONTACT_ADDRESS_SET,
  type SetContactAddressInput,
  type VerifyContactAddressInput,
  setContactAddress,
  verifyContactAddress,
} from '../application/commands/contact-addresses.js';
import {
  CONSENT_GRANT,
  CONSENT_WITHDRAW,
  type ConsentCommandInput,
  grantConsent,
  withdrawConsent,
} from '../application/commands/consents.js';
import {
  type CreateHouseholdCommandInput,
  HOUSEHOLD_CREATE,
  createHousehold,
} from '../application/commands/create-household.js';
import {
  type AcceptHouseholdInvitationInput,
  HOUSEHOLD_INVITATION_ACCEPT,
  HOUSEHOLD_INVITE,
  type InviteHouseholdMemberInput,
  acceptHouseholdInvitation,
  inviteHouseholdMember,
} from '../application/commands/invitations.js';
import type { IdentityPermission } from '../application/commands/permission.js';
import {
  GRANT_PROPERTY_ACCESS_SYSTEM_ACTOR_KEYS,
  type GrantPropertyAccessCommandInput,
  PROPERTY_ACCESS_GRANT,
  PROPERTY_ACCESS_REVOKE,
  type RevokePropertyAccessCommandInput,
  type SystemGrantPropertyAccessInput,
  grantPropertyAccess,
  grantPropertyAccessAsSystem,
  revokePropertyAccess,
} from '../application/commands/property-access.js';
import {
  ACCOUNT_REGISTER,
  type RegisterUserInput,
  registerUser,
} from '../application/commands/register-user.js';
import {
  type AssignRoleCommandInput,
  ROLE_ASSIGN,
  ROLE_REVOKE,
  type RevokeRoleCommandInput,
  assignRole,
  revokeRole,
} from '../application/commands/roles.js';
import {
  type DecideRoleChangeInput,
  type ProposeRoleChangeInput,
  ROLE_CHANGE_DECIDE,
  ROLE_CHANGE_PROPOSE,
  approveRoleChange,
  declineRoleChange,
  proposeRoleChange,
} from '../application/commands/role-change.js';
import {
  type ListRoleAssignmentsInput,
  type ListRoleChangeRequestsInput,
  type ListRolesInput,
  type ListUsersInput,
  ROLE_ASSIGNMENT_READ,
  USER_CONTACT_REVEAL,
  USER_FIND_BY_EMAIL,
  USER_READ,
  findUsersByEmail,
  getUser,
  listRoleAssignments,
  listRoleChangeRequests,
  listRoles,
  listUsers,
  revealUserContactDetails,
} from '../application/queries/staff-reads.js';
import { IDENTITY_STORE } from '../application/commands/store.js';
import { createErasureConsumers } from '../application/commands/erasure-consumers.js';
import {
  type ErasureHardDeleteOptions,
  type ErasureHardDeleteSummary,
  runErasureHardDeletePass,
} from '../application/commands/erasure-operations.js';
import {
  type AccountDeletionSettings,
  type FixtureDeletionRule,
  createAccountDeletionWorkflowJob,
} from '../application/commands/account-deletion-workflow.js';
import {
  type AcceptOrganizationInvitationInput,
  type ChangeOrganizationMemberRolesInput,
  type InviteToOrganizationInput,
  ORGANIZATION_INVITATION_ACCEPT,
  ORGANIZATION_INVITATION_CREATE,
  ORGANIZATION_INVITATION_REVOKE,
  ORGANIZATION_MEMBER_REMOVE,
  ORGANIZATION_MEMBER_ROLES_CHANGE,
  type RemoveOrganizationMemberInput,
  type RevokeOrganizationInvitationInput,
  acceptOrganizationInvitation,
  changeOrganizationMemberRoles,
  inviteToOrganization,
  removeOrganizationMember,
  revokeOrganizationInvitation,
} from '../application/commands/organization.js';
import {
  type OrganizationInvitationExpirySettings,
  createOrganizationInvitationExpiryJob,
} from '../application/commands/organization-invitation-expiry.js';
import { createPropertyCreatedConsumer } from '../application/commands/property-created-consumer.js';
import {
  type RetentionHoldPort,
  isRetentionHoldPort,
} from '../application/ports/retention-holds.js';
import {
  COMMUNICATION_PREFERENCE_READ,
  getCommunicationPreferences,
} from '../application/queries/communication-preferences.js';
import {
  CONTACT_ADDRESS_READ,
  getContactAddresses,
} from '../application/queries/contact-addresses.js';
import {
  ACCOUNT_DELETION_READ,
  getAccountDeletionStatus,
} from '../application/queries/account-deletion.js';
import { DATA_EXPORT_READ, getPrivacyExportStatus } from '../application/queries/privacy-export.js';
import {
  CONSENT_READ,
  getConsentHistory,
  getEffectiveConsent,
  getVoiceInputConsent,
} from '../application/queries/consents.js';
import { ACCOUNT_READ, getCurrentUserContext } from '../application/queries/current-user.js';
import {
  HOUSEHOLD_MEMBER_LIST,
  HOUSEHOLD_READ,
  getHousehold,
  listHouseholdMembers,
} from '../application/queries/households.js';
import { PERMISSION_LIST, getPermissions } from '../application/queries/permissions.js';
import {
  ORGANIZATION_MEMBERSHIP_LIST,
  ORGANIZATION_MEMBER_LIST,
  findOrganizationOfInvitationSecret,
  getOrganizationMemberships,
  listOrganizationMembers,
} from '../application/queries/organization.js';
import {
  PROPERTY_ACCESS_LIST,
  findPropertyAccessGrantHolder,
  getPropertyAccess,
} from '../application/queries/property-access.js';

export { IDENTITY_ERRORS } from '../domain/errors/identity-errors.js';
export { IDENTITY_COMMANDS_COUNTER } from '../application/commands/command-support.js';
export type {
  CommandOutcome,
  CommandResult,
  IdentityEventFacts,
  SystemActor,
  SystemActorsOverride,
  SystemOperation,
  UserActor,
} from '../application/commands/command-support.js';
export type {
  IdentityPermission,
  IdentityResourceType,
} from '../application/commands/permission.js';
export type { UserAccountDto, RegisterUserInput } from '../application/commands/register-user.js';
export type {
  ClosedAccountDto,
  CloseOwnAccountInput,
  PrivilegedAccountInput,
  VerifyUserInput,
} from '../application/commands/account-status.js';
export type {
  CreateHouseholdCommandInput,
  CreatedHouseholdDto,
} from '../application/commands/create-household.js';
export type {
  AcceptHouseholdInvitationInput,
  HouseholdInvitationDto,
  InviteHouseholdMemberInput,
} from '../application/commands/invitations.js';
export type { ConsentCommandInput, ConsentStateDto } from '../application/commands/consents.js';
export type {
  AcceptTermsCommandInput,
  TermsAcceptanceDto,
} from '../application/commands/accept-terms.js';
export type {
  CommunicationPreferenceDto,
  UpdateCommunicationPreferenceInput,
} from '../application/commands/communication-preference.js';
export type {
  DecideRoleChangeInput,
  ProposeRoleChangeInput,
} from '../application/commands/role-change.js';
export type {
  ListRoleAssignmentsInput,
  ListRoleChangeRequestsInput,
  ListRolesInput,
  ListUsersInput,
  RevealedContactDetailsDto,
  RoleChangeRequestDto,
  RoleChangeRequestPageDto,
  StaffRoleAssignmentDto,
  StaffRoleAssignmentPageDto,
  StaffRoleDto,
  StaffRoleListDto,
  StaffUserDto,
  StaffUserLookupDto,
  StaffUserPageDto,
} from '../application/queries/staff-reads.js';
import { lockActiveStaffGrant } from '../application/queries/staff-grants.js';
export { STAFF_PAGE_LIMIT } from '../application/queries/staff-reads.js';
export type {
  AssignRoleCommandInput,
  RevokeRoleCommandInput,
  RevokedRoleAssignmentDto,
  RoleAssignmentDto,
} from '../application/commands/roles.js';
export type {
  GrantPropertyAccessCommandInput,
  PropertyAccessGrantDto,
  RevokePropertyAccessCommandInput,
  RevokedPropertyAccessGrantDto,
  SystemGrantPropertyAccessInput,
} from '../application/commands/property-access.js';
export type {
  AcceptOrganizationInvitationInput,
  AcceptedOrganizationInvitationDto,
  ChangeOrganizationMemberRolesInput,
  ChangedOrganizationMemberRolesDto,
  CreatedOrganizationInvitation,
  InviteToOrganizationInput,
  OrganizationInvitationDto,
  RemoveOrganizationMemberInput,
  RemovedOrganizationMemberDto,
  RevokeOrganizationInvitationInput,
} from '../application/commands/organization.js';
export type {
  OrganizationMemberDto,
  OrganizationMembersDto,
  OrganizationMembershipDto,
  OrganizationMembershipsDto,
} from '../application/queries/organization.js';
export type { CurrentUserContextDto } from '../application/queries/current-user.js';
export type { PermissionsDto } from '../application/queries/permissions.js';
export type {
  HouseholdDto,
  HouseholdMemberDto,
  HouseholdMembersDto,
} from '../application/queries/households.js';
export type {
  PropertyAccessDto,
  PropertyAccessGrantHolder,
} from '../application/queries/property-access.js';
export type {
  ConsentHistoryDto,
  EffectiveConsentDto,
  VoiceInputConsentDto,
} from '../application/queries/consents.js';
export type { AccountDeletionStatusDto } from '../application/queries/account-deletion.js';
export type { PrivacyExportStatusDto } from '../application/queries/privacy-export.js';
export type {
  DataExportInput,
  ExportDownloadDto,
  ExportRequestDto,
} from '../application/commands/privacy-export.js';
export type { PrivacyExportRuntime } from '../application/commands/command-support.js';
export type {
  ExportCleanupSummary,
  PrivacyExportSettings,
} from '../application/commands/privacy-export-preparation.js';
export {
  EXPORT_SECTION_DOMAINS,
  PRIVACY_EXPORT_ASSEMBLY_ACTOR_KEY,
  PRIVACY_EXPORT_CLASS_ID,
  PRIVACY_EXPORT_CLEANUP_ACTOR_KEY,
  PRIVACY_EXPORT_JOB_NAME,
  PRIVACY_EXPORT_RETENTION,
  createPrivacyExportRetention,
} from '../application/commands/privacy-export-preparation.js';
export type {
  AccountDeletionInput,
  DeletionRequestDto,
} from '../application/commands/account-deletion-request.js';
export type { CommunicationPreferencesDto } from '../application/queries/communication-preferences.js';
export type {
  ContactAddressStateDto,
  SetContactAddressInput,
  VerifiedContactAddressDto,
  VerifyContactAddressInput,
} from '../application/commands/contact-addresses.js';
export { VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS } from '../application/commands/contact-addresses.js';
export {
  RECORD_MARKETING_OPT_OUT_SYSTEM_ACTOR_KEYS,
  type MarketingOptOutDto,
  type RecordMarketingOptOutInput,
} from '../application/commands/marketing-opt-out.js';
export type { ContactAddressesDto } from '../application/queries/contact-addresses.js';
export {
  ACCOUNT_CLOSE,
  ACCOUNT_DELETION_CANCEL,
  ACCOUNT_DELETION_READ,
  ACCOUNT_DELETION_REQUEST,
  ACCOUNT_READ,
  ACCOUNT_REGISTER,
  DATA_EXPORT_DOWNLOAD,
  DATA_EXPORT_READ,
  DATA_EXPORT_REQUEST,
  COMMUNICATION_PREFERENCE_READ,
  COMMUNICATION_PREFERENCE_UPDATE,
  CONSENT_GRANT,
  CONSENT_READ,
  CONSENT_WITHDRAW,
  CONTACT_ADDRESS_READ,
  CONTACT_ADDRESS_SET,
  GRANT_PROPERTY_ACCESS_SYSTEM_ACTOR_KEYS,
  HOUSEHOLD_CREATE,
  HOUSEHOLD_INVITATION_ACCEPT,
  HOUSEHOLD_INVITE,
  HOUSEHOLD_MEMBER_LIST,
  HOUSEHOLD_READ,
  ORGANIZATION_INVITATION_ACCEPT,
  ORGANIZATION_INVITATION_CREATE,
  ORGANIZATION_INVITATION_REVOKE,
  ORGANIZATION_MEMBERSHIP_LIST,
  ORGANIZATION_MEMBER_LIST,
  ORGANIZATION_MEMBER_REMOVE,
  ORGANIZATION_MEMBER_ROLES_CHANGE,
  PERMISSION_LIST,
  PROPERTY_ACCESS_GRANT,
  PROPERTY_ACCESS_LIST,
  PROPERTY_ACCESS_REVOKE,
  ROLE_ASSIGN,
  ROLE_ASSIGNMENT_READ,
  ROLE_CHANGE_DECIDE,
  ROLE_CHANGE_PROPOSE,
  ROLE_REVOKE,
  TERMS_ACCEPT,
  USER_CLOSE,
  USER_CONTACT_REVEAL,
  USER_FIND_BY_EMAIL,
  USER_READ,
  USER_REINSTATE,
  USER_SUSPEND,
  VERIFY_USER_SYSTEM_ACTOR_KEYS,
};

/**
 * Every permission FIX-ID-002 declares (decision D2; the plan's section 1.2.2 table), one per
 * operation and surface, each held equal to its `identity.permissions` row (migration
 * `identity-application`)
 * (AC-16). FIX-ID-005 links them to roles; no `RolePermission` row is written here.
 */
export const IDENTITY_PERMISSIONS: readonly IdentityPermission[] = Object.freeze([
  ACCOUNT_REGISTER,
  ACCOUNT_READ,
  ACCOUNT_CLOSE,
  ACCOUNT_DELETION_REQUEST,
  ACCOUNT_DELETION_CANCEL,
  ACCOUNT_DELETION_READ,
  DATA_EXPORT_REQUEST,
  DATA_EXPORT_READ,
  DATA_EXPORT_DOWNLOAD,
  PERMISSION_LIST,
  PROPERTY_ACCESS_LIST,
  CONSENT_READ,
  CONSENT_GRANT,
  CONSENT_WITHDRAW,
  TERMS_ACCEPT,
  COMMUNICATION_PREFERENCE_READ,
  COMMUNICATION_PREFERENCE_UPDATE,
  CONTACT_ADDRESS_READ,
  CONTACT_ADDRESS_SET,
  HOUSEHOLD_CREATE,
  HOUSEHOLD_READ,
  HOUSEHOLD_MEMBER_LIST,
  HOUSEHOLD_INVITE,
  HOUSEHOLD_INVITATION_ACCEPT,
  PROPERTY_ACCESS_GRANT,
  PROPERTY_ACCESS_REVOKE,
  USER_SUSPEND,
  USER_REINSTATE,
  USER_CLOSE,
  ROLE_ASSIGN,
  ROLE_REVOKE,
  // FIX-ID-009 (identity-ops-agent-and-staff-reads, identity-role-change-requests)
  USER_READ,
  USER_FIND_BY_EMAIL,
  USER_CONTACT_REVEAL,
  ROLE_ASSIGNMENT_READ,
  ROLE_CHANGE_PROPOSE,
  ROLE_CHANGE_DECIDE,
  ORGANIZATION_INVITATION_CREATE,
  ORGANIZATION_INVITATION_REVOKE,
  ORGANIZATION_MEMBER_LIST,
  ORGANIZATION_MEMBER_REMOVE,
  ORGANIZATION_MEMBER_ROLES_CHANGE,
  ORGANIZATION_INVITATION_ACCEPT,
  ORGANIZATION_MEMBERSHIP_LIST,
]);

export interface CustomerIdentityApplicationOptions {
  /** The handle the queries read on, each in its own transaction. */
  readonly database: Database;
  /** The domain log line of every command (D14), through the FIX-PLAT-002 logger port. */
  readonly logger: Logger;
  /** The `identity.commands` counter (D14), through the FIX-OBS-002 telemetry port. */
  readonly telemetry: Telemetry;
  /**
   * FIX-ID-004 D6, D7: the process's one outbox (FIX-HOME-004 H-2), through which every command
   * appends its events in the caller's transaction. Required: no composition can drop events.
   */
  readonly outbox: Outbox;
  /** The events' `occurred_at` clock; the system clock by default. */
  readonly clock?: () => Date;
  /**
   * FIX-ID-007 AC-06: the organization invitation lifetime in milliseconds (OD-W3-08), a governed
   * setting with no default in code. Production passes the configured value or nothing; with
   * nothing, `inviteToOrganization` fails closed with a stable code and writes nothing. Suites pass
   * a test-only value.
   */
  readonly organizationInvitationLifetimeMs?: number;
  /**
   * Test-only (D10): a registry and per-operation key lists that replace the production ones for
   * `VerifyUser` and the system `GrantPropertyAccess`. Production compositions never pass it.
   */
  readonly systemActors?: SystemActorsOverride;
  /**
   * FIX-ID-006 Part C (plan C9): the private export-object storage. Absent, `RequestDataExport` and
   * `IssueExportDownloadLink` fail closed with `IDENTITY_EXPORT_UNAVAILABLE`.
   */
  readonly privacyExport?: PrivacyExportRuntime;
  /**
   * FIX-ID-010 D-4: the version of the current wording of the `voice_input` consent. Absent, which is
   * every composition that ships, the consent cannot be granted and voice input is not offered. No
   * environment variable supplies it: opening it is a reviewed change with counsel's wording.
   */
  readonly voiceInputWordingVersion?: string;
}

type Command<I, R> = (tx: Transaction, input: I) => Promise<R>;

/** The commands, each in the caller's transaction. */
export interface CustomerIdentityCommands {
  readonly registerUser: Command<RegisterUserInput, Awaited<ReturnType<typeof registerUser>>>;
  readonly verifyUser: Command<VerifyUserInput, Awaited<ReturnType<typeof verifyUser>>>;
  readonly suspendUser: Command<PrivilegedAccountInput, Awaited<ReturnType<typeof suspendUser>>>;
  readonly reinstateUser: Command<
    PrivilegedAccountInput,
    Awaited<ReturnType<typeof reinstateUser>>
  >;
  readonly closeOwnAccount: Command<
    CloseOwnAccountInput,
    Awaited<ReturnType<typeof closeOwnAccount>>
  >;
  readonly closeUserAccount: Command<
    PrivilegedAccountInput,
    Awaited<ReturnType<typeof closeUserAccount>>
  >;
  readonly requestAccountDeletion: Command<
    AccountDeletionInput,
    Awaited<ReturnType<typeof requestAccountDeletion>>
  >;
  readonly cancelAccountDeletion: Command<
    AccountDeletionInput,
    Awaited<ReturnType<typeof cancelAccountDeletion>>
  >;
  readonly requestDataExport: Command<
    DataExportInput,
    Awaited<ReturnType<typeof requestDataExport>>
  >;
  readonly createHousehold: Command<
    CreateHouseholdCommandInput,
    Awaited<ReturnType<typeof createHousehold>>
  >;
  readonly inviteHouseholdMember: Command<
    InviteHouseholdMemberInput,
    Awaited<ReturnType<typeof inviteHouseholdMember>>
  >;
  readonly acceptHouseholdInvitation: Command<
    AcceptHouseholdInvitationInput,
    Awaited<ReturnType<typeof acceptHouseholdInvitation>>
  >;
  readonly grantConsent: Command<ConsentCommandInput, Awaited<ReturnType<typeof grantConsent>>>;
  readonly withdrawConsent: Command<
    ConsentCommandInput,
    Awaited<ReturnType<typeof withdrawConsent>>
  >;
  readonly acceptTerms: Command<AcceptTermsCommandInput, Awaited<ReturnType<typeof acceptTerms>>>;
  readonly updateCommunicationPreference: Command<
    UpdateCommunicationPreferenceInput,
    Awaited<ReturnType<typeof updateCommunicationPreference>>
  >;
  /** `SetContactAddress` (FIX-ID-008): the acting user's own address; the DTO carries none. */
  readonly setContactAddress: Command<
    SetContactAddressInput,
    Awaited<ReturnType<typeof setContactAddress>>
  >;
  /** `VerifyContactAddress` (FIX-ID-008): system actor only, no route, no production key yet. */
  readonly verifyContactAddress: Command<
    VerifyContactAddressInput,
    Awaited<ReturnType<typeof verifyContactAddress>>
  >;
  /** `RecordMarketingOptOut` (FIX-ENG-007 H-4): Engagement's opt-out forward job only, no route. */
  readonly recordMarketingOptOut: Command<
    RecordMarketingOptOutInput,
    Awaited<ReturnType<typeof recordMarketingOptOut>>
  >;
  readonly assignRole: Command<AssignRoleCommandInput, Awaited<ReturnType<typeof assignRole>>>;
  readonly revokeRole: Command<RevokeRoleCommandInput, Awaited<ReturnType<typeof revokeRole>>>;
  /** `ProposeRoleChange` (FIX-ID-009 D-12): a staff role change, waiting for a second person. */
  readonly proposeRoleChange: Command<
    ProposeRoleChangeInput,
    Awaited<ReturnType<typeof proposeRoleChange>>
  >;
  /** `ApproveRoleChange` (FIX-ID-009 D-12): applies a proposal; never by its proposer or subject. */
  readonly approveRoleChange: Command<
    DecideRoleChangeInput,
    Awaited<ReturnType<typeof approveRoleChange>>
  >;
  /** `DeclineRoleChange` (FIX-ID-009 D-12): closes a proposal without applying it. */
  readonly declineRoleChange: Command<
    DecideRoleChangeInput,
    Awaited<ReturnType<typeof declineRoleChange>>
  >;
  readonly grantPropertyAccess: Command<
    GrantPropertyAccessCommandInput,
    Awaited<ReturnType<typeof grantPropertyAccess>>
  >;
  readonly grantPropertyAccessAsSystem: Command<
    SystemGrantPropertyAccessInput,
    Awaited<ReturnType<typeof grantPropertyAccessAsSystem>>
  >;
  readonly revokePropertyAccess: Command<
    RevokePropertyAccessCommandInput,
    Awaited<ReturnType<typeof revokePropertyAccess>>
  >;
  readonly inviteToOrganization: Command<
    InviteToOrganizationInput,
    Awaited<ReturnType<typeof inviteToOrganization>>
  >;
  readonly acceptOrganizationInvitation: Command<
    AcceptOrganizationInvitationInput,
    Awaited<ReturnType<typeof acceptOrganizationInvitation>>
  >;
  readonly revokeOrganizationInvitation: Command<
    RevokeOrganizationInvitationInput,
    Awaited<ReturnType<typeof revokeOrganizationInvitation>>
  >;
  readonly removeOrganizationMember: Command<
    RemoveOrganizationMemberInput,
    Awaited<ReturnType<typeof removeOrganizationMember>>
  >;
  readonly changeOrganizationMemberRoles: Command<
    ChangeOrganizationMemberRolesInput,
    Awaited<ReturnType<typeof changeOrganizationMemberRoles>>
  >;
}

/** The queries, each on its own read transaction. */
export interface CustomerIdentityQueries {
  readonly getCurrentUserContext: (
    identity: AuthIdentity,
  ) => ReturnType<typeof getCurrentUserContext>;
  readonly getPermissions: (userId: string) => ReturnType<typeof getPermissions>;
  readonly getHousehold: (householdId: string) => ReturnType<typeof getHousehold>;
  readonly listHouseholdMembers: (householdId: string) => ReturnType<typeof listHouseholdMembers>;
  readonly getPropertyAccess: (userId: string) => ReturnType<typeof getPropertyAccess>;
  readonly getEffectiveConsent: (userId: string) => ReturnType<typeof getEffectiveConsent>;
  /**
   * `IssueExportDownloadLink` (FIX-ID-006 Part C): audited, in a transaction of its own. A query-shaped
   * operation on purpose: the route is not idempotent (a stored response would keep the bearer link for
   * 30 days), so it has no request transaction.
   */
  readonly issueExportDownloadLink: (
    userId: string,
  ) => Promise<Awaited<ReturnType<typeof issueExportDownloadLink>>['data']>;
  /** `GetPrivacyExportStatus` (FIX-ID-006 Part C): the acting user's latest export request, if any. */
  readonly getPrivacyExportStatus: (userId: string) => ReturnType<typeof getPrivacyExportStatus>;
  /** `GetConsentHistory` (FIX-ID-006): the append-only ledger of the acting user's consents. */
  readonly getConsentHistory: (userId: string) => ReturnType<typeof getConsentHistory>;
  /** `GetVoiceInputConsent` (FIX-ID-010 D-8): whether voice input is offered, and the own consent. */
  readonly getVoiceInputConsent: (userId: string) => ReturnType<typeof getVoiceInputConsent>;
  /** `GetAccountDeletionStatus` (FIX-ID-006): the acting user's own deletion request, if any. */
  readonly getAccountDeletionStatus: (
    userId: string,
  ) => ReturnType<typeof getAccountDeletionStatus>;
  readonly getCommunicationPreferences: (
    userId: string,
  ) => ReturnType<typeof getCommunicationPreferences>;
  /** `GetContactAddresses` (FIX-ID-008): the acting user's own addresses and their state. */
  readonly getContactAddresses: (userId: string) => ReturnType<typeof getContactAddresses>;
  /**
   * The staff administration reads (FIX-ID-009 D-6 to D-9): each audited in a transaction of its
   * own; identifiers, status and assignments only, an address only through the reveal.
   */
  readonly listUsers: (input: ListUsersInput) => ReturnType<typeof listUsers>;
  readonly getUser: (input: Parameters<typeof getUser>[2]) => ReturnType<typeof getUser>;
  readonly findUsersByEmail: (
    input: Parameters<typeof findUsersByEmail>[2],
  ) => ReturnType<typeof findUsersByEmail>;
  readonly revealUserContactDetails: (
    input: Parameters<typeof revealUserContactDetails>[2],
  ) => ReturnType<typeof revealUserContactDetails>;
  readonly listRoleAssignments: (
    input: ListRoleAssignmentsInput,
  ) => ReturnType<typeof listRoleAssignments>;
  readonly listRoleChangeRequests: (
    input: ListRoleChangeRequestsInput,
  ) => ReturnType<typeof listRoleChangeRequests>;
  /** `ListRoles` (FIX-MGMT-012 D-2): the role catalog, audited. */
  readonly listRoles: (input: ListRolesInput) => ReturnType<typeof listRoles>;
  /** `GetOrganizationMemberships` (specification section 8): the user's own active memberships. */
  readonly getOrganizationMemberships: (
    userId: string,
  ) => ReturnType<typeof getOrganizationMemberships>;
  readonly listOrganizationMembers: (
    organizationId: string,
  ) => ReturnType<typeof listOrganizationMembers>;
}

/** The resource lookups a route's `access` declaration resolves before authorising (D3). */
export interface CustomerIdentityResources {
  /** The household holding a property access grant, `undefined` for an unknown grant (reading R-2). */
  readonly propertyAccessGrantHolder: (
    grantId: string,
  ) => ReturnType<typeof findPropertyAccessGrantHolder>;
  /**
   * The organization an invitation secret names (any status), for the acceptance route to confirm
   * through the Supply facade before its transaction opens; `undefined` for a malformed or unknown
   * secret. Takes the secret only to hash it: nothing returned or logged contains it.
   */
  readonly organizationOfInvitation: (
    secret: unknown,
  ) => ReturnType<typeof findOrganizationOfInvitationSecret>;
}

/**
 * Staff-grant checks other modules' governed commands run in their own transaction (FIX-PLAT-010
 * D-16): the composition root binds them to a port such as the flag store's `FlagStaffGrants`.
 */
export interface CustomerIdentityStaffGrants {
  /**
   * Whether the user holds the declared permission through an active platform staff role now (an
   * `ACTIVE`, not erased account), share-locking those grants in `tx`; names no role.
   */
  readonly lockActiveStaffGrant: (
    tx: Transaction,
    userId: string,
    permission: PermissionDefinition,
  ) => Promise<boolean>;
}

export interface CustomerIdentityApplication {
  readonly commands: CustomerIdentityCommands;
  readonly queries: CustomerIdentityQueries;
  readonly resources: CustomerIdentityResources;
  readonly staffGrants: CustomerIdentityStaffGrants;
}

export function createCustomerIdentityApplication(
  options: CustomerIdentityApplicationOptions,
): CustomerIdentityApplication {
  if (!isRecord(options)) {
    throw new TypeError('createCustomerIdentityApplication: options must be an object');
  }
  const { database } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createCustomerIdentityApplication: database must be a Database');
  }
  const runtime = createCommandRuntime({
    store: IDENTITY_STORE,
    logger: options.logger,
    telemetry: options.telemetry,
    outbox: options.outbox,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.organizationInvitationLifetimeMs === undefined
      ? {}
      : { organizationInvitationLifetimeMs: options.organizationInvitationLifetimeMs }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
    ...(options.privacyExport === undefined ? {} : { privacyExport: options.privacyExport }),
    ...(options.voiceInputWordingVersion === undefined
      ? {}
      : { voiceInputWordingVersion: options.voiceInputWordingVersion }),
  });
  const commands: CustomerIdentityCommands = {
    registerUser: (tx, input) => registerUser(runtime, tx, input),
    verifyUser: (tx, input) => verifyUser(runtime, tx, input),
    suspendUser: (tx, input) => suspendUser(runtime, tx, input),
    reinstateUser: (tx, input) => reinstateUser(runtime, tx, input),
    closeOwnAccount: (tx, input) => closeOwnAccount(runtime, tx, input),
    closeUserAccount: (tx, input) => closeUserAccount(runtime, tx, input),
    requestAccountDeletion: (tx, input) => requestAccountDeletion(runtime, tx, input),
    cancelAccountDeletion: (tx, input) => cancelAccountDeletion(runtime, tx, input),
    requestDataExport: (tx, input) => requestDataExport(runtime, tx, input),
    createHousehold: (tx, input) => createHousehold(runtime, tx, input),
    inviteHouseholdMember: () => inviteHouseholdMember(runtime),
    acceptHouseholdInvitation: () => acceptHouseholdInvitation(runtime),
    grantConsent: (tx, input) => grantConsent(runtime, tx, input),
    withdrawConsent: (tx, input) => withdrawConsent(runtime, tx, input),
    acceptTerms: (tx, input) => acceptTerms(runtime, tx, input),
    updateCommunicationPreference: (tx, input) => updateCommunicationPreference(runtime, tx, input),
    setContactAddress: (tx, input) => setContactAddress(runtime, tx, input),
    verifyContactAddress: (tx, input) => verifyContactAddress(runtime, tx, input),
    recordMarketingOptOut: (tx, input) => recordMarketingOptOut(runtime, tx, input),
    assignRole: (tx, input) => assignRole(runtime, tx, input),
    revokeRole: (tx, input) => revokeRole(runtime, tx, input),
    proposeRoleChange: (tx, input) => proposeRoleChange(runtime, tx, input),
    approveRoleChange: (tx, input) => approveRoleChange(runtime, tx, input),
    declineRoleChange: (tx, input) => declineRoleChange(runtime, tx, input),
    grantPropertyAccess: (tx, input) => grantPropertyAccess(runtime, tx, input),
    grantPropertyAccessAsSystem: (tx, input) => grantPropertyAccessAsSystem(runtime, tx, input),
    revokePropertyAccess: (tx, input) => revokePropertyAccess(runtime, tx, input),
    inviteToOrganization: (tx, input) => inviteToOrganization(runtime, tx, input),
    acceptOrganizationInvitation: (tx, input) => acceptOrganizationInvitation(runtime, tx, input),
    revokeOrganizationInvitation: (tx, input) => revokeOrganizationInvitation(runtime, tx, input),
    removeOrganizationMember: (tx, input) => removeOrganizationMember(runtime, tx, input),
    changeOrganizationMemberRoles: (tx, input) => changeOrganizationMemberRoles(runtime, tx, input),
  };
  const queries: CustomerIdentityQueries = {
    getCurrentUserContext: (identity) => getCurrentUserContext(database, identity),
    getPermissions: (userId) => getPermissions(database, userId),
    getHousehold: (householdId) => getHousehold(database, householdId),
    listHouseholdMembers: (householdId) => listHouseholdMembers(database, householdId),
    getPropertyAccess: (userId) => getPropertyAccess(database, userId),
    getEffectiveConsent: (userId) => getEffectiveConsent(database, userId),
    getPrivacyExportStatus: (userId) => getPrivacyExportStatus(database, userId),
    issueExportDownloadLink: async (userId) =>
      (
        await database.transaction((tx) =>
          issueExportDownloadLink(runtime, tx, { actor: { type: 'user', userId } }),
        )
      ).data,
    getConsentHistory: (userId) => getConsentHistory(database, userId),
    getVoiceInputConsent: (userId) =>
      getVoiceInputConsent(database, userId, runtime.voiceInputWordingVersion),
    getAccountDeletionStatus: (userId) => getAccountDeletionStatus(database, userId),
    getCommunicationPreferences: (userId) => getCommunicationPreferences(database, userId),
    getContactAddresses: (userId) => getContactAddresses(database, userId),
    listUsers: (input) => listUsers(runtime, database, input),
    getUser: (input) => getUser(runtime, database, input),
    findUsersByEmail: (input) => findUsersByEmail(runtime, database, input),
    revealUserContactDetails: (input) => revealUserContactDetails(runtime, database, input),
    listRoleAssignments: (input) => listRoleAssignments(runtime, database, input),
    listRoleChangeRequests: (input) => listRoleChangeRequests(runtime, database, input),
    listRoles: (input) => listRoles(runtime, database, input),
    getOrganizationMemberships: (userId) => getOrganizationMemberships(database, userId),
    listOrganizationMembers: (organizationId) => listOrganizationMembers(database, organizationId),
  };
  const resources: CustomerIdentityResources = {
    propertyAccessGrantHolder: (grantId) => findPropertyAccessGrantHolder(database, grantId),
    organizationOfInvitation: (secret) => findOrganizationOfInvitationSecret(database, secret),
  };
  return Object.freeze({
    commands: Object.freeze(commands),
    queries: Object.freeze(queries),
    resources: Object.freeze(resources),
    staffGrants: Object.freeze({ lockActiveStaffGrant }),
  });
}

export type { RetentionHoldPort } from '../application/ports/retention-holds.js';
export {
  HOLD_PROTOCOL_DECISION,
  UNRESOLVED_RETENTION_HOLDS,
  isRetentionHoldPort,
} from '../application/ports/retention-holds.js';
export {
  DELETION_CLEARED_CONSUMER,
  DELETION_DUE_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  DELETION_VETOED_CONSUMER,
  HARD_DELETE_ACTOR_KEY as ERASURE_HARD_DELETE_ACTOR_KEY,
} from '../domain/value-objects/erasure.js';
export type { ErasureHardDeleteOptions, ErasureHardDeleteSummary };
export {
  PROPERTY_CREATED_CONSUMER,
  PROPERTY_CREATED_EVENT_TYPE,
} from '../application/commands/property-created-consumer.js';
export {
  ACCOUNT_DELETION_ACTOR_KEY,
  ACCOUNT_DELETION_BATCH,
  ACCOUNT_DELETION_JOB_NAME,
  DELETION_TIMING_DECISION,
} from '../application/commands/account-deletion-workflow.js';
export type {
  AccountDeletionSettings,
  FixtureDeletionRule,
} from '../application/commands/account-deletion-workflow.js';
export {
  ORGANIZATION_INVITATION_EXPIRY_ACTOR_KEY,
  ORGANIZATION_INVITATION_EXPIRY_JOB_NAME,
} from '../application/commands/organization-invitation-expiry.js';
export type { OrganizationInvitationExpirySettings } from '../application/commands/organization-invitation-expiry.js';
export { ERASE_USER_SYSTEM_ACTOR_KEYS } from '../application/commands/erase-user.js';

export interface CustomerIdentityWorkerOptions {
  /** The worker's request pool: each consumer and workflow transaction runs on it. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The worker's one outbox (FIX-HOME-004 H-2): the consumers' and the workflow's events. */
  readonly outbox: Outbox;
  /**
   * Accepted and ignored since FIX-ID-006 Part B: the check-then-act hold port is retired (ADR-0017
   * moved the hold check into Trust & Risk's own consumer). Kept optional so no caller changes.
   */
  readonly retentionHolds?: RetentionHoldPort;
  readonly accountDeletion: AccountDeletionSettings;
  /**
   * FIX-ID-007 step 6: the organization invitation lifetime (OD-W3-08) and the expiry job's
   * cadence. Given together or not at all: with no lifetime setting there is no expiry job and the
   * worker composes none (AC-06).
   */
  readonly organizationInvitations?: {
    readonly lifetimeMs: number;
    readonly expiry: OrganizationInvitationExpirySettings;
  };
  /** Test-only: a fixture rule standing in for OD-0011-2 (D10). Production passes none. */
  readonly fixtureDeletionRule?: FixtureDeletionRule;
  readonly clock?: () => Date;
  /** Test-only: a registry replacing `SYSTEM_ACTORS` (D10). Production passes none. */
  readonly systemActors?: SystemActorsOverride;
  /**
   * FIX-ID-006 Part C: the export storage and the preparation job's settings. Absent (every
   * production composition until the owner-cued deployment change), the preparation job reports
   * `deferred` and the cleanup pass does nothing.
   */
  readonly privacyExport?: PrivacyExportRuntime;
  readonly privacyExportJob?: PrivacyExportSettings;
}

/** What `fixora-worker` runs for Customer & Identity (FIX-ID-004 D8 to D11). */
export interface CustomerIdentityWorker {
  /** `customer-identity.property-created` and the four erasure consumers (ADR-0017). */
  readonly consumers: readonly EventConsumer[];
  /** `AccountDeletionWorkflow`, for the FIX-DATA-007 scheduler. */
  readonly accountDeletionJob: ScheduledJob;
  /**
   * Phase 3 (ADR-0017): erases the users of cleared intents past their veto window. Not scheduled by
   * any composition (runbook: owner-cued); the caller supplies the registered
   * `customer-identity.hard-delete` actor.
   */
  readonly runErasureHardDeletePass: (
    options: ErasureHardDeleteOptions,
  ) => Promise<ErasureHardDeleteSummary>;
  /** `PrivacyExportPreparation` (FIX-ID-006 Part C), for the FIX-DATA-007 scheduler; unscheduled by any production composition. */
  readonly privacyExportPreparationJob?: ScheduledJob;
  /** The cleanup pass of expired or failed export objects (actor `customer-identity.export-cleanup`). */
  readonly runExportObjectCleanupPass: (options: {
    readonly actor: unknown;
    readonly batchSize: number;
    readonly signal?: AbortSignal;
  }) => Promise<ExportCleanupSummary>;
  /**
   * For the contributing domains' section writers (G-PROD-004-1): whether the export still takes a
   * section, read in the writer's own transaction and locked `FOR SHARE` until it ends. `closed` when it
   * failed, expired, does not exist or its person is erased.
   */
  readonly exportSectionState: (
    tx: Transaction,
    exportId: string,
  ) => Promise<'open' | 'ready' | 'closed'>;
  /** For the same writers (FIX-PROD-005 plan section 17): the homes this person can open in the app now. */
  readonly openHomes: (tx: Transaction, userId: string) => Promise<ReadonlySet<string>>;
  /** `ExpireOrganizationInvitations`; present only when the lifetime setting is (FIX-ID-007 AC-06). */
  readonly organizationInvitationExpiryJob?: ScheduledJob;
  /**
   * `RecordMarketingOptOut` (FIX-ENG-007 H-4) in a transaction of its own, for the composition's
   * adapter of Engagement's `MarketingOptOut` port. Engagement's forward job calls it while holding
   * no transaction, so the call never waits on a connection its caller holds (ADR-0011 P1).
   */
  readonly recordMarketingOptOut: (
    actor: unknown,
    userId: string,
    request: { readonly operationId: string; readonly occurredAt: Date },
  ) => Promise<Awaited<ReturnType<typeof recordMarketingOptOut>>>;
}

/**
 * The Customer & Identity side of `fixora-worker` (FIX-ID-004 D8 to D11): its event consumers and
 * its scheduled job, over one command runtime. Imported only by the worker's bootstrap
 * (`ARCH_DOMAIN_APPLICATION_IMPORT`). A missing or wrong dependency is a `TypeError` at
 * construction, so the worker fails at start-up rather than at the first event.
 */
export function createCustomerIdentityWorker(
  options: CustomerIdentityWorkerOptions,
): CustomerIdentityWorker {
  if (!isRecord(options)) {
    throw new TypeError('createCustomerIdentityWorker: options must be an object');
  }
  const { database } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createCustomerIdentityWorker: database must be a Database');
  }
  if (options.retentionHolds !== undefined && !isRetentionHoldPort(options.retentionHolds)) {
    throw new TypeError('createCustomerIdentityWorker: retentionHolds must be a RetentionHoldPort');
  }
  const runtime = createCommandRuntime({
    store: IDENTITY_STORE,
    logger: options.logger,
    telemetry: options.telemetry,
    outbox: options.outbox,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.organizationInvitations === undefined
      ? {}
      : { organizationInvitationLifetimeMs: options.organizationInvitations.lifetimeMs }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
    ...(options.privacyExport === undefined ? {} : { privacyExport: options.privacyExport }),
  });
  return Object.freeze({
    consumers: Object.freeze([
      createPropertyCreatedConsumer(runtime),
      ...createErasureConsumers(runtime),
    ]),
    ...(options.privacyExportJob === undefined
      ? {}
      : {
          privacyExportPreparationJob: createPrivacyExportPreparationJob({
            runtime,
            database,
            settings: options.privacyExportJob,
          }),
        }),
    runExportObjectCleanupPass: (passOptions: {
      readonly actor: unknown;
      readonly batchSize: number;
      readonly signal?: AbortSignal;
    }) => runExportObjectCleanupPass(runtime, database, passOptions),
    exportSectionState,
    openHomes: (tx: Transaction, userId: string) => openHomes(runtime, tx, userId),
    runErasureHardDeletePass: (passOptions: ErasureHardDeleteOptions) =>
      runErasureHardDeletePass(runtime, database, passOptions),
    recordMarketingOptOut: (
      actor: unknown,
      userId: string,
      request: { readonly operationId: string; readonly occurredAt: Date },
    ) =>
      database.transaction((tx) =>
        recordMarketingOptOut(runtime, tx, {
          actor,
          userId,
          operationId: request.operationId,
          occurredAt: request.occurredAt,
        }),
      ),
    accountDeletionJob: createAccountDeletionWorkflowJob({
      runtime,
      database,
      settings: options.accountDeletion,
      ...(options.fixtureDeletionRule === undefined
        ? {}
        : { fixtureDeletionRule: options.fixtureDeletionRule }),
    }),
    ...(options.organizationInvitations === undefined
      ? {}
      : {
          organizationInvitationExpiryJob: createOrganizationInvitationExpiryJob({
            runtime,
            database,
            settings: options.organizationInvitations.expiry,
          }),
        }),
  });
}
