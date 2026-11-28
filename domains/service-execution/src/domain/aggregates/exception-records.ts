import type { Transaction } from '@fixora/platform-database';

import type { WorkOrderState } from '../value-objects/vocabulary.js';

/**
 * FIX-SVC-007 (OD-W5-02 option B; plan D-2, D-4): the two records a person must look at, kept by
 * Service Execution and read by staff through two audited lists. Ids, closed codes and instants
 * only: no personal detail, no text, no object key. Append only (migration
 * `_service-exception-records.sql`).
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

export interface NeedsPersonRecord {
  readonly id: string;
  readonly kind: NeedsPersonKind;
  readonly reasonCode: string;
  readonly assignmentId: string;
  readonly workOrderId: string | null;
  readonly sourceEventId: string;
  readonly recordedAt: Date;
}

export interface RefusedCompletion {
  readonly id: string;
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  readonly workOrderVersion: number;
  readonly refusalCode: string;
  readonly basis: CompletionRefusalBasis;
  readonly policyDecisionId: string | null;
  readonly attemptedAt: Date;
  readonly recordedAt: Date;
}

/** A listed record with the current state of the work order it names (null when it names none). */
export interface Listed<R> {
  readonly record: R;
  readonly workOrderState: WorkOrderState | null;
}

export interface ExceptionRecordRepository {
  /** One row; `recorded` is false when the id already exists (a redelivery or a retried attempt). */
  recordNeedsPerson(
    tx: Transaction,
    record: NeedsPersonRecord,
  ): Promise<{ readonly recorded: boolean }>;
  recordRefusedCompletion(
    tx: Transaction,
    record: RefusedCompletion,
  ): Promise<{ readonly recorded: boolean }>;
  /** Oldest first, keyset on (recorded_at, id) after the record `after`; at most `limit` rows. */
  listNeedsPerson(
    tx: Transaction,
    limit: number,
    after?: string,
  ): Promise<readonly Listed<NeedsPersonRecord>[]>;
  listRefusedCompletions(
    tx: Transaction,
    limit: number,
    after?: string,
  ): Promise<readonly Listed<RefusedCompletion>[]>;
}

/** FIX-SVC-007 D-8: one page of `ListNeedsPersonRecords` (ids, codes and instants only). */
export interface NeedsPersonRecordListDto {
  readonly records: readonly {
    readonly record_id: string;
    readonly kind: NeedsPersonKind;
    readonly reason_code: string;
    readonly assignment_id: string;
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
    readonly technician_id: string;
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
