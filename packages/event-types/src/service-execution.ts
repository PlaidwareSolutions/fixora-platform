import type { MoneyWire } from '@fixora/money';

/**
 * The registered Service Execution payloads, version 1 (FIX-SVC-004, plan sections 3 and 4). The
 * machine-readable contracts are `contracts/events/service-execution/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Payloads are facts, not rows (Canonical Event Catalog sections 10 and
 * 17): identifiers, closed codes, counts and instants. Never a work description, a finding text, a
 * part description, make, model or serial number, a summary, a bucket or object key, a price or an
 * address (specification section 18; OD-W5-04).
 */

export interface WorkOrderCreatedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  /** Marketplace Fulfillment assignment id, by reference only. */
  readonly assignment_id: string;
  readonly technician_id: string;
  readonly state: 'CREATED';
  readonly created_at: string;
}

export interface WorkOrderAcceptedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  readonly accepted_at: string;
}

export interface TechnicianFindingRecordedPayloadV1 {
  readonly finding_id: string;
  readonly work_order_id: string;
  readonly technician_id: string;
  /** Invariant 1: always the technician's own finding, never the AI's. */
  readonly source_type: 'TECHNICIAN_CONFIRMED';
  readonly observed_at: string;
  readonly supersedes_finding_id: string | null;
}

export interface ScopeConfirmedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly scope_version_id: string;
  /** The version this one was based on; `null` for the first. */
  readonly previous_scope_version_id: string | null;
  readonly version_number: number;
  readonly confirmed_by_technician_id: string;
  readonly confirmed_at: string;
}

/**
 * FIX-SVC-006 (founder round 18, correction W6-C4): version 2 is version 1 plus the total of the
 * scope version's technician-confirmed price as the ADR-0018 M-7 wire object, `null` for a version
 * recorded without a price; the total only, never the lines. Version 1 is no longer published.
 */
export interface ScopeConfirmedPayloadV2 extends ScopeConfirmedPayloadV1 {
  readonly approved_total: MoneyWire | null;
}

export interface ScopeChangeRequestedPayloadV1 {
  readonly scope_change_id: string;
  readonly work_order_id: string;
  readonly base_scope_version_id: string;
  readonly proposed_scope_version_id: string;
  readonly requested_by_technician_id: string;
  readonly requested_at: string;
}

interface ScopeChangeDecidedPayloadV1 {
  readonly scope_change_id: string;
  readonly work_order_id: string;
  readonly base_scope_version_id: string;
  readonly proposed_scope_version_id: string;
  /** Customer & Identity id of the homeowner who decided, by reference only (the approval actor). */
  readonly decided_by_user_id: string;
  readonly decided_at: string;
}
export type ScopeChangeApprovedPayloadV1 = ScopeChangeDecidedPayloadV1;
export type ScopeChangeRejectedPayloadV1 = ScopeChangeDecidedPayloadV1;
/** FIX-SVC-006: version 1 plus the approved version's price total (see `ScopeConfirmedPayloadV2`). */
export interface ScopeChangeApprovedPayloadV2 extends ScopeChangeDecidedPayloadV1 {
  readonly approved_total: MoneyWire | null;
}

export interface WorkStartedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  readonly started_at: string;
}

export interface WorkTaskCompletedPayloadV1 {
  readonly work_task_id: string;
  readonly work_order_id: string;
  /** The authorised scope version the task was performed under (invariant 3). */
  readonly scope_version_id: string;
  readonly technician_id: string;
  readonly completed_at: string;
}

export interface PartInstalledPayloadV1 {
  readonly installed_part_id: string;
  readonly work_order_id: string;
  readonly work_task_id: string | null;
  readonly quantity: number;
  readonly technician_id: string;
  readonly installed_at: string;
  readonly supersedes_installed_part_id: string | null;
}

/**
 * FIX-SVC-008 (G-HOME-008-1 remedy (a)): version 1 plus the work order's request, the Home
 * Intelligence equipment item the part was fitted to and the part's make, model and serial number
 * as recorded, each nullable. `CONFIDENTIAL` (serial numbers): never logged by a consumer.
 */
export interface PartInstalledPayloadV2 extends PartInstalledPayloadV1 {
  readonly service_request_id: string;
  readonly equipment_id: string | null;
  readonly manufacturer: string | null;
  readonly model_number: string | null;
  readonly serial_number: string | null;
}

export interface CompletionEvidenceAttachedPayloadV1 {
  readonly evidence_id: string;
  readonly work_order_id: string;
  readonly evidence_kind: 'BEFORE' | 'AFTER' | 'SCOPE_CHANGE' | 'COMPLETION';
  readonly content_type: string;
  readonly size_bytes: number;
  readonly verified_at: string;
}

export interface WorkCompletedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly assignment_id: string;
  readonly technician_id: string;
  readonly technician_completion_id: string;
  /** The Trust & Risk decision that allowed the completion (ADR-0010 PE-22); `null` for none. */
  readonly policy_decision_id: string | null;
  /** The verified evidence the completion rested on: references, never binary evidence. */
  readonly evidence_ids: readonly string[];
  readonly completed_at: string;
}

export interface CustomerSignedOffPayloadV1 {
  readonly customer_signoff_id: string;
  readonly work_order_id: string;
  readonly technician_completion_id: string;
  /** Customer & Identity id of the homeowner who signed off, by reference only. */
  readonly signed_off_by_user_id: string;
  /** `true` when a person recorded it at the homeowner's explicit instruction (OD-W5-09). */
  readonly recorded_for_homeowner: boolean;
  readonly signed_off_at: string;
}

export interface ServiceOutcomeRecordedPayloadV1 {
  readonly service_outcome_id: string;
  readonly work_order_id: string;
  /** A code of the governed outcome list (OD-SVC-002-02). */
  readonly outcome_code: string;
  readonly supersedes_outcome_id: string | null;
  readonly recorded_at: string;
}

export interface WorkOrderClosedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly state: 'CLOSED';
  readonly closed_at: string;
}

/**
 * G-COM-004-1 step 1 (owner decision 2026-12-24, item 3). `cause` is one per path into `CANCELLED`:
 * the confirmed choice to stop after a rejected scope change, the supersession by a new work order
 * after a takeover, or the staff close after the assignment ended. Never the staff reason.
 */
export interface WorkOrderCancelledPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly state: 'CANCELLED';
  readonly cause: 'REJECTED_SCOPE_CHANGE' | 'SUPERSEDED' | 'ASSIGNMENT_ENDED';
  readonly cancelled_at: string;
}

/** G-FUL-002-1 step 3: work had started, and its assignment ended before the work was completed. */
export interface WorkStoppedUnfinishedPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly assignment_ended_at: string;
}

/** G-FUL-002-1 step 3: the work was completed in the instant in which its visit was ended. */
export interface WorkCompletedInEndedVisitPayloadV1 {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly assignment_ended_at: string;
}
