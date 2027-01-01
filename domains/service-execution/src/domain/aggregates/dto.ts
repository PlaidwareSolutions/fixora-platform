import type { MoneyWire } from '@fixora/money';

import type {
  CompletionEvidence,
  InstalledPart,
  RejectionPathChoice,
  ScopeChange,
  ScopeVersion,
  ServiceOutcome,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from './model.js';
import type {
  EvidenceKind,
  EvidenceProcessingStatus,
  FindingSourceType,
  RejectionPath,
  ScopeChangeStatus,
  WorkOrderState,
  WorkStart,
} from '../value-objects/vocabulary.js';
import { type ScopePriceWire, scopePriceToWire } from '../value-objects/price.js';

/**
 * The DTOs of `contracts/public.ts` (FIX-SVC-001; specification section 8: purpose-built, never
 * persistence entities). No assignment, technician, user or actor id, no bucket or object key of
 * an evidence object (RESTRICTED: a client reads through a signed link, never the key), and
 * nothing that names a price (OD-W5-04) except the technician-confirmed price of a scope version
 * (FIX-SVC-006, OD-W6-04 option A: lifted for technician-confirmed prices only, never for the AI
 * estimate), as the ADR-0018 M-7 wire objects. Which DTO each query returns is FIX-SVC-002's.
 */

export interface WorkOrderDto {
  readonly id: string;
  readonly service_request_id: string;
  readonly state: WorkOrderState;
  readonly state_changed_at: string;
  readonly version: number;
}

/** What only the homeowner's list adds: whether work was ever started, kept also once it is cancelled. */
export interface HomeownerWorkOrderDto extends WorkOrderDto {
  readonly work_start: WorkStart;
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

/** FIX-SVC-006 D-7: the price of a scope version, each amount the M-7 object; never formatted. */
export type ScopePriceDto = ScopePriceWire;

export interface ScopeVersionDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly version_number: number;
  readonly based_on_scope_version_id: string | null;
  readonly work_description: string;
  readonly created_at: string;
  /** Null for a version recorded without a price. */
  readonly price: ScopePriceDto | null;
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

export const toHomeownerWorkOrderDto = (value: WorkOrder): HomeownerWorkOrderDto =>
  Object.freeze({ ...toWorkOrderDto(value), work_start: value.workStart });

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
    price: value.price === null ? null : scopePriceToWire(value.price),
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

// FIX-SVC-002: the DTOs of the remaining child records and of the queries ---------------------------

export interface WorkTaskDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly scope_version_id: string;
  readonly description: string;
  readonly completed_at: string;
}

export interface InstalledPartDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly work_task_id: string | null;
  readonly description: string;
  readonly manufacturer: string | null;
  readonly model_number: string | null;
  readonly serial_number: string | null;
  /** FIX-SVC-008 D-1: the Home equipment item the part was fitted to, or `null`. */
  readonly equipment_id: string | null;
  readonly quantity: number;
  readonly installed_at: string;
  readonly supersedes_installed_part_id: string | null;
}

export interface ServiceOutcomeDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly outcome_code: string;
  readonly summary: string | null;
  readonly recorded_at: string;
  readonly supersedes_outcome_id: string | null;
}

export const toWorkTaskDto = (value: WorkTask): WorkTaskDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    scope_version_id: value.scopeVersionId,
    description: value.description,
    completed_at: value.completedAt.toISOString(),
  });

export const toInstalledPartDto = (value: InstalledPart): InstalledPartDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    work_task_id: value.workTaskId,
    description: value.description,
    manufacturer: value.manufacturer,
    model_number: value.modelNumber,
    serial_number: value.serialNumber,
    equipment_id: value.equipmentId,
    quantity: value.quantity,
    installed_at: value.installedAt.toISOString(),
    supersedes_installed_part_id: value.supersedesInstalledPartId,
  });

