import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertTransaction, assertUuid, write } from './sql.js';

/**
 * The records of migration `0050` (FIX-ID-006 Part B; ADR-0017; version provisional): the account
 * erasure intents. Domain-private: nothing outside this domain reads the table. It opens no
 * transaction, logs nothing and binds every value. It names only `identity.*` tables (T1).
 */

export const ERASURE_INTENT_STATES = Object.freeze([
  'REQUESTED',
  'CLEARED',
  'VETOED',
  'DELETED',
] as const);
export type ErasureIntentState = (typeof ERASURE_INTENT_STATES)[number];

export interface ErasureIntent {
  readonly id: string;
  readonly userId: string;
  readonly deletionRequestId: string;
  readonly generation: number;
  readonly state: ErasureIntentState;
  /** The veto-window anchor: reset by every re-open. */
  readonly requestedAt: Date;
  readonly windowEndsAt: Date | null;
  readonly version: number;
}

interface IntentRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly deletion_request_id: string;
  readonly generation: number;
  readonly state: ErasureIntentState;
  readonly requested_at: Date;
  readonly window_ends_at: Date | null;
  readonly version: number;
}

const COLUMNS =
  'id, user_id, deletion_request_id, generation, state, requested_at, window_ends_at, version';

const toIntent = (row: IntentRow): ErasureIntent =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    deletionRequestId: row.deletion_request_id,
    generation: row.generation,
    state: row.state,
    requestedAt: row.requested_at,
    windowEndsAt: row.window_ends_at,
    version: row.version,
  });

const first = (rows: readonly IntentRow[]): ErasureIntent | undefined => {
  const row = rows[0];
  return row === undefined ? undefined : toIntent(row);
};

export const erasureIntentRepository = Object.freeze({
  /** Phase 1: one REQUESTED intent per user; `undefined` when an open one exists (idempotent). */
  async record(
    tx: Transaction,
    input: { readonly userId: string; readonly requestId: string; readonly requestedAt: Date },
  ): Promise<ErasureIntent | undefined> {
    assertTransaction(tx, 'ErasureIntentRepository.record');
    assertUuid(input.userId, 'ErasureIntentRepository.record', 'userId');
    assertUuid(input.requestId, 'ErasureIntentRepository.record', 'requestId');
    const result = await write<IntentRow>(
      tx,
      `INSERT INTO identity.deletion_intents (user_id, deletion_request_id, requested_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) WHERE state <> 'DELETED' DO NOTHING
       RETURNING ${COLUMNS}`,
      [input.userId, input.requestId, input.requestedAt.toISOString()],
    );
    return first(result.rows);
  },

  async find(tx: Transaction, id: string, lock = false): Promise<ErasureIntent | undefined> {
    assertTransaction(tx, 'ErasureIntentRepository.find');
    const result = await tx.query<IntentRow>(
      `SELECT ${COLUMNS} FROM identity.deletion_intents WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return first(result.rows);
  },

  /** A clearance at `generation`: REQUESTED to CLEARED. `undefined` when it did not apply. */
  async clear(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly generation: number;
      readonly windowEndsAt: Date;
      readonly decidedAt: Date;
    },
  ): Promise<ErasureIntent | undefined> {
    assertTransaction(tx, 'ErasureIntentRepository.clear');
    const result = await write<IntentRow>(
      tx,
      `UPDATE identity.deletion_intents
          SET state = 'CLEARED', window_ends_at = $3, decided_at = $4, version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state = 'REQUESTED'
      RETURNING ${COLUMNS}`,
      [input.id, input.generation, input.windowEndsAt.toISOString(), input.decidedAt.toISOString()],
    );
    return first(result.rows);
  },

  /** A veto at `generation`: REQUESTED or CLEARED to VETOED. */
  async veto(
    tx: Transaction,
    input: { readonly id: string; readonly generation: number },
  ): Promise<ErasureIntent | undefined> {
    assertTransaction(tx, 'ErasureIntentRepository.veto');
    const result = await write<IntentRow>(
      tx,
      `UPDATE identity.deletion_intents
          SET state = 'VETOED', version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state IN ('REQUESTED', 'CLEARED')
      RETURNING ${COLUMNS}`,
      [input.id, input.generation],
    );
    return first(result.rows);
  },

  /** The hold was released: VETOED to REQUESTED at the next generation, with a fresh requested-at. */
  async reopen(
    tx: Transaction,
    input: { readonly id: string; readonly generation: number; readonly requestedAt: Date },
  ): Promise<ErasureIntent | undefined> {
    assertTransaction(tx, 'ErasureIntentRepository.reopen');
    const result = await write<IntentRow>(
      tx,
      `UPDATE identity.deletion_intents
          SET state = 'REQUESTED', generation = generation + 1, requested_at = $3,
              window_ends_at = NULL, decided_at = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state = 'VETOED'
      RETURNING ${COLUMNS}`,
      [input.id, input.generation, input.requestedAt.toISOString()],
    );
    return first(result.rows);
  },

  /** Intents CLEARED whose window ended at or before `asOf`, oldest window first (not locked). */
  async listDue(tx: Transaction, asOf: Date, limit: number): Promise<readonly string[]> {
    assertTransaction(tx, 'ErasureIntentRepository.listDue');
    const result = await tx.query<QueryRow & { id: string }>(
      `SELECT id FROM identity.deletion_intents
        WHERE state = 'CLEARED' AND window_ends_at <= $1
        ORDER BY window_ends_at, id LIMIT $2`,
      [asOf.toISOString(), limit],
    );
    return Object.freeze(result.rows.map((row) => row.id));
  },

  /** CLEARED to DELETED. The caller holds the intent's row lock. */
  async markDeleted(
    tx: Transaction,
    input: { readonly id: string; readonly deletedAt: Date },
  ): Promise<ErasureIntent> {
    assertTransaction(tx, 'ErasureIntentRepository.markDeleted');
    const result = await write<IntentRow>(
      tx,
      `UPDATE identity.deletion_intents
          SET state = 'DELETED', deleted_at = $2, version = version + 1, updated_at = now()
        WHERE id = $1 AND state = 'CLEARED'
      RETURNING ${COLUMNS}`,
      [input.id, input.deletedAt.toISOString()],
    );
    const row = first(result.rows);
    if (row === undefined) throw new TypeError('markDeleted: the intent is not CLEARED');
    return row;
  },
});

export type ErasureIntentRepository = typeof erasureIntentRepository;
