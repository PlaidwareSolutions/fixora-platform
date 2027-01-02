/**
 * @fixora/domain-trust-risk/application - the composition-root entry (`./application`).
 *
 * FIX-RISK-005 decision D1, in the pattern the founder confirmed as standard (OD-ID-002-04;
 * FIX-ID-002 D5, FIX-HOME-002 D1), closing FIX-RISK-002 hand-off H-8: the lifecycle and hold
 * commands run in the caller's request transaction (FIX-API-003 D2), so they cannot sit behind the
 * cross-domain facade of `public.ts`, which never accepts a `Transaction` (ADR-0011 T2). This entry
 * is imported only by the bootstraps and route modules of `apps/*` (`ARCH_DOMAIN_APPLICATION_IMPORT`),
 * and a route module reaches one domain's application entry at most (`ARCH_ROUTE_SINGLE_APPLICATION`).
 *
 * - `commands` take `(tx, input)` and return the API response of the FIX-RISK-002 DTO; each writes
 *   its audit row (and, for activate and retire, its event through the outbox) in `tx` (PE-20).
 * - `queries` read on their own transaction of `database`; the hold read writes its audit row in
 *   that transaction (decision D10; Trust & Risk specification section 18).
 * - `requests` are the closed request readers of decision D7 (`RISK_REQUEST_INVALID`).
 * - `observations.retiredByCommand` counts one `path=command` retirement; the route calls it after
 *   its transaction commits (decision D9; FIX-RISK-004 hand-off H-3).
 *
 * Authorisation happens before, at the route's `access` declaration (ADR-0011 S5); nothing here
 * holds an `Authorizer`. Nothing here exports a repository, and this module imports no write
 * repository (`ARCH_POLICY_VERSION_WRITE_IMPORT`): the command modules import their own.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { PermissionDefinition } from '@fixora/platform-auth';
import type { AppEnvironment } from '@fixora/platform-config';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { EventConsumer } from '@fixora/platform-idempotency';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import { createActivatePolicyVersion } from '../application/commands/activate-policy-version.js';
import { createApprovePolicyVersion } from '../application/commands/approve-policy-version.js';
import {
  type TestSystemActors,
  countRetired,
  outboxOf,
} from '../application/commands/command-support.js';
import {
  type ClearEligibilityBlockInput,
  type ClearEligibilityBlockResult,
  createClearEligibilityBlock,
} from '../application/commands/clear-eligibility-block.js';
import {
  type CreateManualOverrideInput,
  type CreateManualOverrideResult,
  createCreateManualOverride,
} from '../application/commands/create-manual-override.js';
import { createCreateEligibilityBlock } from '../application/commands/create-eligibility-block.js';
import type {
  CreateEligibilityBlockInput,
  CreateEligibilityBlockResult,
} from '../application/commands/create-eligibility-block.js';
import { createCredentialExpiredConsumer } from '../application/commands/credential-expired-consumer.js';
import { createFraudSignalConsumers } from '../application/commands/fraud-signal-consumers.js';
import { createRiskSignalEvaluation } from '../application/commands/risk-signal-evaluation.js';
import { createCreatePolicyVersion } from '../application/commands/create-policy-version.js';
import {
  type OpenIncidentInput,
  createOpenIncident,
} from '../application/commands/open-incident.js';
import {
  type OpenComplaintInput,
  createOpenComplaint,
} from '../application/commands/open-complaint.js';
import {
  type AdvanceComplaintInput,
  createAdvanceComplaint,
} from '../application/commands/advance-complaint.js';
import {
  type ClaimStepInput,
  type DecideClaimInput,
  type OpenClaimInput,
  type RecordClaimEvidenceInput,
  type WithdrawClaimInput,
  createCloseClaim,
  createDecideClaim,
  createOpenClaim,
  createRecordClaimEvidence,
  createStartClaimRemediation,
  createSubmitClaimForReview,
  createWithdrawClaim,
} from '../application/commands/claim-commands.js';
import {
  CLAIM_DECIDE,
  CLAIM_OPEN,
  CLAIM_PROGRESS,
  CLAIM_READ,
  COMPLAINT_ADVANCE,
  COMPLAINT_OPEN,
  COMPLAINT_READ,
  ELIGIBILITY_BLOCK_CLEAR,
  ELIGIBILITY_BLOCK_CREATE,
  ELIGIBILITY_BLOCK_READ,
  FRAUD_SIGNAL_READ,
  INCIDENT_OPEN,
  INCIDENT_READ,
  MANUAL_OVERRIDE_CREATE,
  MANUAL_OVERRIDE_READ,
  PERMISSION_TABLE,
  POLICY_DECISION_READ,
  POLICY_PREVIEW,
  POLICY_VERSION_ACTIVATE,
  POLICY_VERSION_APPROVE,
  POLICY_VERSION_CREATE,
  POLICY_VERSION_READ,
  POLICY_VERSION_RETIRE,
  POLICY_VERSION_VALIDATE,
  RETENTION_HOLD_PLACE,
  RETENTION_HOLD_READ,
  RETENTION_HOLD_RELEASE,
  RISK_FINDING_READ,
  RISK_FINDING_RECORD,
  TRUST_RISK_PERMISSIONS,
} from '../application/commands/permissions.js';
import { createPlaceRetentionHold } from '../application/commands/place-retention-hold.js';
import {
  type RecordRiskFindingInput,
  type RecordRiskFindingResult,
  createRecordRiskFinding,
} from '../application/commands/record-risk-finding.js';
import { createReleaseRetentionHold } from '../application/commands/release-retention-hold.js';
import {
  type PreviewPolicyRequest,
  readBlockSubjectQuery,
  readCreateBlock,
  readPolicyVersionsPath,
  readPreviewPolicy,
  readComplaintQuery,
  readFraudSignalQuery,
  readComplaintStep,
  readClaimEvidence,
  readClaimQuery,
  readClaimStep,
  readCreateVersion,
  readDecideClaim,
  readHoldQuery,
  readId,
  readIncidentQuery,
  readOpenComplaint,
  readOpenClaim,
  readOpenIncident,
  readOverrideBlock,
  readPlaceHold,
  readTransition,
  requestInvalid,
} from '../application/commands/request-bodies.js';
import { createRetirePolicyVersion } from '../application/commands/retire-policy-version.js';
import { createSafetyEscalatedConsumer } from '../application/commands/safety-escalated-consumer.js';
import { createValidatePolicyVersion } from '../application/commands/validate-policy-version.js';
import { createGetEligibilityBlockSubject } from '../application/queries/get-eligibility-block-subject.js';
import { createGetEligibilityBlocks } from '../application/queries/get-eligibility-blocks.js';
import { createGetFraudSignals } from '../application/queries/get-fraud-signals.js';
import { createGetClaim } from '../application/queries/get-claim.js';
import { createGetIncident } from '../application/queries/get-incident.js';
import { createListClaims } from '../application/queries/list-claims.js';
import { createListIncidents } from '../application/queries/list-incidents.js';
import { createGetComplaint } from '../application/queries/get-complaint.js';
import { createListComplaints } from '../application/queries/list-complaints.js';
import { createGetOverrideHistory } from '../application/queries/get-override-history.js';
import { createGetPolicyDecision } from '../application/queries/get-policy-decision.js';
import { createGetPolicyVersion } from '../application/queries/get-policy-version.js';
import { createGetRetentionHolds } from '../application/queries/get-retention-holds.js';
import { createListPolicies } from '../application/queries/list-policies.js';
import { createListRiskQueue } from '../application/queries/list-risk-queue.js';
import { createListPolicyVersions } from '../application/queries/list-policy-versions.js';
import { createPreviewPolicy } from '../application/queries/preview-policy.js';
import {
  type ComplaintListResponse,
  type ComplaintResponse,
  type ClaimDetailResponse,
  type ClaimListResponse,
  type ClaimResponse,
  type RecordedClaimEvidenceResponse,
  claimCommandResponse,
  claimDetailResponse,
  claimListResponse,
  recordedClaimEvidenceResponse,
  type EligibilityBlocksResponse,
  type PolicyPreviewResponse,
  type PolicyVersionListResponse,
  eligibilityBlockCreatedResponse,
  policyPreviewResponse,
  policyVersionListResponse,
  type FraudSignalListResponse,
  type IncidentListResponse,
  type IncidentResponse,
  type OverrideHistoryResponse,
  type PolicyDecisionResponse,
  type PolicyListResponse,
  type PolicyVersionDetailResponse,
  type PolicyVersionResponse,
  type RetentionHoldListResponse,
  type RetentionHoldResponse,
  type RetiredPolicyVersionResponse,
  type RiskQueueResponse,
  complaintCommandResponse,
  complaintListResponse,
  complaintResponse,
  eligibilityBlocksResponse,
  fraudSignalListResponse,
  incidentListResponse,
  incidentResponse,
  openIncidentResponse,
  overrideEligibilityBlockResponse,
  overrideHistoryResponse,
  policyDecisionResponse,
  policyListResponse,
  policyVersionDetailResponse,
  policyVersionResponse,
  retentionHoldListResponse,
  retentionHoldResponse,
  retiredPolicyVersionResponse,
  riskQueueResponse,
} from '../application/queries/responses.js';
import type { ClaimQuery } from '../application/commands/request-bodies.js';
import type { DeclaredPolicies } from '../domain/value-objects/declared-policies.js';
import { POLICY_NOT_DECLARED } from '../domain/errors/risk-errors.js';

export {
  COMPLAINT_CATEGORIES_NOT_APPROVED,
  COMPLAINT_CATEGORY_NOT_LISTED,
  COMPLAINT_NOT_FOUND,
  COMPLAINT_TRANSITION_INVALID,
  COMPLAINT_WORK_ORDER_UNKNOWN,
  CLAIM_DECISION_SEPARATION_REQUIRED,
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED,
  CLAIM_EVIDENCE_ALREADY_RECORDED,
  CLAIM_EVIDENCE_REFERENCE_UNKNOWN,
  CLAIM_INCIDENT_MISMATCH,
  CLAIM_INCIDENT_UNKNOWN,
  CLAIM_NOT_FOUND,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  CLAIM_TRANSITION_INVALID,
  CLAIM_WORK_ORDER_UNKNOWN,
  ELIGIBILITY_BLOCK_ALREADY_ACTIVE,
  ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH,
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
  INCIDENT_NOT_FOUND,
  INCIDENT_OCCURRED_AT_INVALID,
  INCIDENT_REASONS_NOT_APPROVED,
  INCIDENT_REASON_NOT_LISTED,
  INCIDENT_WORK_ORDER_UNKNOWN,
  OVERRIDE_CONTRACTOR_PERSON_REFUSED,
  OVERRIDE_ELIGIBILITY_CHECK_FAILED,
  OVERRIDE_NEW_ONBOARDING_REQUIRED,
  OVERRIDE_REINSTATEMENT_STATE_INVALID,
  OVERRIDE_SCOPE_UNKNOWN,
  POLICY_APPROVAL_SEPARATION_REQUIRED,
  POLICY_CONTEXT_INVALID,
  POLICY_TEST_VALUES_NOT_PERMITTED,
  POLICY_DECISION_NOT_FOUND,
  POLICY_EFFECTIVE_WINDOW_INVALID,
  POLICY_NOT_DECLARED,
  POLICY_SCOPE_CONFLICT,
  POLICY_SCOPE_INVALID,
  POLICY_VERSION_IMMUTABLE,
  POLICY_VERSION_NOT_FOUND,
  POLICY_VERSION_TRANSITION_INVALID,
  POLICY_VERSION_VALUES_INVALID,
  RETENTION_HOLD_NOT_FOUND,
  RETENTION_HOLD_SUBJECT_UNKNOWN,
  RETENTION_HOLD_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_ERRORS,
  RISK_INPUT_SOURCE_UNAVAILABLE,
  RISK_REQUEST_INVALID,
  RISK_TRANSITION_REASON_REQUIRED,
  RISK_WRITE_REJECTED,
} from '../domain/errors/risk-errors.js';
export {
  COMPLAINT_ADVANCE,
  COMPLAINT_OPEN,
  COMPLAINT_READ,
  CLAIM_DECIDE,
  CLAIM_OPEN,
  CLAIM_PROGRESS,
  CLAIM_READ,
  ELIGIBILITY_BLOCK_CLEAR,
  ELIGIBILITY_BLOCK_CREATE,
  ELIGIBILITY_BLOCK_READ,
  FRAUD_SIGNAL_READ,
  INCIDENT_OPEN,
  INCIDENT_READ,
  MANUAL_OVERRIDE_CREATE,
  MANUAL_OVERRIDE_READ,
  PERMISSION_TABLE,
  POLICY_DECISION_READ,
  POLICY_PREVIEW,
  POLICY_VERSION_ACTIVATE,
  POLICY_VERSION_APPROVE,
  POLICY_VERSION_CREATE,
  POLICY_VERSION_READ,
  POLICY_VERSION_RETIRE,
  POLICY_VERSION_VALIDATE,
  RETENTION_HOLD_PLACE,
  RETENTION_HOLD_READ,
  RETENTION_HOLD_RELEASE,
  RISK_FINDING_READ,
  RISK_FINDING_RECORD,
  TRUST_RISK_PERMISSIONS,
};
export type {
  PermissionTableRow,
  TrustRiskResourceType,
} from '../application/commands/permissions.js';
export type { RetentionHoldSubjectType } from '../domain/aggregates/retention-hold.js';
export type {
  ClaimEvidenceRequest,
  ClaimQuery,
  CreateVersionRequest,
  OpenComplaintRequest,
  OpenClaimRequest,
  OpenIncidentRequest,
  OverrideBlockRequest,
  BlockSubjectRequest,
  CreateBlockRequest,
  PreviewPolicyRequest,
  PlaceHoldRequest,
  ScopeNode,
  SubjectRequest,
  TransitionKind,
  TransitionRequest,
} from '../application/commands/request-bodies.js';
export type * from '../application/queries/responses.js';
/** The answer of the override route (FIX-RISK-012 D-10): ids, closed codes and instants, never the reason. */
export { overrideEligibilityBlockResponse };
/** The platform policy refusals the preview route answers (FIX-RISK-014 D-8). */
export { POLICY_SOURCE_UNAVAILABLE, POLICY_UNRESOLVED } from '@fixora/platform-policy';
/** The answer of the block create route (FIX-RISK-014 D-2): the block, never the reason. */
export { eligibilityBlockCreatedResponse };
export { POLICY_VERSION_RETIRED_COUNT } from '../domain/state-machines/lifecycle-metrics.js';