export const toServiceOutcomeDto = (value: ServiceOutcome): ServiceOutcomeDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    outcome_code: value.outcomeCode,
    summary: value.summary,
    recorded_at: value.recordedAt.toISOString(),
    supersedes_outcome_id: value.supersedesOutcomeId,
  });

/** `GetCurrentScope`: the current authorised version, and the pending proposal if one waits. */
export interface CurrentScopeDto {
  readonly work_order_id: string;
  readonly work_order_state: WorkOrderState;
  readonly current: ScopeVersionDto | null;
  readonly pending_change: ScopeChangeDto | null;
  /**
   * FIX-TECH-008 D-3: what `ConfirmScope` (with no price) and `StartWork` accept now, read in the
   * same transaction as the scope and computed by the commands' own steps (`scopeCommandOptions`).
   * The version is the one both commands compare; both flags are true only for the work order's
   * technician (false for every other viewer); the commands' answers stay final.
   */
  readonly work_order_version: number;
  readonly can_confirm_scope: boolean;
  readonly can_start_work: boolean;
  /**
   * FIX-TECH-009 D-3: what `RequestScopeChange` (with no price) and `RecordRejectionPathChoice`
   * accept now, computed by the commands' own steps (`scopeChangeOptions`), and the path recorded
   * after the latest rejection with whether a person confirmed it (OD-W5-06 option A). True or set
   * only for the work order's technician: false and null for every other viewer.
   */
  readonly can_request_scope_change: boolean;
  readonly can_record_rejection_path: boolean;
  readonly rejection_path: RejectionPathChoiceDto | null;
  /**
   * FIX-TECH-021 D-4: what `ConfirmScope` and `RequestScopeChange` accept now WITH a valid price
   * (the operations `confirmScopeV2` and `requestScopeChangeV2`), computed by the same steps with a
   * would-be price. Since FIX-TECH-021 D-1 every version carries a price, so `can_confirm_scope`
   * and `can_request_scope_change` (no price) are always false. Technician viewer only.
   */
  readonly can_confirm_scope_with_price: boolean;
  readonly can_request_scope_change_with_price: boolean;
}

/** `GetScopeHistory`: every version and change, oldest first, and which version is current. */
export interface ScopeHistoryDto {
  readonly work_order_id: string;
  readonly current_scope_version_id: string | null;
  readonly versions: readonly ScopeVersionDto[];
  readonly changes: readonly ScopeChangeDto[];
}

/**
 * `GetInstalledParts` (FIX-TECH-011 D-3): every installed part of a work order, superseded ones
 * included, in the repository's order (installed time, then id), and what `RecordInstalledPart`
 * accepts now, read in the same transaction and computed by the command's own rule
 * (`installedPartWriteOptions`). No price (OD-W5-04). Technician only.
 */
export interface InstalledPartsDto {
  readonly work_order_id: string;
  readonly parts: readonly InstalledPartDto[];
  readonly work_order_version: number;
  readonly can_record_part: boolean;
  readonly correctable_part_ids: readonly string[];
}

/**
 * `GetWorkTasks` (FIX-TECH-022 D-3): every work task of a work order in the repository's order, and
 * what `RecordWorkTask` accepts now, read in the same transaction and computed by the command's own
 * rule (`workTaskWriteOptions`): `scope_version_id` is the version a task is recorded under now, null
 * exactly when `can_record_task` is false. No price (OD-W5-04). Technician only.
 */
export interface WorkTasksDto {
  readonly work_order_id: string;
  readonly tasks: readonly WorkTaskDto[];
  readonly work_order_version: number;
  readonly can_record_task: boolean;
  readonly scope_version_id: string | null;
}

