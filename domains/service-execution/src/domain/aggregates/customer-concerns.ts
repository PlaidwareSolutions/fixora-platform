import type { Transaction } from '@fixora/platform-database';

import type { WorkOrderState } from '../value-objects/vocabulary.js';
import type { CustomerConcernState } from './customer-concern-dto.js';

export {
  CUSTOMER_CONCERN_STATES,
  type CustomerConcernDto,
  type CustomerConcernState,
  type OpenCustomerConcernListDto,
} from './customer-concern-dto.js';

/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A): the homeowner's statement of a problem
 * with completed work, a work-order child kept by Service Execution (migration
 * `_service-customer-concerns.sql`). Append only; the statement is the homeowner's own text
 * (CONFIDENTIAL, never logged, never audited). Not a complaint: it opens none (FIX-RISK-008).
 */

export interface NewCustomerConcern {
  readonly reportedByUserId: string;
  readonly statement: string;
  readonly workOrderVersion: number;
  readonly workOrderState: CustomerConcernState;
  readonly reportedAt: Date;
}

export interface CustomerConcern extends NewCustomerConcern {
  readonly id: string;
  readonly workOrderId: string;
}

/** A listed concern with the request and the current state of its work order. */
export interface OpenCustomerConcern {
  readonly concern: CustomerConcern;
  readonly serviceRequestId: string;
  readonly workOrderState: WorkOrderState;
}

export interface CustomerConcernRepository {
  /**
   * Compares and bumps the work-order version (`VERSION_CONFLICT` when stale, the FIX-SVC-001 D-7
   * child-write pattern) and appends the row, in the caller's transaction.
   */
  appendCustomerConcern(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewCustomerConcern,
  ): Promise<{ readonly concern: CustomerConcern; readonly workOrderVersion: number }>;
  /**
   * The statements whose work order is still open for a person (`COMPLETED` or `CUSTOMER_REVIEW`),
   * oldest first, keyset on (reported_at, id) after the concern `after`; at most `limit` rows.
   */
  listOpenCustomerConcerns(
    tx: Transaction,
    limit: number,
    after?: string,
  ): Promise<readonly OpenCustomerConcern[]>;
}