/** The internal `user` actor of an authoring request; a route never takes it from a body. */
export interface TrustRiskUserActor {
  readonly type: 'user';
  readonly id: string;
}

export interface CreatePolicyVersionCommand {
  readonly policyName: string;
  /** The full geography path the route built (ADR-0010 PE-2; decision D3): `{ geography: {...} }`. */
  readonly scope: unknown;
  readonly values: Readonly<Record<string, unknown>>;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
  readonly actor: TrustRiskUserActor;
}

export interface TransitionCommand {
  readonly versionId: string;
  readonly expectedVersion: number;
  readonly actor: TrustRiskUserActor;
}

export interface ReasonedTransitionCommand extends TransitionCommand {
  readonly reason: unknown;
}

export interface ApprovePolicyVersionCommand extends ReasonedTransitionCommand {
  /** The deployment environment, from configuration (OD-0010-1). */
  readonly environment: AppEnvironment;
  /** Read by the route from Customer & Identity (ADR-0011 "Sole-approver check"). */
  readonly approverIsSoleHolder: boolean;
}

export interface ActivatePolicyVersionCommand extends ReasonedTransitionCommand {
  readonly effectiveFrom?: Date;
  readonly effectiveTo?: Date | null;
  /** The deployment environment, from configuration (founder round 25: TEST_ values). */
  readonly environment: AppEnvironment;
}