export interface TechnicianFindingsDto {
  readonly work_order_id: string;
  readonly findings: readonly TechnicianFindingDto[];
  /**
   * FIX-TECH-007 D-3: what `RecordTechnicianFinding` accepts now, read in the same transaction as the
   * findings and computed by the command's own rules (`findingWriteOptions`). The version is the one
   * the command compares; `can_record_finding` is true only for the work order's technician while
   * the state rule accepts a finding; `correctable_finding_ids` are the findings a correction may
   * name (empty when no finding may be recorded).
   */
  readonly work_order_version: number;
  readonly can_record_finding: boolean;
  readonly correctable_finding_ids: readonly string[];
  /**
   * FIX-TECH-007 (lead ruling, G-TECH-007-1): true only for the work order's technician while
   * `AcceptWorkOrder` would accept it now (and so begin the technician's review), by the command's
   * own steps (`mayAcceptWorkOrder`).
   */
  readonly can_accept_work_order: boolean;
}

/** The configured evidence limits (OD-SVC-001-01), as the environment sets them. */
export interface EvidenceLimitsDto {
  readonly allowed_content_types: readonly string[];
  readonly max_size_bytes: number;
}

export interface CompletionEvidenceListDto {
  readonly work_order_id: string;
  readonly evidence: readonly CompletionEvidenceDto[];
  /**
   * FIX-TECH-010 D-3: true only for the work order's technician while the evidence commands' state
   * rule accepts a photo (`evidenceWriteOptions`, which runs `prepareEvidence`), read in the same
   * transaction; the commands' answers stay final.
   */
  readonly can_add_evidence: boolean;
  /**
   * FIX-TECH-010 D-3 (review m1): the limits the upload request checks, or null while the
   * environment sets none or composes no object store (no upload link can then be issued).
   */
  readonly evidence_limits: EvidenceLimitsDto | null;
  /**
   * FIX-TECH-012 D-3: true exactly when `completion_check.status` is `READY`: `CompleteWork`'s own
   * steps, in its order, accept a completion now (the policy previewed, nothing recorded). The
   * command's answer stays final.
   */
  readonly can_complete_work: boolean;
  /**
   * FIX-TECH-012 D-3: the work-order version this statement was computed for, read in the same
   * transaction (the `expected_version` `CompleteWork` compares).
   */
  readonly work_order_version: number;
  /** FIX-TECH-012 D-3: what `CompleteWork` would answer now, and what completion needs. */
  readonly completion_check: CompletionCheckDto;
}

/**
 * FIX-TECH-012 D-3: the completion statement. Each status is the answer of one step of
 * `CompleteWork`: `NOT_NOW` the state rule (`SERVICE_INVALID_STATE_TRANSITION`),
 * `CONDITIONS_UNCONFIGURED` and `CONDITIONS_NOT_MET` the completion conditions (OD-W5-08),
 * `UNAVAILABLE` a port that could not answer (`SERVICE_PORT_UNAVAILABLE`), `READY` none refuses.
 */
export interface CompletionCheckDto {
  readonly status: CompletionCheckStatus;
  /** The kinds short of their minimum, in the vocabulary's order (empty unless `CONDITIONS_NOT_MET`). */
  readonly missing_kinds: readonly string[];
  /** The governed minimums of the active version, with the verified evidence Fixora holds per kind. */
  readonly required_evidence: readonly CompletionRequirementDto[];
}

export type CompletionCheckStatus =
  'READY' | 'NOT_NOW' | 'CONDITIONS_UNCONFIGURED' | 'CONDITIONS_NOT_MET' | 'UNAVAILABLE';

export interface CompletionRequirementDto {
  readonly evidence_kind: string;
  readonly minimum: number;
  readonly verified_count: number;
}

/**
 * `GetServiceOutcome`: the outcome nothing supersedes, or null while none is recorded. FIX-HO-014
 * Part 2: the work order's version (the `expected_version` a sign-off sends back) and whether the
 * caller may sign off now (the household's creator only; false for every other viewer). FIX-HO-014
 * hand-off H-8: whether the caller may report a problem now (`RecordCustomerConcern`'s own steps;
 * the household's creator only, in `COMPLETED` and `CUSTOMER_REVIEW`; false for every other viewer).
 */
