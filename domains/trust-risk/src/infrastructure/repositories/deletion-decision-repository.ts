import type { QueryRow, Transaction } from '@fixora/platform-database';

/**
 * The records of migration `0045` (FIX-DIAG-008; ADR-0017): one decision per (intent, generation) of
 * a deleting domain, in the `risk` schema. The intent is a plain reference (no cross-schema key) and
 * nothing of the deleting domain is read or written here. Domain-private; no method deletes a row.
 */
export type DeletionDecisionState = 'PENDING' | 'CLEARED' | 'VETOED' | 'REOPENED';

export interface DeletionDecision {
  readonly id: string;
  readonly intentId: string;
  readonly generation: number;
  readonly sourceDomain: string;
  readonly subjectUserId: string;
  readonly requestedAt: Date;
  readonly windowEndsAt: Date;
  readonly policyVersionId: string;
  readonly decision: DeletionDecisionState;
}

interface Row extends QueryRow {
  readonly id: string;
  readonly intent_id: string;
  readonly generation: number;
  readonly source_domain: string;
  readonly subject_user_id: string;
  readonly requested_at: Date;
  readonly window_ends_at: Date;
  readonly policy_version_id: string;
  readonly decision: DeletionDecisionState;
}

const COLUMNS =
  'id, intent_id, generation, source_domain, subject_user_id, requested_at, window_ends_at, policy_version_id, decision';

const toDecision = (row: Row): DeletionDecision =>
  Object.freeze({
    id: row.id,
    intentId: row.intent_id,
    generation: row.generation,
    sourceDomain: row.source_domain,
    subjectUserId: row.subject_user_id,
    requestedAt: row.requested_at,
    windowEndsAt: row.window_ends_at,
    policyVersionId: row.policy_version_id,
    decision: row.decision,
  });

export interface NewDeletionDecision {
  readonly intentId: string;
  readonly generation: number;
  readonly sourceDomain: string;
  readonly subjectUserId: string;
  readonly requestedAt: Date;
  readonly windowEndsAt: Date;
  readonly policyVersionId: string;
  readonly decision: 'PENDING' | 'VETOED';
  readonly decidedAt: Date | null;
}

export interface DeletionDecisionRepository {
  /** Inserts the decision; `undefined` when (intent, generation) already has one (a replay). */
  record(tx: Transaction, input: NewDeletionDecision): Promise<DeletionDecision | undefined>;
  /** Moves a decision `from` one of the states `to` another; `undefined` when it did not apply. */
  settle(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly from: readonly DeletionDecisionState[];
      readonly to: DeletionDecisionState;
      readonly decidedAt: Date;
    },
  ): Promise<DeletionDecision | undefined>;
  /** PENDING decisions whose window ended at or before `asOf`, locked, oldest window first. */
  lockPendingDue(tx: Transaction, asOf: Date, limit: number): Promise<readonly DeletionDecision[]>;
  /**
   * VETOED decisions whose subject has NO active hold (a join on this domain's own hold table),
   * locked, oldest first. Only rows that can progress are selected, so a pile of still-held vetoes
   * of one user costs nothing and can never starve another user's released hold of a batch slot.
   */
  lockVetoed(tx: Transaction, limit: number): Promise<readonly DeletionDecision[]>;
}

function assertTransaction(tx: unknown, where: string): asserts tx is Transaction {
  if (
    typeof tx !== 'object' ||
    tx === null ||
    typeof (tx as { query?: unknown }).query !== 'function'
  ) {
    throw new TypeError(`${where}: tx must be a Transaction`);
  }
}

const implementation: DeletionDecisionRepository = {
  async record(tx, input) {
    assertTransaction(tx, 'DeletionDecisionRepository.record');
    const result = await tx.query<Row>(
      `INSERT INTO risk.deletion_decisions
         (intent_id, generation, source_domain, subject_user_id, requested_at, window_ends_at,
          policy_version_id, decision, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (intent_id, generation) DO NOTHING
       RETURNING ${COLUMNS}`,
      [
        input.intentId,
        input.generation,
        input.sourceDomain,
        input.subjectUserId,
        input.requestedAt,
        input.windowEndsAt,
        input.policyVersionId,
        input.decision,
        input.decidedAt,
      ],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDecision(row);
  },

  async settle(tx, input) {
    assertTransaction(tx, 'DeletionDecisionRepository.settle');
    const result = await tx.query<Row>(
      `UPDATE risk.deletion_decisions
          SET decision = $3, decided_at = $4, version = version + 1, updated_at = now()
        WHERE id = $1 AND decision = ANY($2::text[])
      RETURNING ${COLUMNS}`,
      [input.id, [...input.from], input.to, input.decidedAt],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toDecision(row);
  },

  async lockPendingDue(tx, asOf, limit) {
    assertTransaction(tx, 'DeletionDecisionRepository.lockPendingDue');
    const result = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM risk.deletion_decisions
        WHERE decision = 'PENDING' AND window_ends_at <= $1
        ORDER BY window_ends_at, id LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [asOf, limit],
    );
    return Object.freeze(result.rows.map(toDecision));
  },

  async lockVetoed(tx, limit) {
    assertTransaction(tx, 'DeletionDecisionRepository.lockVetoed');
    const result = await tx.query<Row>(
      `SELECT ${COLUMNS} FROM risk.deletion_decisions AS d
        WHERE d.decision = 'VETOED'
          AND NOT EXISTS (
            SELECT 1 FROM risk.retention_holds AS h
             WHERE h.state = 'ACTIVE' AND h.subject_type = 'user' AND h.subject_id = d.subject_user_id::text)
        ORDER BY d.created_at, d.id LIMIT $1 FOR UPDATE OF d SKIP LOCKED`,
      [limit],
    );
    return Object.freeze(result.rows.map(toDecision));
  },
};

export const deletionDecisionRepository: DeletionDecisionRepository = Object.freeze(implementation);