export interface PlaceRetentionHoldCommand {
  readonly subject: { readonly type: string; readonly id: string };
  readonly kind: 'legal' | 'claim';
  readonly reason: unknown;
  readonly actor: TrustRiskUserActor;
}

export interface ReleaseRetentionHoldCommand {
  readonly holdId: string;
  readonly expectedVersion: number;
  readonly reason: unknown;
  readonly actor: TrustRiskUserActor;
}

export interface RetentionHoldsQuery {
  readonly subject: { readonly type: string; readonly id: string };
  /** The administrator whose read is audited (decision D10). */
  readonly actor: TrustRiskUserActor;
}

type Command<I, R> = (tx: Transaction, input: I) => Promise<R>;

export interface TrustRiskCommands {
  readonly createPolicyVersion: Command<CreatePolicyVersionCommand, PolicyVersionResponse>;
  readonly validatePolicyVersion: Command<TransitionCommand, PolicyVersionResponse>;
  readonly approvePolicyVersion: Command<ApprovePolicyVersionCommand, PolicyVersionResponse>;
  readonly activatePolicyVersion: Command<ActivatePolicyVersionCommand, PolicyVersionResponse>;
  readonly retirePolicyVersion: Command<ReasonedTransitionCommand, RetiredPolicyVersionResponse>;
  readonly placeRetentionHold: Command<PlaceRetentionHoldCommand, RetentionHoldResponse>;
  readonly releaseRetentionHold: Command<ReleaseRetentionHoldCommand, RetentionHoldResponse>;
  /**
   * `RecordRiskFinding` (FIX-RISK-006 D-5): route-less. The `SAFETY_ESCALATED` consumer of
   * `createTrustRiskWorker` is its caller in production; a reviewer record route is proposed
   * amendment A-5.
   */
  readonly recordRiskFinding: Command<RecordRiskFindingInput, RecordRiskFindingResult>;
  /**
   * `CreateEligibilityBlock` and `ClearEligibilityBlock` (FIX-RISK-010 D-3, D-10). The
   * `CREDENTIAL_EXPIRED` consumer of `createTrustRiskWorker` creates credential blocks; the staff
   * route `createEligibilityBlock` (FIX-RISK-014 D-2, a power action) creates a manual block with a
   * person's reason. The bare clear has no route: the governed override (FIX-RISK-012) is its caller.
   */
  readonly createEligibilityBlock: Command<
    CreateEligibilityBlockInput,
    CreateEligibilityBlockResult
  >;
  readonly clearEligibilityBlock: Command<ClearEligibilityBlockInput, ClearEligibilityBlockResult>;
  /**
   * `CreateManualOverride` (FIX-RISK-012 D-4): the governed override of an eligibility outcome. The
   * staff route `overrideEligibilityBlock` is its only HTTP caller; the reinstatement kind (D-8)
   * has none until Supply adds its row (hand-off H-1).
   */
  readonly createManualOverride: Command<CreateManualOverrideInput, CreateManualOverrideResult>;
  /**
   * `OpenIncident` (FIX-RISK-007 D-5; OD-W5-14): a staff member opens an incident on a work order
   * from the approved reason list. The route `openIncident` is its only caller; it passes the work
   * order facts it read from Service Execution's facade. Refused until a list is approved.
   */
  readonly openIncident: Command<OpenIncidentCommand, IncidentResponse>;
  /**
   * `OpenComplaint` and the five steps of the complaint machine (FIX-RISK-008 D-6 to D-8; OD-W6-15
   * placeholder): staff only, no consequence. The routes under `/manage/complaints` are the only
   * callers; the open route passes the work order facts it read from Service Execution's facade.
   * Every open is refused until a category list is approved.
   */
  readonly openComplaint: Command<OpenComplaintCommand, ComplaintResponse>;
  readonly triageComplaint: Command<ComplaintStepCommand, ComplaintResponse>;
  readonly startComplaintInvestigation: Command<ComplaintStepCommand, ComplaintResponse>;
  readonly proposeComplaintResolution: Command<ComplaintStepCommand, ComplaintResponse>;
  readonly resolveComplaint: Command<ComplaintStepCommand, ComplaintResponse>;
  readonly closeComplaint: Command<ComplaintStepCommand, ComplaintResponse>;
  /**
   * The claim commands (FIX-RISK-009 D-2 to D-7; OD-W6-16 placeholder): staff only. The claim routes
   * are their only callers; the open and evidence routes pass the work order facts they read from
   * Service Execution's facade. `decideClaim` is refused until an outcome list is approved.
   */
  readonly openClaim: Command<OpenClaimCommand, ClaimResponse>;
  readonly recordClaimEvidence: Command<RecordClaimEvidenceCommand, RecordedClaimEvidenceResponse>;
  readonly submitClaimForReview: Command<ClaimStepCommand, ClaimResponse>;
  readonly decideClaim: Command<DecideClaimCommand, ClaimResponse>;
  readonly startClaimRemediation: Command<ClaimStepCommand, ClaimResponse>;
  readonly closeClaim: Command<ClaimStepCommand, ClaimResponse>;
  /** Withdraws a claim opened in error from OPEN or EVIDENCE_GATHERING (OD-RISK-009-04). */
  readonly withdrawClaim: Command<WithdrawClaimCommand, ClaimResponse>;
}

