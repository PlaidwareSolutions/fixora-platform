import type { JsonObject, JsonValue } from '@fixora/shared-types';

import type { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import type { PolicyVersionDto, RetentionHoldDto } from '../commands/command-support.js';
import type {
  CreateManualOverrideResult,
  ManualOverrideDto,
} from '../commands/create-manual-override.js';
import type {
  ClaimDto,
  ClaimEvidenceDto,
  ClaimEvidenceResult,
  ClaimResult,
  ClaimStepDto,
} from '../commands/claim-commands.js';
import type { IncidentDto, OpenIncidentResult } from '../commands/open-incident.js';
import type { ComplaintDto } from '../commands/open-complaint.js';
import type { RetiredPolicyVersionDto } from '../commands/retire-policy-version.js';
import type { PolicyVersionDetailDto } from './get-policy-version.js';
import type { PolicyDecisionDto } from './get-policy-decision.js';
import type { RetentionHoldsResult } from './get-retention-holds.js';
import type { EligibilityBlocksResult } from './get-eligibility-blocks.js';
import type { OverrideHistoryResult } from './get-override-history.js';
import type { ClaimDetail } from './get-claim.js';
import type { ClaimListResult } from './list-claims.js';
import type { IncidentListResult } from './list-incidents.js';
import type { FraudSignalListResult } from './get-fraud-signals.js';
import type { ComplaintListResult } from './list-complaints.js';
import type { RiskQueueResult } from './list-risk-queue.js';
import type { ListPoliciesResult } from './list-policies.js';
import type { ListPolicyVersionsResult } from './list-policy-versions.js';
import type { PolicyPreview } from './preview-policy.js';
import type { CreateEligibilityBlockResult } from '../commands/create-eligibility-block.js';

/**
 * The response bodies of the Trust & Risk authoring routes (FIX-RISK-005 decisions D1 and D13):
 * the FIX-RISK-002 DTOs in the snake_case field names of the API contract (API & Contract
 * Specification section 6; `contracts/api/openapi.yaml`), never a persistence row. A parameter
 * name inside `values` is the policy's own declared name and is kept as declared; a scope's
 * geography uses the contract's field names (`service_region`).
 */

export interface PolicyVersionResponse {
  readonly policy_version_id: string;
  readonly policy_name: string;
  readonly policy_version: string;
  readonly state: string;
  readonly version: number;
  readonly effective_from: string | null;
  readonly effective_to: string | null;
}

export interface RetiredPolicyVersionResponse extends PolicyVersionResponse {
  readonly operation: 'retire' | 'abandon';
}

export interface ScopeResponse {
  readonly geography: {
    readonly country?: string;
    readonly state?: string;
    readonly market?: string;
    readonly service_region?: string;
  };
  /** The one trade the version is for; absent: every trade. */
  readonly trade?: string;
}

export interface PolicyVersionDetailResponse extends PolicyVersionResponse {
  readonly scope: ScopeResponse;
  readonly values: JsonObject;
  readonly created_at: string;
  readonly approved_at: string | null;
  readonly state_changed_at: string;
  readonly activated_at: string | null;
  readonly retired_at: string | null;
}

export interface PolicyListResponse {
  readonly policies: readonly {
    readonly name: string;
    readonly owner: string;
    readonly declared: boolean;
    readonly registered: boolean;
    readonly active_versions: readonly string[];
    readonly parameters: Readonly<Record<string, string>> | null;
    readonly trade_scopes: boolean;
  }[];
}

export interface PolicyDecisionResponse {
  readonly decision_id: string;
  readonly operation_id: string;
  readonly policy_name: string;
  readonly policy_version: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly inputs: { readonly scope: JsonObject; readonly context: JsonValue };
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reason_codes: readonly string[];
  readonly evaluated_at: string;
  readonly service_version: string;
  readonly request_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
  readonly recorded_at: string;
}

export interface RetentionHoldResponse {
  readonly hold_id: string;
  readonly kind: 'legal' | 'claim';
  readonly state: string;
  readonly version: number;
  readonly placed_at: string;
}

export interface RetentionHoldListResponse {
  readonly held: boolean;
  readonly holds: readonly {
    readonly hold_id: string;
    readonly kind: 'legal' | 'claim';
    readonly placed_at: string;
    readonly version: number;
  }[];
}

export interface RiskFindingResponse {
  readonly finding_id: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly kind: string;
  readonly severity: string;
  readonly policy_version_id: string | null;
  readonly status: string;
  readonly source_event_id: string | null;
  readonly version: number;
  readonly created_at: string;
}

export interface RiskQueueResponse {
  readonly findings: readonly RiskFindingResponse[];
  readonly truncated: boolean;
}

export function riskQueueResponse(result: RiskQueueResult): RiskQueueResponse {
  return Object.freeze({
    findings: Object.freeze(
      result.findings.map((finding) =>
        Object.freeze({
          finding_id: finding.id,
          subject: Object.freeze({ type: finding.subject.type, id: finding.subject.id }),
          kind: finding.kind,
          severity: finding.severity,
          policy_version_id: finding.policyVersionId,
          status: finding.status,
          source_event_id: finding.sourceEventId,
          version: finding.version,
          created_at: finding.createdAt,
        }),
      ),
    ),
    truncated: result.truncated,
  });
}

export function policyVersionResponse(dto: PolicyVersionDto): PolicyVersionResponse {
  return Object.freeze({
    policy_version_id: dto.id,
    policy_name: dto.policyName,
    policy_version: dto.policyVersion,
    state: dto.state,
    version: dto.version,
    effective_from: dto.effectiveFrom,
    effective_to: dto.effectiveTo,
  });
}

export function retiredPolicyVersionResponse(
  dto: RetiredPolicyVersionDto,
): RetiredPolicyVersionResponse {
  return Object.freeze({ ...policyVersionResponse(dto), operation: dto.operation });
}

function scopeResponse(scope: PolicyScope): ScopeResponse {
  const { country, state, market, serviceRegion } = scope.geography;
  return Object.freeze({
    geography: Object.freeze({
      ...(country === undefined ? {} : { country }),
      ...(state === undefined ? {} : { state }),
      ...(market === undefined ? {} : { market }),
      ...(serviceRegion === undefined ? {} : { service_region: serviceRegion }),
    }),
    ...(scope.trade === undefined ? {} : { trade: scope.trade }),
  });
}

export function policyVersionDetailResponse(
  dto: PolicyVersionDetailDto,
): PolicyVersionDetailResponse {
  return Object.freeze({
    ...policyVersionResponse(dto),
    scope: scopeResponse(dto.scope),
    values: dto.values as unknown as JsonObject,
    created_at: dto.createdAt,
    approved_at: dto.approvedAt,
    state_changed_at: dto.stateChangedAt,
    activated_at: dto.activatedAt,
    retired_at: dto.retiredAt,
  });
}

export function policyListResponse(result: ListPoliciesResult): PolicyListResponse {
  return Object.freeze({
    policies: Object.freeze(
      result.policies.map((policy) =>
        Object.freeze({
          name: policy.name,
          owner: policy.owner,
          declared: policy.declared,
          registered: policy.registered,
          active_versions: policy.activeVersions,
          parameters: policy.parameters,
          trade_scopes: policy.tradeScopes,
        }),
      ),
    ),
  });
}

export function policyDecisionResponse(dto: PolicyDecisionDto): PolicyDecisionResponse {
  return Object.freeze({
    decision_id: dto.id,
    operation_id: dto.operationId,
    policy_name: dto.policyName,
    policy_version: dto.policyVersion,
    subject: dto.subject,
    inputs: dto.inputs,
    outcome: dto.outcome,
    reason_codes: dto.reasonCodes,
    evaluated_at: dto.evaluatedAt,
    service_version: dto.serviceVersion,
    request_id: dto.requestId,
    correlation_id: dto.correlationId,
    causation_id: dto.causationId,
    actor: dto.actor,
    recorded_at: dto.recordedAt,
  });
}

export function retentionHoldResponse(dto: RetentionHoldDto): RetentionHoldResponse {
  return Object.freeze({
    hold_id: dto.id,
    kind: dto.kind,
    state: dto.state,
    version: dto.version,
    placed_at: dto.placedAt,
  });
}

export function retentionHoldListResponse(result: RetentionHoldsResult): RetentionHoldListResponse {
  return Object.freeze({
    held: result.held,
    holds: Object.freeze(
      result.holds.map((hold) =>
        Object.freeze({
          hold_id: hold.id,
          kind: hold.kind,
          placed_at: hold.placedAt,
          version: hold.version,
        }),
      ),
    ),
  });
}

/** A block as the staff read returns it: closed codes, status, version and instants only. */
export interface EligibilityBlockResponse {
  readonly eligibility_block_id: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly reason_code: string;
  readonly status: string;
  readonly clear_reason_code: string | null;
  readonly cleared_at: string | null;
  readonly version: number;
  readonly created_at: string;
}

export interface EligibilityBlocksResponse {
  readonly blocks: readonly EligibilityBlockResponse[];
}

export function eligibilityBlocksResponse(
  result: EligibilityBlocksResult,
): EligibilityBlocksResponse {
  return Object.freeze({
    blocks: Object.freeze(
      result.blocks.map((block) =>
        Object.freeze({
          eligibility_block_id: block.id,
          subject: Object.freeze({ type: block.subject.type, id: block.subject.id }),
          reason_code: block.reasonCode,
          status: block.status,
          clear_reason_code: block.clearReasonCode,
          cleared_at: block.clearedAt,
          version: block.version,
          created_at: block.createdAt,
        }),
      ),
    ),
  });
}

/** The answer of `createEligibilityBlock` (FIX-RISK-014 D-2): the block as the staff read shows it. */
export function eligibilityBlockCreatedResponse(
  result: CreateEligibilityBlockResult,
): EligibilityBlockResponse {
  const block = result.block;
  return Object.freeze({
    eligibility_block_id: block.id,
    subject: Object.freeze({ type: block.subject.type, id: block.subject.id }),
    reason_code: block.reasonCode,
    status: block.status,
    clear_reason_code: block.clearReasonCode,
    cleared_at: block.clearedAt,
    version: block.version,
    created_at: block.createdAt,
  });
}

/** The answer of `listPolicyVersions` (FIX-RISK-014 D-7): every version of one policy, no values. */
export interface PolicyVersionListResponse {
  readonly policy_name: string;
  readonly versions: readonly {
    readonly policy_version_id: string;
    readonly policy_version: string;
    readonly state: string;
    readonly version: number;
    readonly scope: ScopeResponse;
    readonly effective_from: string | null;
    readonly effective_to: string | null;
    readonly state_changed_at: string;
    readonly activated_at: string | null;
    readonly retired_at: string | null;
  }[];
}

export function policyVersionListResponse(
  result: ListPolicyVersionsResult,
): PolicyVersionListResponse {
  return Object.freeze({
    policy_name: result.policyName,
    versions: Object.freeze(
      result.versions.map((version) =>
        Object.freeze({
          policy_version_id: version.id,
          policy_version: version.policyVersion,
          state: version.state,
          version: version.version,
          scope: scopeResponse(version.scope),
          effective_from: version.effectiveFrom,
          effective_to: version.effectiveTo,
          state_changed_at: version.stateChangedAt,
          activated_at: version.activatedAt,
          retired_at: version.retiredAt,
        }),
      ),
    ),
  });
}

/** The answer of `previewPolicy` (FIX-RISK-014 D-8): the evaluation, nothing recorded. */
export interface PolicyPreviewResponse {
  readonly policy_name: string;
  readonly policy_version: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reason_codes: readonly string[];
}

export function policyPreviewResponse(preview: PolicyPreview): PolicyPreviewResponse {
  return Object.freeze({
    policy_name: preview.policyName,
    policy_version: preview.policyVersion,
    outcome: preview.outcome,
    reason_codes: Object.freeze([...preview.reasonCodes]),
  });
}

/** An override as the route answers: ids, closed codes and instants only, never the reason text. */
export interface ManualOverrideResponse {
  readonly manual_override_id: string;
  readonly kind: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly eligibility_block_id: string | null;
  readonly clear_reason_code: string | null;
  readonly policy_name: string;
  readonly policy_version: string | null;
  readonly created_at: string;
}

export interface OverrideEligibilityBlockResponse {
  readonly override: ManualOverrideResponse;
  readonly block: EligibilityBlockResponse;
}

export function manualOverrideResponse(dto: ManualOverrideDto): ManualOverrideResponse {
  return Object.freeze({
    manual_override_id: dto.id,
    kind: dto.kind,
    subject: Object.freeze({ type: dto.subject.type, id: dto.subject.id }),
    eligibility_block_id: dto.blockId,
    clear_reason_code: dto.clearReasonCode,
    policy_name: dto.policyName,
    policy_version: dto.policyVersionLabel,
    created_at: dto.createdAt,
  });
}

export function overrideEligibilityBlockResponse(
  result: CreateManualOverrideResult,
): OverrideEligibilityBlockResponse {
  if (result.block === null) {
    throw new TypeError('overrideEligibilityBlockResponse: a clear override carries its block');
  }
  const block = result.block;
  return Object.freeze({
    override: manualOverrideResponse(result.override),
    block: Object.freeze({
      eligibility_block_id: block.id,
      subject: Object.freeze({ type: block.subject.type, id: block.subject.id }),
      reason_code: block.reasonCode,
      status: block.status,
      clear_reason_code: block.clearReasonCode,
      cleared_at: block.clearedAt,
      version: block.version,
      created_at: block.createdAt,
    }),
  });
}

/** One override of the history read: the closed summaries are kept, the reason text never. */
export interface OverrideHistoryResponse {
  readonly overrides: readonly (ManualOverrideResponse & {
    readonly actor_id: string;
    readonly signed_in_at: string;
    readonly before: JsonObject;
    readonly after: JsonObject;
  })[];
}

export function overrideHistoryResponse(result: OverrideHistoryResult): OverrideHistoryResponse {
  return Object.freeze({
    overrides: Object.freeze(
      result.overrides.map((entry) =>
        Object.freeze({
          ...manualOverrideResponse(entry),
          actor_id: entry.actorId,
          signed_in_at: entry.signedInAt,
          before: entry.before,
          after: entry.after,
        }),
      ),
    ),
  });
}

/** One incident (FIX-RISK-007 D-9): identifiers, the governed code, the list version and instants. */
export interface IncidentResponse {
  readonly incident_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly reason_code: string;
  readonly policy_version: string;
  readonly occurred_at: string;
  readonly status: string;
  readonly version: number;
  readonly opened_at: string;
}

export function incidentResponse(incident: IncidentDto): IncidentResponse {
  return Object.freeze({
    incident_id: incident.id,
    work_order_id: incident.workOrderId,
    service_request_id: incident.serviceRequestId,
    reason_code: incident.reasonCode,
    policy_version: incident.policyVersion,
    occurred_at: incident.occurredAt,
    status: incident.status,
    version: incident.version,
    opened_at: incident.openedAt,
  });
}

/** The answer of the open route: the incident only (a replay is the idempotency record's answer). */
export function openIncidentResponse(result: OpenIncidentResult): IncidentResponse {
  return incidentResponse(result.incident);
}

export interface IncidentListResponse {
  readonly incidents: readonly IncidentResponse[];
  readonly truncated: boolean;
}

export function incidentListResponse(result: IncidentListResult): IncidentListResponse {
  return Object.freeze({
    incidents: Object.freeze(result.incidents.map(incidentResponse)),
    truncated: result.truncated,
  });
}

/** One complaint (FIX-RISK-008 D-12): identifiers, the subject kind, the governed code and instants. */
export interface ComplaintResponse {
  readonly complaint_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly subject_kind: string;
  readonly category_code: string;
  readonly policy_version: string;
  readonly status: string;
  readonly version: number;
  readonly opened_at: string;
  readonly updated_at: string;
}

export function complaintResponse(complaint: ComplaintDto): ComplaintResponse {
  return Object.freeze({
    complaint_id: complaint.id,
    work_order_id: complaint.workOrderId,
    service_request_id: complaint.serviceRequestId,
    subject_kind: complaint.subjectKind,
    category_code: complaint.categoryCode,
    policy_version: complaint.policyVersion,
    status: complaint.status,
    version: complaint.version,
    opened_at: complaint.openedAt,
    updated_at: complaint.updatedAt,
  });
}

/** The answer of a complaint command: the complaint only (a replay is the idempotency record's answer). */
export function complaintCommandResponse(result: {
  readonly complaint: ComplaintDto;
}): ComplaintResponse {
  return complaintResponse(result.complaint);
}

export interface ComplaintListResponse {
  readonly complaints: readonly ComplaintResponse[];
  readonly truncated: boolean;
}

export function complaintListResponse(result: ComplaintListResult): ComplaintListResponse {
  return Object.freeze({
    complaints: Object.freeze(result.complaints.map(complaintResponse)),
    truncated: result.truncated,
  });
}

/** One claim (FIX-RISK-009 D-9): identifiers, the status, the governed outcome and its list version. */
export interface ClaimResponse {
  readonly claim_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly incident_id: string | null;
  readonly status: string;
  readonly outcome_code: string | null;
  readonly outcome_policy_version: string | null;
  readonly version: number;
  readonly opened_at: string;
  readonly updated_at: string;
}

export function claimResponse(claim: ClaimDto): ClaimResponse {
  return Object.freeze({
    claim_id: claim.id,
    work_order_id: claim.workOrderId,
    service_request_id: claim.serviceRequestId,
    incident_id: claim.incidentId,
    status: claim.status,
    outcome_code: claim.outcomeCode,
    outcome_policy_version: claim.outcomePolicyVersion,
    version: claim.version,
    opened_at: claim.openedAt,
    updated_at: claim.updatedAt,
  });
}

/** The answer of a claim command: the claim only (a replay is the idempotency record's answer). */
export function claimCommandResponse(result: ClaimResult): ClaimResponse {
  return claimResponse(result.claim);
}

export interface ClaimEvidenceResponse {
  readonly evidence_id: string;
  readonly kind: string;
  readonly reference_id: string;
  readonly recorded_at: string;
}

function claimEvidenceResponse(evidence: ClaimEvidenceDto): ClaimEvidenceResponse {
  return Object.freeze({
    evidence_id: evidence.id,
    kind: evidence.kind,
    reference_id: evidence.referenceId,
    recorded_at: evidence.recordedAt,
  });
}

/** The answer of the evidence route: the claim after the step and the reference recorded. */
export interface RecordedClaimEvidenceResponse {
  readonly claim: ClaimResponse;
  readonly evidence: ClaimEvidenceResponse;
}

export function recordedClaimEvidenceResponse(
  result: ClaimEvidenceResult,
): RecordedClaimEvidenceResponse {
  return Object.freeze({
    claim: claimResponse(result.claim),
    evidence: claimEvidenceResponse(result.evidence),
  });
}

export interface ClaimStepResponse {
  readonly from: string;
  readonly to: string;
  readonly at: string;
}

/** One claim with its evidence references and steps (GetClaim). */
export interface ClaimDetailResponse {
  readonly claim: ClaimResponse;
  readonly evidence: readonly ClaimEvidenceResponse[];
  readonly steps: readonly ClaimStepResponse[];
}

export function claimDetailResponse(detail: ClaimDetail): ClaimDetailResponse {
  return Object.freeze({
    claim: claimResponse(detail.claim),
    evidence: Object.freeze(detail.evidence.map(claimEvidenceResponse)),
    steps: Object.freeze(
      detail.steps.map((step: ClaimStepDto) =>
        Object.freeze({ from: step.from, to: step.to, at: step.at }),
      ),
    ),
  });
}

export interface ClaimListResponse {
  readonly claims: readonly ClaimResponse[];
  readonly truncated: boolean;
}

export function claimListResponse(result: ClaimListResult): ClaimListResponse {
  return Object.freeze({
    claims: Object.freeze(result.claims.map(claimResponse)),
    truncated: result.truncated,
  });
}

/** One fraud signal (FIX-RISK-011 D-9): identifiers, the closed kind and the detection instant. */
export interface FraudSignalResponse {
  readonly fraud_signal_id: string;
  readonly kind: string;
  readonly work_order_id: string;
  readonly payment_id: string;
  readonly source_event_id: string;
  readonly detected_at: string;
}

/** The fraud signals of one work order, newest first (FIX-RISK-011 D-9). */
export interface FraudSignalListResponse {
  readonly signals: readonly FraudSignalResponse[];
  readonly truncated: boolean;
}

export function fraudSignalListResponse(result: FraudSignalListResult): FraudSignalListResponse {
  return Object.freeze({
    signals: Object.freeze(
      result.signals.map((signal) =>
        Object.freeze({
          fraud_signal_id: signal.id,
          kind: signal.kind,
          work_order_id: signal.workOrderId,
          payment_id: signal.paymentId,
          source_event_id: signal.sourceEventId,
          detected_at: signal.detectedAt.toISOString(),
        }),
      ),
    ),
    truncated: result.truncated,
  });
}
