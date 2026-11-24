import type {
  CompletionEvidence,
  ScopeChange,
  ScopeVersion,
  TechnicianFinding,
  WorkOrder,
} from './model.js';
import type {
  EvidenceKind,
  EvidenceProcessingStatus,
  FindingSourceType,
  ScopeChangeStatus,
  WorkOrderState,
} from '../value-objects/vocabulary.js';

/**
 * The DTOs of `contracts/public.ts` (FIX-SVC-001; specification section 8: purpose-built, never
 * persistence entities). No assignment, technician, user or actor id, no bucket or object key of
 * an evidence object (RESTRICTED: a client reads through a signed link, never the key), and
 * nothing that names a price (OD-W5-04). Which DTO each query returns is FIX-SVC-002's.
 */

export interface WorkOrderDto {
  readonly id: string;
  readonly service_request_id: string;
  readonly state: WorkOrderState;
  readonly state_changed_at: string;
  readonly version: number;
}

export interface TechnicianFindingDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly source_type: FindingSourceType;
  readonly description: string;
  readonly observed_at: string;
  readonly supersedes_finding_id: string | null;
  readonly recorded_at: string;
}

export interface ScopeVersionDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly version_number: number;
  readonly based_on_scope_version_id: string | null;
  readonly work_description: string;
  readonly created_at: string;
}

export interface ScopeChangeDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly base_scope_version_id: string;
  readonly proposed_scope_version_id: string;
  readonly status: ScopeChangeStatus;
  readonly requested_at: string;
  readonly decided_at: string | null;
  readonly version: number;
}

export interface CompletionEvidenceDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly evidence_kind: EvidenceKind;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly processing_status: EvidenceProcessingStatus;
  readonly uploaded_at: string | null;
  readonly version: number;
}

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

export const toWorkOrderDto = (value: WorkOrder): WorkOrderDto =>
  Object.freeze({
    id: value.id,
    service_request_id: value.serviceRequestId,
    state: value.state,
    state_changed_at: value.stateChangedAt.toISOString(),
    version: value.version,
  });

export const toTechnicianFindingDto = (value: TechnicianFinding): TechnicianFindingDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    source_type: value.sourceType,
    description: value.description,
    observed_at: value.observedAt.toISOString(),
    supersedes_finding_id: value.supersedesFindingId,
    recorded_at: value.createdAt.toISOString(),
  });

export const toScopeVersionDto = (value: ScopeVersion): ScopeVersionDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    version_number: value.versionNumber,
    based_on_scope_version_id: value.basedOnScopeVersionId,
    work_description: value.workDescription,
    created_at: value.createdAt.toISOString(),
  });

export const toScopeChangeDto = (value: ScopeChange): ScopeChangeDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    base_scope_version_id: value.baseScopeVersionId,
    proposed_scope_version_id: value.proposedScopeVersionId,
    status: value.status,
    requested_at: value.requestedAt.toISOString(),
    decided_at: iso(value.decidedAt),
    version: value.version,
  });

export const toCompletionEvidenceDto = (value: CompletionEvidence): CompletionEvidenceDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    evidence_kind: value.evidenceKind,
    content_type: value.contentType,
    size_bytes: value.sizeBytes,
    processing_status: value.processingStatus,
    uploaded_at: iso(value.uploadedAt),
    version: value.version,
  });
