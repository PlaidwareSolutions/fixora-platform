import type { Transaction } from '@fixora/platform-database';

import type {
  ClaimAdvance,
  ClaimAggregate,
  ClaimEvidence,
  ClaimStatus,
  ClaimTransition,
  NewClaim,
  ClaimWithdrawal,
  NewClaimEvidence,
} from './claim.js';

/** What `open` answers: the stored claim and whether it already existed. */
export interface OpenedClaim {
  readonly claim: ClaimAggregate;
  /** True when an earlier call with the same operation id stored the same claim. */
  readonly replayed: boolean;
}

/**
 * The Claim repository (FIX-RISK-009 decisions D-1 and D-7), with the conventions of
 * `IncidentRepository`. No method deletes anything; the only change of a claim is `advance`, one
 * step of section 5 under the version it was read at.
 */
export interface ClaimRepository {
  /**
   * Inserts an `OPEN` claim, or returns the stored one: `ON CONFLICT DO NOTHING` on the operation id,
   * and a conflict is compared with the request. An equal claim is a replay; an operation id already
   * used for a different claim is `RISK_WRITE_REJECTED`.
   */
  open(tx: Transaction, input: NewClaim): Promise<OpenedClaim>;
  /** The claim an open operation id stored, or `undefined`. */
  findByOperation(tx: Transaction, operationId: string): Promise<ClaimAggregate | undefined>;
  load(tx: Transaction, id: string): Promise<ClaimAggregate | undefined>;
  /** The claim under a row lock (`FOR UPDATE`) for a change in this transaction, or `undefined`. */
  lock(tx: Transaction, id: string): Promise<ClaimAggregate | undefined>;
  /** The claims of one work order, oldest first, at most `limit`. */
  listByWorkOrder(
    tx: Transaction,
    workOrderId: string,
    limit: number,
  ): Promise<readonly ClaimAggregate[]>;
  /** Whether the work order has a claim that is not `CLOSED` (G-COM-004-3). */
  hasOpenClaim(tx: Transaction, workOrderId: string): Promise<boolean>;
  /** The claims in one state, oldest first, at most `limit` (the staff queue). */
  listByStatus(
    tx: Transaction,
    status: ClaimStatus,
    limit: number,
  ): Promise<readonly ClaimAggregate[]>;
  /**
   * Moves the claim one step: an `UPDATE` matched on the id, the `from` status and the expected
   * version (version plus one; the outcome when the step is the decision), then the step's row in
   * `risk.claim_transitions`. `undefined` when no row matched (the caller checked under the lock, so
   * this is a broken precondition).
   */
  advance(
    tx: Transaction,
    input: ClaimAdvance,
  ): Promise<{ readonly claim: ClaimAggregate; readonly transition: ClaimTransition } | undefined>;
  /**
   * Withdraws a claim opened in error (OD-RISK-009-04): an `UPDATE` to `CLOSED` matched on the id,
   * the `from` status (`OPEN` or `EVIDENCE_GATHERING`), the expected version and no outcome (version
   * plus one, the outcome untouched), then the step's row. `undefined` when no row matched.
   */
  withdraw(
    tx: Transaction,
    input: ClaimWithdrawal,
  ): Promise<{ readonly claim: ClaimAggregate; readonly transition: ClaimTransition } | undefined>;
  /** The step an operation id stored, or `undefined`. */
  findTransitionByOperation(
    tx: Transaction,
    operationId: string,
  ): Promise<ClaimTransition | undefined>;
  /** The steps of one claim, in order. */
  listTransitions(tx: Transaction, claimId: string): Promise<readonly ClaimTransition[]>;
  /** Appends one evidence reference; the caller checked the reference and the duplicate first. */
  appendEvidence(tx: Transaction, input: NewClaimEvidence): Promise<ClaimEvidence>;
  /** The evidence an operation id stored, or `undefined`. */
  findEvidenceByOperation(tx: Transaction, operationId: string): Promise<ClaimEvidence | undefined>;
  /** The evidence references of one claim, oldest first. */
  listEvidence(tx: Transaction, claimId: string): Promise<readonly ClaimEvidence[]>;
  /**
   * The count and the oldest opening instant of the claims in each status but `CLOSED`, for
   * `ClaimSLAMonitor`; a status with no claim is absent.
   */
  summarizeOpen(tx: Transaction): Promise<
    readonly {
      readonly status: ClaimStatus;
      readonly count: number;
      readonly oldestOpenedAt: Date;
    }[]
  >;
}
