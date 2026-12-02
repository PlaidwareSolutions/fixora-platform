import { forgetHttpRecordsOf } from '@fixora/platform-idempotency';

import {
  runAssignRole,
  runGrantPropertyAccess,
  runRevokePropertyAccess,
  runRevokeRole,
} from '../../infrastructure/repositories/access-transitions.js';
import {
  runCloseAccount,
  runReinstateUser,
  runSuspendUser,
  runVerifyUser,
} from '../../infrastructure/repositories/account-transitions.js';
import {
  runSetContactAddress,
  runVerifyContactAddress,
} from '../../infrastructure/repositories/contact-address-repository.js';
import { exportRequestRepository } from '../../infrastructure/repositories/export-request-repository.js';
import { deletionRequestRepository } from '../../infrastructure/repositories/deletion-request-repository.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import {
  runAcceptTerms,
  runGrantConsent,
  runSetCommunicationPreference,
  runRecordMarketingOptOut,
  runWithdrawConsent,
} from '../../infrastructure/repositories/consent-transitions.js';
import {
  runAcceptOrganizationInvitation,
  runChangeOrganizationMemberRoles,
  runCreateOrganizationInvitation,
  runExpireOrganizationInvitation,
  runRemoveOrganizationMember,
  runRevokeOrganizationInvitation,
} from '../../infrastructure/repositories/organization-transitions.js';
import { householdRepository } from '../../infrastructure/repositories/household-repository.js';
import { runCreateHousehold } from '../../infrastructure/repositories/household-transitions.js';
import { organizationRepository } from '../../infrastructure/repositories/organization-repository.js';
import { propertyAccessRepository } from '../../infrastructure/repositories/property-access-repository.js';
import { roleCatalogRepository } from '../../infrastructure/repositories/role-catalog-repository.js';
import {
  actorRefusal,
  lockUsersForShare,
  subjectRefusal,
} from '../../infrastructure/repositories/transition-support.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * What the commands call (FIX-ID-002 decision D6): the FIX-ID-003 transition runners, the FIX-ID-001
 * repository methods registration and the role lookup use, the FIX-ID-003 rule functions the
 * narrow no-op path re-checks, and the registration lock. Every member runs in the caller's
 * `Transaction`. Production composes `IDENTITY_STORE`; the unit suites pass a fake of the same shape,
 * so a handler's validation, refusal mapping, audit and result are tested without a database.
 */
export interface IdentityStore {
  readonly runVerifyUser: typeof runVerifyUser;
  readonly runSuspendUser: typeof runSuspendUser;
  readonly runReinstateUser: typeof runReinstateUser;
  readonly runCloseAccount: typeof runCloseAccount;
  readonly runCreateHousehold: typeof runCreateHousehold;
  readonly runGrantConsent: typeof runGrantConsent;
  readonly runWithdrawConsent: typeof runWithdrawConsent;
  readonly runAcceptTerms: typeof runAcceptTerms;
  readonly runSetCommunicationPreference: typeof runSetCommunicationPreference;
  readonly runRecordMarketingOptOut: typeof runRecordMarketingOptOut;
  readonly runSetContactAddress: typeof runSetContactAddress;
  readonly runVerifyContactAddress: typeof runVerifyContactAddress;
  readonly runAssignRole: typeof runAssignRole;
  readonly runRevokeRole: typeof runRevokeRole;
  readonly runCreateOrganizationInvitation: typeof runCreateOrganizationInvitation;
  readonly runAcceptOrganizationInvitation: typeof runAcceptOrganizationInvitation;
  readonly runRevokeOrganizationInvitation: typeof runRevokeOrganizationInvitation;
  readonly runRemoveOrganizationMember: typeof runRemoveOrganizationMember;
  readonly runChangeOrganizationMemberRoles: typeof runChangeOrganizationMemberRoles;
  readonly runExpireOrganizationInvitation: typeof runExpireOrganizationInvitation;
  readonly listExpirableOrganizationInvitations: typeof organizationRepository.listExpirableInvitations;
  readonly runGrantPropertyAccess: typeof runGrantPropertyAccess;
  readonly runRevokePropertyAccess: typeof runRevokePropertyAccess;
  readonly lockRegistration: typeof applicationRepository.lockRegistration;
  readonly findUserIdByIdentity: typeof userAccountRepository.findUserIdByIdentity;
  readonly createAccount: typeof userAccountRepository.createAccount;
  readonly addIdentityReference: typeof userAccountRepository.addIdentityReference;
  readonly loadAccount: typeof userAccountRepository.loadAccount;
  readonly findRoleByKey: typeof roleCatalogRepository.findRoleByKey;
  readonly loadGrant: typeof propertyAccessRepository.loadGrant;
  readonly findActiveGrant: typeof propertyAccessRepository.findActiveGrant;
  readonly loadAssignmentFacts: typeof roleCatalogRepository.loadAssignmentFacts;
  readonly erasePersonalData: typeof userAccountRepository.erasePersonalData;
  /** FIX-ID-008 (G-ID-008-1): the platform's own deletion of the erased person's HTTP records. */
  readonly forgetHttpRecordsOf: typeof forgetHttpRecordsOf;
  readonly listClosedUnerasedUsers: typeof userAccountRepository.listClosedUnerasedUsers;
  readonly recordDeletionRequest: typeof deletionRequestRepository.record;
  readonly findOpenDeletionRequest: typeof deletionRequestRepository.findOpen;
  readonly findLatestDeletionRequest: typeof deletionRequestRepository.findLatest;
  readonly cancelDeletionRequest: typeof deletionRequestRepository.cancel;
  readonly markDeletionRequestDue: typeof deletionRequestRepository.markDue;
  readonly listDueDeletionRequests: typeof deletionRequestRepository.listDue;
  readonly lockUserForDeletionRequest: typeof deletionRequestRepository.lockUser;
  readonly recordExportRequest: typeof exportRequestRepository.record;
  readonly findLatestReadyExport: typeof exportRequestRepository.findLatestReady;
  readonly loadHousehold: typeof householdRepository.loadHousehold;
  readonly lockUsersForShare: typeof lockUsersForShare;
  readonly actorRefusal: typeof actorRefusal;
  readonly subjectRefusal: typeof subjectRefusal;
}

