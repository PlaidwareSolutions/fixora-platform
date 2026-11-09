import type { Transaction } from '@fixora/platform-database';

import type {
  EligibilityBlockAggregate,
  EligibilityBlockClearInput,
  EligibilityBlockSubject,
  NewEligibilityBlock,
} from './eligibility-block.js';

/** What `create` and `clear` answer: the stored block and whether the call was a replay. */
export interface StoredEligibilityBlock {
  readonly block: EligibilityBlockAggregate;
  /** True when an earlier call (same operation id, or the same live block) stored this state. */
  readonly replayed: boolean;
}

/**
 * The Eligibility block repository (FIX-RISK-010 decisions D-1 and D-3), with the conventions of
 * `RiskFindingRepository`. No method deletes a block and none changes its content.
 */
export interface EligibilityBlockRepository {
  /**
   * Inserts an `ACTIVE` block, or returns the stored one: the insert is `ON CONFLICT DO NOTHING` over
   * both unique keys (the operation id; the subject, reason code and cause while `ACTIVE`), and a
   * conflict is compared with the request. An equal block is a replay; an operation id already used
   * for a different block is `RISK_WRITE_REJECTED`.
   */
  create(tx: Transaction, input: NewEligibilityBlock): Promise<StoredEligibilityBlock>;
  /**
   * Moves an `ACTIVE` block to `CLEARED` under a row lock. The same clear operation id again is a
   * replay; any other clear of a block that is not `ACTIVE` is `ELIGIBILITY_BLOCK_TRANSITION_INVALID`,
   * an unknown id `ELIGIBILITY_BLOCK_NOT_FOUND`.
   */
  clear(tx: Transaction, input: EligibilityBlockClearInput): Promise<StoredEligibilityBlock>;
  load(tx: Transaction, id: string): Promise<EligibilityBlockAggregate | undefined>;
  /** Every block of one subject, newest first, at most `limit`. */
  listForSubject(
    tx: Transaction,
    subject: EligibilityBlockSubject,
    limit: number,
  ): Promise<readonly EligibilityBlockAggregate[]>;
  /** The distinct reason codes of the `ACTIVE` blocks naming any of `subjects`, sorted. */
  activeReasonCodes(
    tx: Transaction,
    subjects: readonly EligibilityBlockSubject[],
  ): Promise<readonly string[]>;
}
