import type { WorkOrderState } from '../value-objects/vocabulary.js';

/**
 * FIX-SVC-007 (plan D-4, D-8): the closed vocabularies of the two exception records and the
 * response DTOs of their staff lists. Types and constants only: re-exported by `contracts/public.ts`,
 * so nothing here names a `Transaction` (ADR-0011 T2).
 */

export const NEEDS_PERSON_KINDS = Object.freeze([
  'CREATION_NEEDS_PERSON',
  'VISIT_NOT_REACHED',
] as const);
export type NeedsPersonKind = (typeof NEEDS_PERSON_KINDS)[number];

/**
 * Why a completion was refused as not configured (plan D-4), one per throw site of the gate:
 * no policy port composed; no active version (`POLICY_UNRESOLVED`, `NO_ACTIVE_VERSION`); an outcome
 * other than allow or deny; a deny naming no evidence shortfall; decided values the domain rule
 * refuses.
 */
export const COMPLETION_REFUSAL_BASES = Object.freeze([
  'POLICY_NOT_COMPOSED',
  'NO_ACTIVE_VERSION',
  'POLICY_OUTCOME_NOT_DECIDED',
  'DENY_WITHOUT_SHORTFALL',
  'CONDITIONS_INVALID',
] as const);
export type CompletionRefusalBasis = (typeof COMPLETION_REFUSAL_BASES)[number];

/** FIX-SVC-007 D-8: one page of `ListNeedsPersonRecords` (ids, codes and instants only). */
export interface NeedsPersonRecordListDto {
  readonly records: readonly {
    readonly record_id: string;
    readonly kind: NeedsPersonKind;
    readonly reason_code: string;
    /** The request of the assignment (the assignment itself is never answered, FIX-SVC-002 D-19). */
    readonly service_request_id: string;
    readonly work_order_id: string | null;
    /** The current state of the work order the record names; null when it names none. */
    readonly work_order_state: WorkOrderState | null;
    readonly source_event_id: string;
    readonly recorded_at: string;
  }[];
  /** The record id to pass as `after` for the next page; `null` on the last page. */
  readonly next_after: string | null;
}

/** FIX-SVC-007 D-8: one page of `ListRefusedCompletions` (ids, codes and instants only). */
export interface RefusedCompletionListDto {
  readonly refused_completions: readonly {
    readonly record_id: string;
    readonly work_order_id: string;
    readonly service_request_id: string;
    /** The version the refused attempt read. */
    readonly work_order_version: number;
    /** The current state of the work order (null if it cannot be found). */
    readonly work_order_state: WorkOrderState | null;
    readonly refusal_code: string;
    readonly basis: CompletionRefusalBasis;
    readonly policy_decision_id: string | null;
    readonly attempted_at: string;
    readonly recorded_at: string;
  }[];
  readonly next_after: string | null;
}
