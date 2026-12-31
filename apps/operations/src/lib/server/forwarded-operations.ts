import { OPERATIONS, type OperationId } from '@fixora/api-client';
import type { ForwardedOperation } from '@fixora/platform-auth/staff-session';

/**
 * The operations this application calls, and so the only ones its backend-for-frontend forwards to
 * the API (FIX-SEC-005 D8). The source scan (`source-scan.test.ts`) holds this list equal to the
 * operations the code calls, so a new call is added here in the same change or the suite fails.
 */
export const FORWARDED_OPERATION_IDS = Object.freeze([
  'getCurrentUserContext',
  'listHumanReviewQueue',
  'listHeldCases',
  'routeHeldCaseToReview',
  'startHumanReview',
  'getDiagnosticEvidence',
  'getSafetyAnswers',
  'completeHumanReview',
  'closeWithSafetyGuidance',
  'concludeHeldCaseWithResult',
  // FIX-OPSW-007: the credential review queue and workbench (Supply and Trust & Risk staff routes)
  'listTechnicianActivationReview',
  'getTechnician',
  'listTechnicianCredentials',
  'listContractorCredentials',
  'getTechnicianEligibility',
  'getEligibilityBlocks',
  'getOverrideHistory',
  'getCredentialEvidence',
  'startCredentialVerification',
  'verifyCredential',
  'rejectCredential',
  'confirmOnboardingStep',
  'confirmPaymentReadiness',
  'approveTechnician',
  'activateTechnician',
  'rejectTechnician',
  'suspendTechnician',
  'recordBackgroundCheck',
  'overrideEligibilityBlock',
  // FIX-OPSW-007 Part 2: the onboarding legs around the review (Supply, Identity and Trust & Risk
  // staff routes); the invitation's answer carries a one-time link and is never cached or logged
  'createContractor',
  'getContractor',
  'listTechnicians',
  'inviteToOrganization',
  'revokeOrganizationInvitation',
  'createEligibilityBlock',
  'getTechnicianSkills',
  'listTradesWithSkills',
  'reviseTechnicianSkills',
  'getTechnicianAvailability',
  'overrideTechnicianAvailability',
  // FIX-OPSW-006: the dispatch exception list and workbench (Marketplace Fulfillment and Service
  // Execution staff routes)
  'listOpenDispatchExceptions',
  'getDispatchRequest',
  'getMatchCandidates',
  'listTechniciansForRequest',
  'listWorkOrdersForServiceRequestAsStaff',
  'startMatching',
  'generateMatchCandidates',
  'offerJob',
  'escalateManualDispatch',
  'assignTechnician',
  'takeOverServiceRequest',
  // G-FUL-002-1, Q7a: a try to reach the customer, and the close they asked for
  'askHomeowner',
  'recordHomeownerContact',
  'closeServiceRequestBeforeWork',
  // FIX-OPSW-006 Part 2: the dispatch case link (Operations staff route)
  'createOpsCase',
  // FIX-OPSW-002: the Operations queues and the take (Operations staff routes)
  'listOpsQueues',
  'listOpsQueueCases',
  'assignOpsCase',
  // FIX-OPSW-010: the case workspace (Operations staff routes) and its assignee picker (Identity)
  'getOpsCase',
  'escalateOpsCase',
  'addOpsCaseNote',
  'resolveOpsCase',
  'closeOpsCase',
  'listUsers',
  // FIX-OPSW-011: the case's manual actions (Operations staff routes; the server calls the owning command)
  'getOpsCaseManualActions',
  'proposeOpsManualAction',
  'authorizeOpsManualAction',
  'executeOpsManualAction',
  // FIX-OPSW-011 Part 2: the service-exception lists (Service Execution and Platform staff reads)
  'listNeedsPersonRecords',
  'listRefusedCompletions',
  'listUnconfirmedRejectionPaths',
  'listEndedAssignmentWorkOrders',
  'listJobFailures',
  // FIX-HO-014 Part 3's staff read: the problems customers reported, on the complaints page
  'listOpenCustomerConcerns',
  // FIX-OPSW-003: the operational search (Operations staff route; the text in the POST body only)
  'searchOperationalEntities',
  // FIX-OPSW-004: the case's unified timeline (Operations staff route, a projection; read only)
  'getOpsCaseTimeline',
  // FIX-OPSW-012: the audit trails of a case (Platform staff read, administrators only; read only)
  'listAuditEvents',
  // FIX-OPSW-013: the case's age as the server measures it (Operations staff read)
  'getOpsCaseSlaStatus',
  // FIX-OPSW-009: the claims list and the claim workbench (Trust & Risk staff routes; the server decides)
  'listClaims',
  'getClaim',
  'openClaim',
  'recordClaimEvidence',
  'submitClaimForReview',
  'decideClaim',
  'startClaimRemediation',
  'closeClaim',
  'withdrawClaim',
  // FIX-OPSW-014: the queue and case streams (Operations staff routes; passed through as they arrive)
  'streamOpsQueueEvents',
  'streamOpsCaseEvents',
  // FIX-OPSW-009 Part 2: the complaint and incident screens (Trust & Risk staff routes; the server decides)
  'listComplaints',
  'getComplaint',
  'openComplaint',
  'triageComplaint',
  'startComplaintInvestigation',
  'proposeComplaintResolution',
  'resolveComplaint',
  'closeComplaint',
  'listIncidents',
  'getIncident',
  'openIncident',
  // FIX-OPSW-008: the payment screens (Commerce staff routes; the server decides every command)
  'listReconciliationItems',
  'listUnreadableProviderEvents',
  'getPaymentAsStaff',
  'getPayoutAsStaff',
  'capturePaymentV2',
  'retryDeclinedCapture',
  'checkCaptureAgain',
  'refundPayment',
  'retryDeclinedRefund',
  'withdrawUnsentRefund',
  'proposeRefundOutside',
  'confirmRefundOutside',
  'withdrawRefundOutside',
  'getKeptHoldOptions',
  'freeKeptHold',
  'proposeKeptHoldCharge',
  'confirmKeptHoldCharge',
  'withdrawKeptHoldCharge',
  'reconcilePayment',
  'checkPaymentDisputes',
  'resolveReconciliationItem',
  'resolveUnmatchedReconciliationItem',
  'settleReconciliationItemOutside',
  'evaluatePayoutEligibility',
  'releasePayout',
  'retryFailedPayout',
  'repeatPayoutRelease',
  'startPayoutAgain',
  'reconcilePayout',
  'getPayeeSetup',
  // the lost customer record and the lost company account, the start of a company's setup and a new setup address
  // for it; the last three answers carry a one-time address and are never cached or logged
  'recoverCustomerRecord',
  'recoverPayeeAccount',
  'startPayeeOnboarding',
  'renewPayeeOnboardingAddress',
] as const satisfies readonly OperationId[]);

/** Method and contract path of each forwarded operation, from the generated operation table. */
export const FORWARDED_OPERATIONS: readonly ForwardedOperation[] = Object.freeze(
  FORWARDED_OPERATION_IDS.map((id) =>
    Object.freeze({
      method: OPERATIONS[id].method,
      path: OPERATIONS[id].path,
      // FIX-OPSW-014 D-11: the contract's own mark decides what is passed through as a stream
      ...(OPERATIONS[id].stream ? { stream: true } : {}),
    }),
  ),
);
