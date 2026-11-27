import type { Transaction } from '@fixora/platform-database';

import type {
  ComplaintAdvance,
  ComplaintAggregate,
  ComplaintTransition,
  NewComplaint,
} from './complaint.js';

/** What `open` answers: the stored complaint and whether it already existed. */
export interface OpenedComplaint {
  readonly complaint: ComplaintAggregate;
  /** True when an earlier call with the same operation id stored the same complaint. */
  readonly replayed: boolean;
}

/** What `advance` answers: the complaint after the step and the step's row. */
export interface AdvancedComplaint {
  readonly complaint: ComplaintAggregate;
  readonly transition: ComplaintTransition;
}

/**
 * The Complaint repository (FIX-RISK-008 decisions D-1 and D-2), with the conventions of
 * `IncidentRepository`. No method deletes a row; `advance` is the only change, and the database
 * guard holds it to one step forward.
 */
export interface ComplaintRepository {
  /**
   * Inserts an `OPEN` complaint, or returns the stored one: the insert is `ON CONFLICT DO NOTHING`
   * on the operation id, and a conflict is compared with the request. An equal complaint is a
   * replay; an operation id already used for a different complaint is `RISK_WRITE_REJECTED`.
   */
  open(tx: Transaction, input: NewComplaint): Promise<OpenedComplaint>;
  /** The complaint an operation id opened, or `undefined` (the open command's replay check). */
  findByOperation(tx: Transaction, operationId: string): Promise<ComplaintAggregate | undefined>;
  /** The step an operation id made, or `undefined` (a transition command's replay check). */
  findTransitionByOperation(
    tx: Transaction,
    operationId: string,
  ): Promise<ComplaintTransition | undefined>;
  load(tx: Transaction, id: string): Promise<ComplaintAggregate | undefined>;
  /** `load` with a row lock, for a transition. */
  loadForUpdate(tx: Transaction, id: string): Promise<ComplaintAggregate | undefined>;
  /**
   * Moves the complaint `from -> to` at `expectedVersion` (version + 1) and records the step. The
   * caller has checked the version and the state under the row lock; a row that no longer matches
   * is `RISK_WRITE_REJECTED`.
   */
  advance(tx: Transaction, input: ComplaintAdvance): Promise<AdvancedComplaint>;
  /** The complaints of one work order, newest first, at most `limit`. */
  listByWorkOrder(
    tx: Transaction,
    workOrderId: string,
    limit: number,
  ): Promise<readonly ComplaintAggregate[]>;
}