/** The input of `openComplaint`: the route's facts and body, the request's internal user. */
export interface OpenComplaintCommand extends Omit<OpenComplaintInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

/** The input of a complaint step: the complaint, the version the caller read, the request's user. */
export interface ComplaintStepCommand extends Omit<AdvanceComplaintInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

export interface OpenClaimCommand extends Omit<OpenClaimInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

export interface RecordClaimEvidenceCommand extends Omit<RecordClaimEvidenceInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

export interface ClaimStepCommand extends Omit<ClaimStepInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

export interface DecideClaimCommand extends Omit<DecideClaimInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

/** The input of `withdrawClaim` (founder round 25, OD-RISK-009-04): the route passes `environment`. */
export interface WithdrawClaimCommand extends Omit<WithdrawClaimInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

export interface ComplaintQuery {
  readonly complaintId: string;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface ClaimQueryInput {
  readonly claimId: string;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface ClaimListQuery {
  readonly filter: ClaimQuery;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface WorkOrderComplaintsQuery {
  readonly workOrderId: string;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

/** The input of `openIncident`: the route's facts and body, the request's internal user. */
export interface OpenIncidentCommand extends Omit<OpenIncidentInput, 'actor'> {
  readonly actor: TrustRiskUserActor;
}

export interface IncidentQuery {
  readonly incidentId: string;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface WorkOrderFraudSignalsQuery {
  readonly workOrderId: string;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface WorkOrderIncidentsQuery {
  readonly workOrderId: string;
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface TrustRiskQueries {
  readonly listPolicies: () => Promise<PolicyListResponse>;
  readonly getPolicyVersion: (versionId: string) => Promise<PolicyVersionDetailResponse>;
  readonly getPolicyDecision: (decisionId: string) => Promise<PolicyDecisionResponse>;
  readonly getRetentionHolds: (query: RetentionHoldsQuery) => Promise<RetentionHoldListResponse>;
  /** `ListRiskQueue` (FIX-RISK-006 D-10); the read is audited in its own transaction. */
  readonly listRiskQueue: (query: RiskQueueQuery) => Promise<RiskQueueResponse>;
  /** `GetEligibilityBlocks` (FIX-RISK-010 D-11); the read is audited in its own transaction. */
  readonly getEligibilityBlocks: (
    query: EligibilityBlocksQuery,
  ) => Promise<EligibilityBlocksResponse>;
  /** `GetOverrideHistory` (FIX-RISK-012 D-13); the read is audited in its own transaction. */
  readonly getOverrideHistory: (query: EligibilityBlocksQuery) => Promise<OverrideHistoryResponse>;
  /**
   * `GetEligibilityBlockSubject` (FIX-RISK-012 D-10): whom a block is about, for the override
   * route's independence scope; unaudited, never shown to the caller.
   */
  readonly getEligibilityBlockSubject: (blockId: string) => Promise<{
    readonly subject: { readonly type: 'technician' | 'contractor'; readonly id: string };
  }>;
  /** `GetIncident` (FIX-RISK-007 D-9); the read is audited in its own transaction. */
  readonly getIncident: (query: IncidentQuery) => Promise<IncidentResponse>;
  /** `ListIncidents` (FIX-RISK-007 D-9); the read is audited in its own transaction, with a count. */
  readonly listIncidents: (query: WorkOrderIncidentsQuery) => Promise<IncidentListResponse>;
  /** `GetComplaint` (FIX-RISK-008 D-12); the read is audited in its own transaction. */
  readonly getComplaint: (query: ComplaintQuery) => Promise<ComplaintResponse>;
  /** `ListComplaints` (FIX-RISK-008 D-12); audited in its own transaction, with a count. */
  readonly listComplaints: (query: WorkOrderComplaintsQuery) => Promise<ComplaintListResponse>;
  /** `GetClaim` (FIX-RISK-009 D-9); the read is audited in its own transaction. */
  readonly getClaim: (query: ClaimQueryInput) => Promise<ClaimDetailResponse>;
  /** `ListClaims` (FIX-RISK-009 D-9); the read is audited in its own transaction, with a count. */
  readonly listClaims: (query: ClaimListQuery) => Promise<ClaimListResponse>;
  /**
   * `GetFraudSignals` (FIX-RISK-011 D-9): the signals of one work order, newest first, bounded; audited
   * in its own transaction with a count. Record only: nothing follows a signal (OD-W6-22).
   */
  readonly getFraudSignals: (query: WorkOrderFraudSignalsQuery) => Promise<FraudSignalListResponse>;
  /**
   * `ListPolicyVersions` (FIX-RISK-014 D-7): a catalogue read in its own transaction, unaudited; a
   * name neither declared nor registered is `POLICY_NOT_DECLARED`.
   */
  readonly listPolicyVersions: (policyName: string) => Promise<PolicyVersionListResponse>;
  /**
   * `PreviewPolicy` (FIX-RISK-014 D-8; ADR-0010 PE-22): the evaluation in a read transaction of its
   * own, with no decision, audit or idempotency row; not audited, and nothing of its input logged.
   */
  readonly previewPolicy: (request: PreviewPolicyRequest) => Promise<PolicyPreviewResponse>;
}

export interface EligibilityBlocksQuery {
  readonly subject: { readonly type: string; readonly id: string };
  /** The staff member whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

export interface RiskQueueQuery {
  /** The reviewer whose read is audited. */
  readonly actor: TrustRiskUserActor;
}

/** The closed request readers (decision D7); each throws `RISK_REQUEST_INVALID`. */
export const TRUST_RISK_REQUESTS = Object.freeze({
  createVersion: readCreateVersion,
  transition: readTransition,
  placeHold: readPlaceHold,
  overrideBlock: readOverrideBlock,
  // FIX-RISK-014 D-2, D-6, D-7, D-8
  createBlock: readCreateBlock,
  blockSubjectQuery: readBlockSubjectQuery,
  policyVersionsPath: readPolicyVersionsPath,
  previewPolicy: readPreviewPolicy,
  openIncident: readOpenIncident,
  incidentQuery: readIncidentQuery,
  openComplaint: readOpenComplaint,
  complaintStep: readComplaintStep,
  complaintQuery: readComplaintQuery,
  // FIX-RISK-011 D-9
  fraudSignalQuery: readFraudSignalQuery,
  openClaim: readOpenClaim,
  claimEvidence: readClaimEvidence,
  claimStep: readClaimStep,
  decideClaim: readDecideClaim,
  claimQuery: readClaimQuery,
  holdQuery: readHoldQuery,
  id: readId,
  invalid: requestInvalid,
});

export interface TrustRiskObservations {
  /**
   * Counts one `trust_risk.policy_version.retired{path=command}`; called by the retire route only
   * after its transaction committed a retirement (never an abandonment, a rollback or a replay).
   * Never fails.
   */
  readonly retiredByCommand: () => void;
}

export interface TrustRiskApplication {
  readonly commands: TrustRiskCommands;
  readonly queries: TrustRiskQueries;
  readonly requests: typeof TRUST_RISK_REQUESTS;
  readonly observations: TrustRiskObservations;
  /** The declared permissions with their resource types and intended holder (ADR-0012 R11). */
  readonly permissions: readonly PermissionDefinition[];
}

export interface TrustRiskApplicationOptions {
  /** The handle the queries read on, each in its own transaction: the request pool. */
  readonly database: Database;
  /** The declared policies the bootstrap built with `createDeclaredPolicies` (PE-17). */
  readonly declared: DeclaredPolicies;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /**
   * The process's one transactional outbox (FIX-HOME-004 D6), for `POLICY_VERSION_ACTIVATED` and
   * `POLICY_VERSION_RETIRED` (FIX-RISK-004 D4, hand-off H-2). Required.
   */
  readonly outbox: Outbox;
  /** Test-only: a fixed command clock; production reads the time. */
  readonly clock?: () => Date;
  /** Test-only: a system-actor registry replacing `SYSTEM_ACTORS`. */
  readonly systemActors?: TestSystemActors;
  /** Test-only: an audit writer wrapping `recordAuditEvent`. */
  readonly audit?: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
}

/** The action of the audited administrator hold read (decision D10). */
export const RETENTION_HOLD_READ_AUDIT_ACTION = RETENTION_HOLD_READ.key;

export function createTrustRiskApplication(
  options: TrustRiskApplicationOptions,
): TrustRiskApplication {
  const owner = 'createTrustRiskApplication';
  if (!isRecord(options)) throw new TypeError(`${owner}: options must be an object`);
  const { database, telemetry } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${owner}: database must be a Database`);
  }
  const outbox = outboxOf(options, owner);
  const audit = options.audit ?? recordAuditEvent;
  if (typeof audit !== 'function') throw new TypeError(`${owner}: audit must be a function`);
  const shared = {
    logger: options.logger,
    telemetry,
    audit,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
  };
  const policy = { ...shared, declared: options.declared };
  const events = { ...policy, outbox };

  const create = createCreatePolicyVersion(policy);
  const validate = createValidatePolicyVersion(policy);
  const approve = createApprovePolicyVersion(policy);
  const activate = createActivatePolicyVersion(events);
  const retire = createRetirePolicyVersion(events);
  const record = createRecordRiskFinding({ ...shared, outbox });
  const createBlock = createCreateEligibilityBlock({ ...shared, outbox });
  const clearBlock = createClearEligibilityBlock({ ...shared, outbox });
  const createOverride = createCreateManualOverride({ ...shared, outbox });
  const openIncident = createOpenIncident({ ...shared, outbox });
  const getIncident = createGetIncident(shared);
  const listIncidents = createListIncidents(shared);
  const openComplaint = createOpenComplaint({ ...shared, outbox });
  const triageComplaint = createAdvanceComplaint('triage', { ...shared, outbox });
  const investigateComplaint = createAdvanceComplaint('investigate', { ...shared, outbox });
  const proposeResolution = createAdvanceComplaint('propose-resolution', { ...shared, outbox });
  const resolveComplaint = createAdvanceComplaint('resolve', { ...shared, outbox });
  const closeComplaint = createAdvanceComplaint('close', { ...shared, outbox });
  const getComplaint = createGetComplaint(shared);
  const listComplaints = createListComplaints(shared);
  const openClaim = createOpenClaim({ ...shared, outbox });
  const recordClaimEvidence = createRecordClaimEvidence({ ...shared, outbox });
  const submitClaimForReview = createSubmitClaimForReview({ ...shared, outbox });
  const decideClaim = createDecideClaim({ ...shared, outbox });
  const startClaimRemediation = createStartClaimRemediation({ ...shared, outbox });
  const closeClaim = createCloseClaim({ ...shared, outbox });
  const withdrawClaim = createWithdrawClaim({ ...shared, outbox });
  const getClaim = createGetClaim(shared);
  const listClaims = createListClaims(shared);
  const getEligibilityBlocks = createGetEligibilityBlocks(shared);
  const getOverrideHistory = createGetOverrideHistory(shared);
  const getEligibilityBlockSubject = createGetEligibilityBlockSubject(shared);
  const listRiskQueue = createListRiskQueue(shared);
  const getFraudSignals = createGetFraudSignals(shared);
  const place = createPlaceRetentionHold(shared);
  const release = createReleaseRetentionHold(shared);
  const listPolicies = createListPolicies(policy);
  const getPolicyVersion = createGetPolicyVersion(shared);
  const getPolicyDecision = createGetPolicyDecision(shared);
  const getRetentionHolds = createGetRetentionHolds(shared);
  const listPolicyVersions = createListPolicyVersions(shared);
  const preview = createPreviewPolicy(policy);

  const commands: TrustRiskCommands = {
    createPolicyVersion: async (tx, input) => policyVersionResponse(await create.handle(tx, input)),
    validatePolicyVersion: async (tx, input) =>
      policyVersionResponse(await validate.handle(tx, input)),
    approvePolicyVersion: async (tx, input) =>
      policyVersionResponse(await approve.handle(tx, input)),
    activatePolicyVersion: async (tx, input) =>
      policyVersionResponse(await activate.handle(tx, input)),
    retirePolicyVersion: async (tx, input) =>
      retiredPolicyVersionResponse(await retire.handle(tx, input)),
    placeRetentionHold: async (tx, input) => retentionHoldResponse(await place.handle(tx, input)),
    releaseRetentionHold: async (tx, input) =>
      retentionHoldResponse(await release.handle(tx, input)),
    recordRiskFinding: (tx, input) => record.handle(tx, input),
    createEligibilityBlock: (tx, input) => createBlock.handle(tx, input),
    clearEligibilityBlock: (tx, input) => clearBlock.handle(tx, input),
    createManualOverride: (tx, input) => createOverride.handle(tx, input),
    openIncident: async (tx, input) => openIncidentResponse(await openIncident.handle(tx, input)),
    openComplaint: async (tx, input) =>
      complaintCommandResponse(await openComplaint.handle(tx, input)),
    triageComplaint: async (tx, input) =>
      complaintCommandResponse(await triageComplaint.handle(tx, input)),
    startComplaintInvestigation: async (tx, input) =>
      complaintCommandResponse(await investigateComplaint.handle(tx, input)),
    proposeComplaintResolution: async (tx, input) =>
      complaintCommandResponse(await proposeResolution.handle(tx, input)),
    resolveComplaint: async (tx, input) =>
      complaintCommandResponse(await resolveComplaint.handle(tx, input)),
    closeComplaint: async (tx, input) =>
      complaintCommandResponse(await closeComplaint.handle(tx, input)),
    openClaim: async (tx, input) => claimCommandResponse(await openClaim.handle(tx, input)),
    recordClaimEvidence: async (tx, input) =>
      recordedClaimEvidenceResponse(await recordClaimEvidence.handle(tx, input)),
    submitClaimForReview: async (tx, input) =>
      claimCommandResponse(await submitClaimForReview.handle(tx, input)),
    decideClaim: async (tx, input) => claimCommandResponse(await decideClaim.handle(tx, input)),
    startClaimRemediation: async (tx, input) =>
      claimCommandResponse(await startClaimRemediation.handle(tx, input)),
    closeClaim: async (tx, input) => claimCommandResponse(await closeClaim.handle(tx, input)),
    withdrawClaim: async (tx, input) => claimCommandResponse(await withdrawClaim.handle(tx, input)),
  };
  const queries: TrustRiskQueries = {
    listPolicies: () =>
      database.transaction(async (tx) => policyListResponse(await listPolicies.handle(tx, {}))),
    getPolicyVersion: (versionId) =>
      database.transaction(async (tx) =>
        policyVersionDetailResponse(await getPolicyVersion.handle(tx, { versionId })),
      ),
    getPolicyDecision: (decisionId) =>
      database.transaction(async (tx) =>
        policyDecisionResponse(await getPolicyDecision.handle(tx, { decisionId })),
      ),
    // D10: the administrator's read of a subject's holds is audited in the read's own transaction,
    // with the subject reference (internal identifiers) and the answer's shape, never a reason
    getRetentionHolds: (query) =>
      database.transaction(async (tx) => {
        const result = await getRetentionHolds.handle(tx, { subject: query.subject });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: RETENTION_HOLD_READ_AUDIT_ACTION,
          resource: { type: query.subject.type, id: query.subject.id },
          after: { held: result.held, count: result.holds.length },
        });
        return retentionHoldListResponse(result);
      }),
    // D-10: the reviewer's read of the queue is audited in the read's own transaction, with the
    // size of the answer only, never a subject or a finding
    listRiskQueue: (query) =>
      database.transaction(async (tx) => {
        const result = await listRiskQueue.handle(tx, {});
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: RISK_FINDING_READ.key,
          resource: { type: 'risk_queue', id: 'risk-findings' },
          after: { count: result.findings.length, truncated: result.truncated },
        });
        return riskQueueResponse(result);
      }),
    // D-11: the staff read of one subject's blocks is audited in the read's own transaction, with
    // the subject reference and the size of the answer only, never a reason code
    getEligibilityBlocks: (query) =>
      database.transaction(async (tx) => {
        const result = await getEligibilityBlocks.handle(tx, { subject: query.subject });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: ELIGIBILITY_BLOCK_READ.key,
          resource: { type: query.subject.type, id: query.subject.id },
          after: { count: result.blocks.length },
        });
        return eligibilityBlocksResponse(result);
      }),
    // D-13: the staff read of one subject's overrides is audited in the read's own transaction, with
    // the subject reference and the size of the answer only; the reason text is never returned
    getOverrideHistory: (query) =>
      database.transaction(async (tx) => {
        const result = await getOverrideHistory.handle(tx, { subject: query.subject });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: MANUAL_OVERRIDE_READ.key,
          resource: { type: query.subject.type, id: query.subject.id },
          after: { count: result.overrides.length },
        });
        return overrideHistoryResponse(result);
      }),
    getEligibilityBlockSubject: (blockId) =>
      database.transaction((tx) => getEligibilityBlockSubject.handle(tx, { blockId })),
    // FIX-RISK-007 D-9: the staff read of one incident is audited in the read's own transaction,
    // with the incident reference only, never its reason code
    getIncident: (query) =>
      database.transaction(async (tx) => {
        const result = await getIncident.handle(tx, { incidentId: query.incidentId });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: INCIDENT_READ.key,
          resource: { type: 'incident', id: result.id },
          after: { count: 1 },
        });
        return incidentResponse(result);
      }),
    // D-9: the staff read of one work order's incidents is audited with the size of the answer only
    listIncidents: (query) =>
      database.transaction(async (tx) => {
        const result = await listIncidents.handle(tx, { workOrderId: query.workOrderId });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: INCIDENT_READ.key,
          resource: { type: 'work_order', id: query.workOrderId.toLowerCase() },
          after: { count: result.incidents.length, truncated: result.truncated },
        });
        return incidentListResponse(result);
      }),
    // FIX-RISK-008 D-12: the staff read of one complaint is audited in the read's own transaction,
    // with the complaint reference only, never its category code
    getComplaint: (query) =>
      database.transaction(async (tx) => {
        const result = await getComplaint.handle(tx, { complaintId: query.complaintId });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: COMPLAINT_READ.key,
          resource: { type: 'complaint', id: result.id },
          after: { count: 1 },
        });
        return complaintResponse(result);
      }),
    // D-12: the staff read of one work order's complaints is audited with the size of the answer only
    listComplaints: (query) =>
      database.transaction(async (tx) => {
        const result = await listComplaints.handle(tx, { workOrderId: query.workOrderId });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: COMPLAINT_READ.key,
          resource: { type: 'work_order', id: query.workOrderId.toLowerCase() },
          after: { count: result.complaints.length, truncated: result.truncated },
        });
        return complaintListResponse(result);
      }),
    // FIX-RISK-009 D-9: the staff read of one claim is audited in the read's own transaction, with
    // the claim reference and the number of evidence references only
    getClaim: (query) =>
      database.transaction(async (tx) => {
        const result = await getClaim.handle(tx, { claimId: query.claimId });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: CLAIM_READ.key,
          resource: { type: 'claim', id: result.claim.id },
          after: { count: 1, evidenceCount: result.evidence.length },
        });
        return claimDetailResponse(result);
      }),
    // D-9: the staff read of one work order's claims, or of one state's queue, audited with the
    // size of the answer only
    listClaims: (query) =>
      database.transaction(async (tx) => {
        const result = await listClaims.handle(tx, query.filter);
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: CLAIM_READ.key,
          resource:
            query.filter.workOrderId === undefined
              ? { type: 'claim_queue', id: query.filter.status.toLowerCase() }
              : { type: 'work_order', id: query.filter.workOrderId.toLowerCase() },
          after: { count: result.claims.length, truncated: result.truncated },
        });
        return claimListResponse(result);
      }),
    // FIX-RISK-011 D-9 (section 18): the staff read of one work order's fraud signals is audited in
    // the read's own transaction, with the work order reference and the size of the answer only
    getFraudSignals: (query) =>
      database.transaction(async (tx) => {
        const result = await getFraudSignals.handle(tx, { workOrderId: query.workOrderId });
        await audit(tx, {
          actor: { type: 'user', id: query.actor.id },
          action: FRAUD_SIGNAL_READ.key,
          resource: { type: 'work_order', id: query.workOrderId.toLowerCase() },
          after: { count: result.signals.length, truncated: result.truncated },
        });
        return fraudSignalListResponse(result);
      }),
    // FIX-RISK-014 D-7: a catalogue read, unaudited like listPolicies and getPolicyVersion; a name
    // neither declared in code nor registered is POLICY_NOT_DECLARED (a declared policy with no
    // version yet has no definition row, so it answers an empty list)
    listPolicyVersions: (policyName) =>
      database.transaction(async (tx) => {
        const result = await listPolicyVersions.handle(tx, { policyName });
        if (result.versions.length === 0 && !options.declared.has(policyName)) {
          throw new AppError(POLICY_NOT_DECLARED);
        }
        return policyVersionListResponse(result);
      }),
    // D-8 (PE-22): the evaluation without persistence; no audit row, the transaction only reads
    previewPolicy: (request) =>
      database.transaction(async (tx) =>
        policyPreviewResponse(
          await preview.handle(tx, {
            policyName: request.policyName,
            subject: request.subject,
            scope: request.scope,
            context: request.context,
          }),
        ),
      ),
  };
  const observations: TrustRiskObservations = {
    retiredByCommand: () => {
      countRetired(telemetry, 'command');
    },
  };
  return Object.freeze({
    commands: Object.freeze(commands),
    queries: Object.freeze(queries),
    requests: TRUST_RISK_REQUESTS,
    observations: Object.freeze(observations),
    permissions: TRUST_RISK_PERMISSIONS,
  });
}

/** Every operation the entry exposes with its permission, for a route module's declarations. */
export const TRUST_RISK_OPERATION_PERMISSIONS = Object.freeze({
  listPolicies: POLICY_VERSION_READ,
  createPolicyVersion: POLICY_VERSION_CREATE,
  getPolicyVersion: POLICY_VERSION_READ,
  validatePolicyVersion: POLICY_VERSION_VALIDATE,
  approvePolicyVersion: POLICY_VERSION_APPROVE,
  activatePolicyVersion: POLICY_VERSION_ACTIVATE,
  retirePolicyVersion: POLICY_VERSION_RETIRE,
  getPolicyDecision: POLICY_DECISION_READ,
  placeRetentionHold: RETENTION_HOLD_PLACE,
  releaseRetentionHold: RETENTION_HOLD_RELEASE,
  getRetentionHolds: RETENTION_HOLD_READ,
  listRiskQueue: RISK_FINDING_READ,
  recordRiskFinding: RISK_FINDING_RECORD,
  createEligibilityBlock: ELIGIBILITY_BLOCK_CREATE,
  clearEligibilityBlock: ELIGIBILITY_BLOCK_CLEAR,
  getEligibilityBlocks: ELIGIBILITY_BLOCK_READ,
  createManualOverride: MANUAL_OVERRIDE_CREATE,
  getOverrideHistory: MANUAL_OVERRIDE_READ,
  openIncident: INCIDENT_OPEN,
  getIncident: INCIDENT_READ,
  listIncidents: INCIDENT_READ,
  openComplaint: COMPLAINT_OPEN,
  triageComplaint: COMPLAINT_ADVANCE,
  startComplaintInvestigation: COMPLAINT_ADVANCE,
  proposeComplaintResolution: COMPLAINT_ADVANCE,
  resolveComplaint: COMPLAINT_ADVANCE,
  closeComplaint: COMPLAINT_ADVANCE,
  getComplaint: COMPLAINT_READ,
  listComplaints: COMPLAINT_READ,
  openClaim: CLAIM_OPEN,
  recordClaimEvidence: CLAIM_PROGRESS,
  submitClaimForReview: CLAIM_PROGRESS,
  decideClaim: CLAIM_DECIDE,
  startClaimRemediation: CLAIM_PROGRESS,
  closeClaim: CLAIM_PROGRESS,
  withdrawClaim: CLAIM_PROGRESS,
  getClaim: CLAIM_READ,
  listClaims: CLAIM_READ,
  // FIX-RISK-011 D-9
  getFraudSignals: FRAUD_SIGNAL_READ,
  // FIX-RISK-014 D-7, D-9
  listPolicyVersions: POLICY_VERSION_READ,
  previewPolicy: POLICY_PREVIEW,
} as const);

export interface TrustRiskWorkerOptions {
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The worker's one outbox: the consumers' `RISK_FINDING_CREATED` and `ELIGIBILITY_BLOCK_CREATED`. Required. */
  readonly outbox: Outbox;
  /** Test-only: a fixed command clock. */
  readonly clock?: () => Date;
  /** Test-only: a system-actor registry replacing `SYSTEM_ACTORS`. */
  readonly systemActors?: TestSystemActors;
  /** Test-only: an audit writer wrapping `recordAuditEvent`. */
  readonly audit?: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
}

/** What `fixora-worker` runs for Trust & Risk (FIX-RISK-006 D-7, FIX-RISK-010 D-8). */
export interface TrustRiskWorker {
  /**
   * `trust-risk.safety-escalated`, `trust-risk.credential-expired` and the three Commerce payment
   * consumers of FIX-RISK-011 (`trust-risk.payment-authorization-failed`,
   * `trust-risk.payment-capture-failed`, `trust-risk.payment-captured`).
   */
  readonly consumers: readonly EventConsumer[];
}

/**
 * The Trust & Risk side of `fixora-worker` (FIX-RISK-006 D-7): its event consumer over one
 * `RecordRiskFinding`. Imported only by the worker's bootstrap (`ARCH_DOMAIN_APPLICATION_IMPORT`).
 * A missing dependency is a `TypeError` at construction, so the worker fails at start-up rather
 * than at the first event.
 */
export function createTrustRiskWorker(options: TrustRiskWorkerOptions): TrustRiskWorker {
  const owner = 'createTrustRiskWorker';
  if (!isRecord(options)) throw new TypeError(`${owner}: options must be an object`);
  const outbox = outboxOf(options, owner);
  const record = createRecordRiskFinding({
    logger: options.logger,
    telemetry: options.telemetry,
    outbox,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
  });
  const createBlock = createCreateEligibilityBlock({
    logger: options.logger,
    telemetry: options.telemetry,
    outbox,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
  });
  // FIX-RISK-011 D-3, D-6: RiskSignalEvaluation, run by the three payment consumers
  const evaluation = createRiskSignalEvaluation({
    logger: options.logger,
    telemetry: options.telemetry,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
  });
  return Object.freeze({
    consumers: Object.freeze([
      createSafetyEscalatedConsumer(record, options.systemActors?.registry),
      createCredentialExpiredConsumer(createBlock, options.systemActors?.registry),
      ...createFraudSignalConsumers(evaluation),
    ]),
  });
}

// FIX-RISK-009 D-12: `ClaimSLAMonitor`, a report-only job the worker's scheduler runs (no target,
// writes nothing; OD-W6-16).
export {
  CLAIM_SLA_MONITOR_JOB_NAME,
  CLAIM_SLA_MONITOR_SETTINGS,
  CLAIM_SLA_REPORT_MESSAGE,
  type ClaimSlaMonitorDeps,
  createClaimSlaMonitorJob,
} from '../application/commands/claim-sla-monitor.js';

// FIX-DIAG-008 (ADR-0017 phase 2): the Trust & Risk deletion consumer and sweep. Composable units,
// not added to `createTrustRiskWorker`. FIX-PROD-005: `fixora-worker` composes the identity consumer
// and the sweep job behind a switch that is off; the Diagnosis and Home consumers are composed by no
// deployable. See the README ("Deletion veto and clearance").
export {
  DELETION_REQUESTED_CONSUMER,
  DELETION_SWEEP_ACTOR_KEY,
  HOME_DELETION_REQUESTED_CONSUMER,
  IDENTITY_DELETION_REQUESTED_CONSUMER,
  type DeletionDeps,
  type DeletionSweepSummary,
  type VetoWindow,
  createDeletionRequestedConsumer,
  createHomeDeletionRequestedConsumer,
  createIdentityDeletionRequestedConsumer,
  readVetoWindow,
  recordDeletionRequest,
  runDeletionSweep,
} from '../application/commands/deletion-protocol.js';
export {
  DELETION_SWEEP_JOB_NAME,
  DELETION_SWEEP_REPORT_MESSAGE,
  DELETION_SWEEP_SETTINGS,
  type DeletionSweepJobDeps,
  createDeletionSweepJob,
} from '../application/commands/deletion-sweep-job.js';
