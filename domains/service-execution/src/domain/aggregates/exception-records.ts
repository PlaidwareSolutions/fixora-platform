import type { Transaction } from '@fixora/platform-database';

import type { WorkOrderState } from '../value-objects/vocabulary.js';
import type { CompletionRefusalBasis, NeedsPersonKind } from './exception-record-dto.js';

export {
  COMPLETION_REFUSAL_BASES,
  NEEDS_PERSON_KINDS,
  type CompletionRefusalBasis,
  type NeedsPersonKind,
  type NeedsPersonRecordListDto,
  type RefusedCompletionListDto,
} from './exception-record-dto.js';

/**
 * FIX-SVC-007 (OD-W5-02 option B; plan D-2, D-4): the two records a person must look at, kept by
 * Service Execution and read by staff through two audited lists. Ids, closed codes and instants
 * only: no personal detail, no text, no object key. Append only (migration
 * `_service-exception-records.sql`).
 */

export interface NeedsPersonRecord {
  readonly id: string;
  readonly kind: NeedsPersonKind;
  readonly reasonCode: string;
  readonly serviceRequestId: string;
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