export const IDENTITY_STORE: IdentityStore = Object.freeze({
  runVerifyUser,
  runSuspendUser,
  runReinstateUser,
  runCloseAccount,
  runCreateHousehold,
  runGrantConsent,
  runWithdrawConsent,
  runAcceptTerms,
  runSetCommunicationPreference,
  runRecordMarketingOptOut,
  runSetContactAddress,
  runVerifyContactAddress,
  runAssignRole,
  runRevokeRole,
  runCreateOrganizationInvitation,
  runAcceptOrganizationInvitation,
  runRevokeOrganizationInvitation,
  runRemoveOrganizationMember,
  runChangeOrganizationMemberRoles,
  runExpireOrganizationInvitation,
  listExpirableOrganizationInvitations: (
    ...args: Parameters<typeof organizationRepository.listExpirableInvitations>
  ) => organizationRepository.listExpirableInvitations(...args),
  runGrantPropertyAccess,
  runRevokePropertyAccess,
  lockRegistration: (...args: Parameters<typeof applicationRepository.lockRegistration>) =>
    applicationRepository.lockRegistration(...args),
  findUserIdByIdentity: (...args: Parameters<typeof userAccountRepository.findUserIdByIdentity>) =>
    userAccountRepository.findUserIdByIdentity(...args),
  createAccount: (...args: Parameters<typeof userAccountRepository.createAccount>) =>
    userAccountRepository.createAccount(...args),
  addIdentityReference: (...args: Parameters<typeof userAccountRepository.addIdentityReference>) =>
    userAccountRepository.addIdentityReference(...args),
  loadAccount: (...args: Parameters<typeof userAccountRepository.loadAccount>) =>
    userAccountRepository.loadAccount(...args),
  findRoleByKey: (...args: Parameters<typeof roleCatalogRepository.findRoleByKey>) =>
    roleCatalogRepository.findRoleByKey(...args),
  loadGrant: (...args: Parameters<typeof propertyAccessRepository.loadGrant>) =>
    propertyAccessRepository.loadGrant(...args),
  findActiveGrant: (...args: Parameters<typeof propertyAccessRepository.findActiveGrant>) =>
    propertyAccessRepository.findActiveGrant(...args),
  loadAssignmentFacts: (...args: Parameters<typeof roleCatalogRepository.loadAssignmentFacts>) =>
    roleCatalogRepository.loadAssignmentFacts(...args),
  erasePersonalData: (...args: Parameters<typeof userAccountRepository.erasePersonalData>) =>
    userAccountRepository.erasePersonalData(...args),
  forgetHttpRecordsOf: (...args: Parameters<typeof forgetHttpRecordsOf>) =>
    forgetHttpRecordsOf(...args),
  listClosedUnerasedUsers: (
    ...args: Parameters<typeof userAccountRepository.listClosedUnerasedUsers>
  ) => userAccountRepository.listClosedUnerasedUsers(...args),
  recordDeletionRequest: (...args: Parameters<typeof deletionRequestRepository.record>) =>
    deletionRequestRepository.record(...args),
  findOpenDeletionRequest: (...args: Parameters<typeof deletionRequestRepository.findOpen>) =>
    deletionRequestRepository.findOpen(...args),
  findLatestDeletionRequest: (...args: Parameters<typeof deletionRequestRepository.findLatest>) =>
    deletionRequestRepository.findLatest(...args),
  cancelDeletionRequest: (...args: Parameters<typeof deletionRequestRepository.cancel>) =>
    deletionRequestRepository.cancel(...args),
  markDeletionRequestDue: (...args: Parameters<typeof deletionRequestRepository.markDue>) =>
    deletionRequestRepository.markDue(...args),
  listDueDeletionRequests: (...args: Parameters<typeof deletionRequestRepository.listDue>) =>
    deletionRequestRepository.listDue(...args),
  lockUserForDeletionRequest: (...args: Parameters<typeof deletionRequestRepository.lockUser>) =>
    deletionRequestRepository.lockUser(...args),
  recordExportRequest: (...args: Parameters<typeof exportRequestRepository.record>) =>
    exportRequestRepository.record(...args),
  findLatestReadyExport: (...args: Parameters<typeof exportRequestRepository.findLatestReady>) =>
    exportRequestRepository.findLatestReady(...args),
  loadHousehold: (...args: Parameters<typeof householdRepository.loadHousehold>) =>
    householdRepository.loadHousehold(...args),
  lockUsersForShare,
  actorRefusal,
  subjectRefusal,
});
