import type { WorkOrderState } from '../value-objects/vocabulary.js';

/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A): the response DTOs of the homeowner's
 * statement of a problem and of the staff list of open statements. Types only: re-exported by
 * `contracts/public.ts`, so nothing here names a `Transaction` (ADR-0011 T2).
 */

/** The work-order states in which a statement is recorded, and in which it is open for a person. */
export const CUSTOMER_CONCERN_STATES = Object.freeze(['COMPLETED', 'CUSTOMER_REVIEW'] as const);
export type CustomerConcernState = (typeof CUSTOMER_CONCERN_STATES)[number];

/** One recorded statement, as the command answers it to its author. */
export interface CustomerConcernDto {
  readonly id: string;
  readonly work_order_id: string;
  /** The homeowner's own text (1 to 4000 characters). */
  readonly statement: string;
  readonly reported_at: string;
}

/**
 * One page of `ListOpenCustomerConcerns`: the statements on work orders a person has not closed yet
 * (the work order is still `COMPLETED` or `CUSTOMER_REVIEW`), oldest first.
 */
export interface OpenCustomerConcernListDto {
  readonly concerns: readonly {
    readonly concern_id: string;
    readonly work_order_id: string;
    readonly service_request_id: string;
    /** The work order's current state (one of the open ones). */
    readonly work_order_state: WorkOrderState;
    /** The work order's version the homeowner read when recording the statement. */
    readonly work_order_version_read: number;
    readonly statement: string;
    readonly reported_at: string;
  }[];
  /** The concern id to pass as `after` for the next page; `null` on the last page. */
  readonly next_after: string | null;
}