export interface ServiceOutcomeViewDto {
  readonly work_order_id: string;
  readonly outcome: ServiceOutcomeDto | null;
  readonly work_order_version: number;
  readonly can_sign_off: boolean;
  readonly can_report_problem: boolean;
}

/**
 * `GetCustomerApprovalStatus`: what the homeowner is asked to decide (OD-W5-05): the pending
 * change with the base and proposed work descriptions and the version to send back (invariant 4),
 * or the latest decision. No amount (OD-W5-04).
 */
export interface CustomerApprovalStatusDto {
  readonly work_order_id: string;
  readonly work_order_state: WorkOrderState;
  readonly pending: {
    readonly scope_change_id: string;
    readonly version: number;
    readonly requested_at: string;
    readonly base_scope_version_id: string;
    readonly base_work_description: string;
    readonly proposed_scope_version_id: string;
    readonly proposed_work_description: string;
    /** FIX-SVC-006 D-7: the prices of the two versions, and the change the homeowner approves. */
    readonly base_price: ScopePriceDto | null;
    readonly proposed_price: ScopePriceDto | null;
    /** The proposed total minus the base total (signed, ADR-0018 M-6); null unless both priced. */
    readonly price_change: MoneyWire | null;
  } | null;
  readonly last_decision: {
    readonly scope_change_id: string;
    readonly status: ScopeChangeStatus;
    readonly decided_at: string;
  } | null;
  /**
   * FIX-HO-012 D-2: true only for a household viewer while `ApproveScopeChange` would accept the
   * pending change at its own version and proposal now, by the command's own steps (the pure rule,
   * then the request's creator, independence and a live assignment); the recent sign-in is the
   * route's and is not stated. The command's answer stays final.
   */
  readonly can_approve_scope_change: boolean;
  /** FIX-HO-012 D-2: the same for `RejectScopeChange`. */
  readonly can_reject_scope_change: boolean;
}

/** The A-3 list queries: summaries, newest first (technician) or oldest first (request). */
export interface WorkOrderListDto {
  readonly work_orders: readonly WorkOrderDto[];
}

/** The homeowner's list of a request. Staff and technicians get `WorkOrderListDto`, as before. */
export interface HomeownerWorkOrderListDto {
  readonly work_orders: readonly HomeownerWorkOrderDto[];
}

/**
 * FIX-SVC-005 F-4 (OD-W5-06 option A): the pending scope changes a person works through, oldest
 * first. Ids, states, versions and instants only: no work text (the person reads the request and
 * reaches the homeowner, OD-W5-07 option B). `truncated` says more are waiting past the bound.
 */
export interface PendingScopeChangeListDto {
  readonly pending: readonly {
    readonly work_order: WorkOrderDto;
    readonly scope_change: ScopeChangeDto;
    /**
     * Review m4: whether the homeowner can decide it today. `AWAITING_HOMEOWNER`: the assignment is
     * live and the creator is not the technician; `FROZEN_ASSIGNMENT_ENDED`: Fulfillment ended the
     * assignment (nobody can decide it, FIX-SVC-002 review M1); `FROZEN_CREATOR_IS_TECHNICIAN`: the
     * creator is the work order's technician (OD-SVC-005-01, refused); `UNKNOWN`: a fact could not
     * be read now (never guessed).
     */
    readonly liveness: PendingLiveness;
  }[];
  /** Review m4: the id to pass as `after` for the next page; `null` on the last page. */
  readonly next_after: string | null;
}

export type PendingLiveness =
  'AWAITING_HOMEOWNER' | 'FROZEN_ASSIGNMENT_ENDED' | 'FROZEN_CREATOR_IS_TECHNICIAN' | 'UNKNOWN';

/**
 * G-TECH-009-1 (OD-W5-06 option A): the recorded rejection paths a person must confirm, oldest choice
 * first; per row only what the person needs to act (the confirm route takes `work_order_version` as
 * `expected_version`). No user, technician row or assignment, no work text, no price.
 */
