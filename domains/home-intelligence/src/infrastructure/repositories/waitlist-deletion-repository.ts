import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  WaitlistDeletionReason,
  WaitlistDeletionState,
} from '../../domain/value-objects/waitlist-deletion.js';
import { assertTransaction, assertUuid, write } from './sql.js';

/**
 * The records of migration `0046` (FIX-HOME-007; ADR-0017; version provisional): the waitlist
 * deletion intents.
 * Domain-private: nothing outside this domain reads the table, and `contracts/application.ts`
 * exports operations, not this repository. It opens no transaction, logs nothing and binds every
 * value. It names only `home.*` tables (T1); the one place entries are removed is
 * `deleteEntriesUpTo`, called by the hard-delete pass for an intent that was cleared.
 */

export interface WaitlistDeletionIntent {
  readonly id: string;
  /** Null once the intent is DELETED: the person link is erased (FD-14 statement 2). */
  readonly userId: string | null;
  readonly reason: WaitlistDeletionReason;
  readonly generation: number;
  readonly state: WaitlistDeletionState;
  /** The veto-window anchor: reset by every re-open or reset. */
  readonly requestedAt: Date;
  /** The erasure cutoff: the withdrawal's instant, never moved by a re-open, advanced only by a reset. */
  readonly entriesCutoffAt: Date;
  readonly windowEndsAt: Date | null;
  readonly version: number;
}

/** An entry a hard delete removed: its id and market only, never the ZIP code. */
export interface DeletedEntry {
  readonly id: string;
  readonly marketId: string | null;
}

interface IntentRow extends QueryRow {
  readonly id: string;
  readonly user_id: string | null;
  readonly reason: WaitlistDeletionReason;
  readonly generation: number;
  readonly state: WaitlistDeletionState;
  readonly requested_at: Date;
  readonly entries_cutoff_at: Date;
  readonly window_ends_at: Date | null;
  readonly version: number;
}

const INTENT_COLUMNS =
  'id, user_id, reason, generation, state, requested_at, entries_cutoff_at, window_ends_at, version';

const toIntent = (row: IntentRow): WaitlistDeletionIntent =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    reason: row.reason,
    generation: row.generation,
    state: row.state,
    requestedAt: row.requested_at,
    entriesCutoffAt: row.entries_cutoff_at,
    windowEndsAt: row.window_ends_at,
    version: row.version,
  });

export interface WaitlistDeletionRepository {
  /**
   * Phase 1: one REQUESTED intent for the user and reason when the user has at least one entry and no
   * open intent of that reason exists; the erasure cutoff is `entriesCutoffAt` (the withdrawal's
   * effective instant). When an open intent exists and `reset` is true and the new cutoff is later
   * than the intent's, a PROTOCOL RESET instead: the cutoff advances, the intent returns to REQUESTED
   * at the next generation with the window and decision cleared, and `requestedAt` restarts the
   * window, so the later cutoff gets a full veto window. `undefined` when nothing was recorded
   * (no entries, an open intent without a reset, or a cutoff that is not later). Idempotent.
   */
  recordIntent(
    tx: Transaction,
    input: {
      readonly userId: string;
      readonly reason: WaitlistDeletionReason;
      readonly requestedAt: Date;
      readonly entriesCutoffAt: Date;
      readonly reset: boolean;
    },
  ): Promise<WaitlistDeletionIntent | undefined>;
  findIntent(
    tx: Transaction,
    id: string,
    lock?: boolean,
  ): Promise<WaitlistDeletionIntent | undefined>;
  /** A clearance at generation `generation`: REQUESTED to CLEARED. `undefined` when it did not apply. */
  applyClearance(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly generation: number;
      readonly windowEndsAt: Date;
      readonly decidedAt: Date;
    },
  ): Promise<WaitlistDeletionIntent | undefined>;
  /** A veto at generation `generation`: REQUESTED or CLEARED to VETOED. `undefined` when it did not apply. */
  applyVeto(
    tx: Transaction,
    input: { readonly id: string; readonly generation: number },
  ): Promise<WaitlistDeletionIntent | undefined>;
  /** The hold was released: VETOED to REQUESTED at the next generation, with a fresh requested-at. */
  reopen(
    tx: Transaction,
    input: { readonly id: string; readonly generation: number; readonly requestedAt: Date },
  ): Promise<WaitlistDeletionIntent | undefined>;
  /** Intents CLEARED whose window ended at or before `asOf`, oldest window first (not locked). */
  listDue(tx: Transaction, asOf: Date, limit: number): Promise<readonly string[]>;
  /**
   * Deletes the user's entries created at or before `cutoff` (an entry joined after the request
   * survives) and returns what it removed. The caller holds the intent's row lock.
   */
  deleteEntriesUpTo(
    tx: Transaction,
    input: { readonly userId: string; readonly cutoff: Date },
  ): Promise<readonly DeletedEntry[]>;
  /** CLEARED to DELETED, erasing the person link. Returns the stored row. */
  markIntentDeleted(
    tx: Transaction,
    input: { readonly id: string; readonly deletedAt: Date },
  ): Promise<WaitlistDeletionIntent>;
  /** Counts for the observability gauge: intents by state. */
  countByState(tx: Transaction): Promise<Readonly<Record<WaitlistDeletionState, number>>>;
}