export interface UnconfirmedRejectionPathListDto {
  readonly rejection_paths: readonly {
    readonly work_order_id: string;
    readonly service_request_id: string;
    readonly scope_change_id: string;
    readonly choice: RejectionPath;
    readonly chosen_at: string;
    readonly work_order_version: number;
    /**
     * `AWAITING_PERSON`: the confirmation's facts about the work order hold now. `FROZEN_ASSIGNMENT_ENDED`:
     * a `RESUME` whose assignment is no longer live (the confirmation would refuse). `UNKNOWN`: the
     * technician row's owner or the assignment could not be read now, or Supply does not know the
     * row (never guessed).
     */
    readonly liveness: RejectionPathLiveness;
  }[];
  /** The scope change id to pass as `after` for the next page; `null` on the last page. */
  readonly next_after: string | null;
}

export type RejectionPathLiveness = 'AWAITING_PERSON' | 'FROZEN_ASSIGNMENT_ENDED' | 'UNKNOWN';

/**
 * OD-SVC-003-02 D-8, widened by OD-SVC-003-05 option A: the work orders in any state before
 * completion whose Fulfillment assignment ended, which the staff close accepts, oldest entry into
 * the current state first. Ids, states, closed codes, instants and a version per row; no personal
 * data, work text or price.
 */
export interface EndedAssignmentWorkOrderListDto {
  readonly work_orders: readonly {
    readonly work_order_id: string;
    readonly service_request_id: string;
    /** Send it as `expected_version` to the close. */
    readonly work_order_version: number;
    /** OD-SVC-003-05 option A: the work order's state, one of `STAFF_CLOSABLE_STATES`. */
    readonly state: WorkOrderState;
    /** When the work order entered its current state. */
    readonly state_changed_at: string;
    /**
     * The same instant as `state_changed_at` (the rejection only for `CUSTOMER_REJECTED`); kept
     * because the published contract may not drop a response property (plan D-R5).
     */
    readonly rejected_at: string;
    /** A `RESUME` recorded and never confirmed (frozen), or `null` when no path was recorded. */
    readonly recorded_path: 'RESUME' | null;
    /** When and why Fulfillment ended the assignment; `null` when it could not be read now. */
    readonly assignment_ended_at: string | null;
    readonly assignment_end_reason: string | null;
    /**
     * `CLOSABLE`: the close's facts about the work order hold now. `UNKNOWN`: a fact could not be
     * read now, or Supply does not know the technician row or Fulfillment the request (nobody can be
     * proved independent of the job).
     */
    readonly status: EndedAssignmentStatus;
  }[];
  /** The reason codes the close accepts now; `null` while none is configured (OD-SVC-003-03). */
  readonly reason_codes: readonly string[] | null;
  /** The work order id to pass as `after` for the next page; `null` on the last page. */
  readonly next_after: string | null;
}

export type EndedAssignmentStatus = 'CLOSABLE' | 'UNKNOWN';

/** The technician's recorded path after a rejected change and whether a person confirmed it. */
export interface RejectionPathChoiceDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly scope_change_id: string;
  readonly choice: string;
  readonly chosen_at: string;
  readonly confirmed_at: string | null;
}

export const toRejectionPathChoiceDto = (value: RejectionPathChoice): RejectionPathChoiceDto =>
  Object.freeze({
    id: value.id,
    work_order_id: value.workOrderId,
    scope_change_id: value.scopeChangeId,
    choice: value.choice,
    chosen_at: value.chosenAt.toISOString(),
    confirmed_at: iso(value.confirmedAt),
  });

/** `GetRejectionPath` (staff): the work order, and the recorded path of its latest rejection if any. */
export interface RejectionPathViewDto {
  readonly work_order_id: string;
  readonly work_order_state: WorkOrderState;
  readonly rejection_path: RejectionPathChoiceDto | null;
}