const implementation: WaitlistDeletionRepository = {
  async recordIntent(tx, input) {
    assertTransaction(tx, 'WaitlistDeletionRepository.recordIntent');
    assertUuid(input.userId, 'WaitlistDeletionRepository.recordIntent', 'userId');
    const inserted = await write<IntentRow>(
      tx,
      `INSERT INTO home.waitlist_deletion_intents (user_id, reason, requested_at, entries_cutoff_at)
       SELECT $1, $2, $3, $4
        WHERE EXISTS (SELECT 1 FROM home.waitlist_entries WHERE user_id = $1)
       ON CONFLICT (user_id, reason) WHERE state <> 'DELETED' DO NOTHING
       RETURNING ${INTENT_COLUMNS}`,
      [input.userId, input.reason, input.requestedAt, input.entriesCutoffAt],
    );
    const created = inserted.rows[0];
    if (created !== undefined) return toIntent(created);
    if (!input.reset) return undefined;
    const reset = await write<IntentRow>(
      tx,
      `UPDATE home.waitlist_deletion_intents
          SET state = 'REQUESTED', generation = generation + 1, requested_at = $3,
              entries_cutoff_at = $4, window_ends_at = NULL, decided_at = NULL,
              version = version + 1, updated_at = now()
        WHERE user_id = $1 AND reason = $2 AND state <> 'DELETED' AND entries_cutoff_at < $4
      RETURNING ${INTENT_COLUMNS}`,
      [input.userId, input.reason, input.requestedAt, input.entriesCutoffAt],
    );
    const row = reset.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async findIntent(tx, id, lock = false) {
    assertTransaction(tx, 'WaitlistDeletionRepository.findIntent');
    const result = await tx.query<IntentRow>(
      `SELECT ${INTENT_COLUMNS} FROM home.waitlist_deletion_intents WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async applyClearance(tx, input) {
    assertTransaction(tx, 'WaitlistDeletionRepository.applyClearance');
    const result = await write<IntentRow>(
      tx,
      `UPDATE home.waitlist_deletion_intents
          SET state = 'CLEARED', window_ends_at = $3, decided_at = $4, version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state = 'REQUESTED'
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.generation, input.windowEndsAt, input.decidedAt],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async applyVeto(tx, input) {
    assertTransaction(tx, 'WaitlistDeletionRepository.applyVeto');
    const result = await write<IntentRow>(
      tx,
      `UPDATE home.waitlist_deletion_intents
          SET state = 'VETOED', version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state IN ('REQUESTED', 'CLEARED')
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.generation],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async reopen(tx, input) {
    assertTransaction(tx, 'WaitlistDeletionRepository.reopen');
    const result = await write<IntentRow>(
      tx,
      `UPDATE home.waitlist_deletion_intents
          SET state = 'REQUESTED', generation = generation + 1, requested_at = $3,
              window_ends_at = NULL, decided_at = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state = 'VETOED'
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.generation, input.requestedAt],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async listDue(tx, asOf, limit) {
    assertTransaction(tx, 'WaitlistDeletionRepository.listDue');
    const result = await tx.query<QueryRow & { id: string }>(
      `SELECT id FROM home.waitlist_deletion_intents
        WHERE state = 'CLEARED' AND window_ends_at <= $1
        ORDER BY window_ends_at, id LIMIT $2`,
      [asOf, limit],
    );
    return Object.freeze(result.rows.map((row) => row.id));
  },

  async deleteEntriesUpTo(tx, input) {
    assertTransaction(tx, 'WaitlistDeletionRepository.deleteEntriesUpTo');
    assertUuid(input.userId, 'WaitlistDeletionRepository.deleteEntriesUpTo', 'userId');
    const result = await write<QueryRow & { id: string; market_id: string | null }>(
      tx,
      `DELETE FROM home.waitlist_entries WHERE user_id = $1 AND created_at <= $2
       RETURNING id, market_id`,
      [input.userId, input.cutoff],
    );
    return Object.freeze(
      result.rows.map((row) => Object.freeze({ id: row.id, marketId: row.market_id })),
    );
  },

  async markIntentDeleted(tx, input) {
    assertTransaction(tx, 'WaitlistDeletionRepository.markIntentDeleted');
    const result = await write<IntentRow>(
      tx,
      `UPDATE home.waitlist_deletion_intents
          SET state = 'DELETED', deleted_at = $2, user_id = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND state = 'CLEARED'
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.deletedAt],
    );
    const row = result.rows[0];
    if (row === undefined) throw new TypeError('markIntentDeleted: the intent is not CLEARED');
    return toIntent(row);
  },

  async countByState(tx) {
    assertTransaction(tx, 'WaitlistDeletionRepository.countByState');
    const result = await tx.query<QueryRow & { state: WaitlistDeletionState; n: string | number }>(
      'SELECT state, count(*) AS n FROM home.waitlist_deletion_intents GROUP BY state',
    );
    const counts: Record<WaitlistDeletionState, number> = {
      REQUESTED: 0,
      CLEARED: 0,
      VETOED: 0,
      DELETED: 0,
    };
    for (const row of result.rows) counts[row.state] = Number(row.n);
    return Object.freeze(counts);
  },
};

export const waitlistDeletionRepository: WaitlistDeletionRepository = Object.freeze(implementation);
