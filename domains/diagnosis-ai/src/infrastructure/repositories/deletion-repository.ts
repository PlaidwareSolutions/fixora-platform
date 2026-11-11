import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  DeletionReason,
  DeletionScope,
  DeletionState,
} from '../../domain/value-objects/deletion.js';
import { assertTransaction, requireNumber, write } from './sql.js';

/**
 * The records of migration `0044` (FIX-DIAG-008; ADR-0017): the deletion intents and the
 * block-new-use flags. Domain-private: no consumer outside this domain reads these tables, and
 * `contracts/application.ts` exports operations, not this repository. It opens no transaction,
 * logs nothing and binds every value. It names only `diagnosis.*` tables (T1); the one place a
 * person's data is removed from them is `deletePersonalData`, called by the hard-delete pass of an
 * intent that was cleared.
 */

export interface DeletionIntent {
  readonly id: string;
  /** Null once the intent is DELETED: the person link is erased (FD-14 statement 2). */
  readonly userId: string | null;
  readonly scope: DeletionScope;
  readonly mediaAssetId: string | null;
  readonly reason: DeletionReason;
  readonly generation: number;
  readonly state: DeletionState;
  readonly requestedAt: Date;
  readonly windowEndsAt: Date | null;
  readonly version: number;
}

interface IntentRow extends QueryRow {
  readonly id: string;
  readonly user_id: string | null;
  readonly scope: DeletionScope;
  readonly media_asset_id: string | null;
  readonly reason: DeletionReason;
  readonly generation: number;
  readonly state: DeletionState;
  readonly requested_at: Date;
  readonly window_ends_at: Date | null;
  readonly version: number;
}

const INTENT_COLUMNS =
  'id, user_id, scope, media_asset_id, reason, generation, state, requested_at, window_ends_at, version';

const toIntent = (row: IntentRow): DeletionIntent =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    scope: row.scope,
    mediaAssetId: row.media_asset_id,
    reason: row.reason,
    generation: requireNumber(row.generation),
    state: row.state,
    requestedAt: row.requested_at,
    windowEndsAt: row.window_ends_at,
    version: requireNumber(row.version),
  });

/** The object of an asset a hard delete removes: where it lives, never logged. */
export interface DeletableAsset {
  readonly id: string;
  readonly bucket: string;
  readonly objectKey: string;
}

export interface DeletionRepository {
  /**
   * Phase 1 for retention expiry: the raw media of cases that closed (or were cancelled) before the
   * cutoff become `DELETION_PENDING` and each gets one REQUESTED intent, in one statement, in
   * oldest-first order, skipping rows another transaction holds. Photos, key frames and other
   * `DIAGNOSTIC_DERIVED` rows are never selected (founder 2026-11-04, OD-DIAG-001-02). The cutoff is
   * the registry window applied by the caller; this statement holds no length.
   */
  recordRetentionIntents(
    tx: Transaction,
    input: { readonly cutoff: Date; readonly batchSize: number; readonly requestedAt: Date },
  ): Promise<readonly DeletionIntent[]>;
  /** When the oldest media still past the cutoff closed, or `null`. */
  oldestExpiredClosedAt(tx: Transaction, cutoff: Date): Promise<Date | null>;
  /**
   * Phase 1 for account deletion: one intent for every asset of the user's cases that has no open
   * intent, and one PERSONAL_DATA intent for the user if none is open. An asset that already has an
   * open retention intent keeps it (it is on its way out). Idempotent: a repeat inserts nothing.
   */
  recordAccountDeletionIntents(
    tx: Transaction,
    input: { readonly userId: string; readonly requestedAt: Date },
  ): Promise<readonly DeletionIntent[]>;
  findIntent(tx: Transaction, id: string, lock?: boolean): Promise<DeletionIntent | undefined>;
  /** A clearance at generation `generation`: REQUESTED to CLEARED. `undefined` when it did not apply. */
  applyClearance(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly generation: number;
      readonly windowEndsAt: Date;
      readonly decidedAt: Date;
    },
  ): Promise<DeletionIntent | undefined>;
  /** A veto at generation `generation`: REQUESTED or CLEARED to VETOED. `undefined` when it did not apply. */
  applyVeto(
    tx: Transaction,
    input: { readonly id: string; readonly generation: number },
  ): Promise<DeletionIntent | undefined>;
  /** The hold was released: VETOED to REQUESTED at the next generation, with a fresh requested-at. */
  reopen(
    tx: Transaction,
    input: { readonly id: string; readonly generation: number; readonly requestedAt: Date },
  ): Promise<DeletionIntent | undefined>;
  /** Intents CLEARED whose window ended at or before `asOf`, oldest window first (not locked). */
  listDue(tx: Transaction, asOf: Date, limit: number): Promise<readonly string[]>;
  findAsset(tx: Transaction, assetId: string): Promise<DeletableAsset | undefined>;
  /** CLEARED to DELETED, erasing the person link. Returns the stored row. */
  markIntentDeleted(
    tx: Transaction,
    input: { readonly id: string; readonly deletedAt: Date },
  ): Promise<DeletionIntent>;
  /** DELETION_PENDING to DELETED on the asset, erasing the uploader link. */
  markAssetDeleted(
    tx: Transaction,
    input: { readonly id: string; readonly anonymisedUserId: string },
  ): Promise<void>;
  /**
   * The personal-data scope of an account deletion (FD-14 statement 2): the user's intake answers
   * and transcripts are deleted, reviewer notes of their cases are removed, and the case shell
   * (with its confirmed findings, recommendations and the rest of the home record) stays with the
   * user link replaced by `anonymisedUserId`. Returns the row counts, never a value.
   */
  deletePersonalData(
    tx: Transaction,
    input: { readonly userId: string; readonly anonymisedUserId: string },
  ): Promise<{
    readonly answers: number;
    readonly transcripts: number;
    readonly notes: number;
    readonly cases: number;
  }>;
  /** A withdrawn media consent: new use is blocked, stored data is kept. Idempotent. */
  recordMediaUseBlock(
    tx: Transaction,
    input: { readonly userId: string; readonly consentType: string; readonly blockedAt: Date },
  ): Promise<boolean>;
  isMediaUseBlocked(tx: Transaction, userId: string, consentType: string): Promise<boolean>;
  /** Counts for the observability gauges: open intents by state. */
  countByState(tx: Transaction): Promise<Readonly<Record<DeletionState, number>>>;
}

const RETENTION_INTENTS_SQL = `
WITH candidates AS (
  SELECT m.id AS asset_id, c.user_id
    FROM diagnosis.media_assets m
    JOIN diagnosis.diagnostic_cases c ON c.id = m.owner_entity_id
   WHERE m.retention_policy = 'DIAGNOSTIC_RAW_MEDIA'
     AND m.deletion_status = 'ACTIVE'
     AND c.status IN ('CLOSED', 'CANCELLED')
     AND c.status_changed_at < $1
   ORDER BY c.status_changed_at, m.id
   LIMIT $2
   FOR UPDATE OF m SKIP LOCKED
), marked AS (
  UPDATE diagnosis.media_assets m
     SET deletion_status = 'DELETION_PENDING', updated_at = now()
    FROM candidates
   WHERE m.id = candidates.asset_id
  RETURNING m.id
)
INSERT INTO diagnosis.deletion_intents (user_id, scope, media_asset_id, reason, requested_at)
SELECT candidates.user_id, 'MEDIA_ASSET', candidates.asset_id, 'RETENTION_EXPIRY', $3
  FROM candidates JOIN marked ON marked.id = candidates.asset_id
RETURNING ${INTENT_COLUMNS}`;

const OLDEST_EXPIRED_SQL = `
SELECT min(c.status_changed_at) AS closed_at
  FROM diagnosis.media_assets m
  JOIN diagnosis.diagnostic_cases c ON c.id = m.owner_entity_id
 WHERE m.retention_policy = 'DIAGNOSTIC_RAW_MEDIA'
   AND m.deletion_status = 'ACTIVE'
   AND c.status IN ('CLOSED', 'CANCELLED')
   AND c.status_changed_at < $1`;

const ACCOUNT_MEDIA_SQL = `
WITH candidates AS (
  SELECT m.id AS asset_id
    FROM diagnosis.media_assets m
    JOIN diagnosis.diagnostic_cases c ON c.id = m.owner_entity_id
   WHERE c.user_id = $1
     AND m.deletion_status <> 'DELETED'
     AND NOT EXISTS (
       SELECT 1 FROM diagnosis.deletion_intents i
        WHERE i.media_asset_id = m.id AND i.state <> 'DELETED')
   ORDER BY m.id
   FOR UPDATE OF m
), marked AS (
  UPDATE diagnosis.media_assets m
     SET deletion_status = 'DELETION_PENDING', updated_at = now()
    FROM candidates
   WHERE m.id = candidates.asset_id
  RETURNING m.id
)
INSERT INTO diagnosis.deletion_intents (user_id, scope, media_asset_id, reason, requested_at)
SELECT $1, 'MEDIA_ASSET', marked.id, 'ACCOUNT_DELETION', $2 FROM marked
RETURNING ${INTENT_COLUMNS}`;

const ACCOUNT_PERSONAL_DATA_SQL = `
INSERT INTO diagnosis.deletion_intents (user_id, scope, reason, requested_at)
SELECT $1, 'PERSONAL_DATA', 'ACCOUNT_DELETION', $2
 WHERE EXISTS (SELECT 1 FROM diagnosis.diagnostic_cases WHERE user_id = $1)
ON CONFLICT (user_id) WHERE scope = 'PERSONAL_DATA' AND state <> 'DELETED' DO NOTHING
RETURNING ${INTENT_COLUMNS}`;

const implementation: DeletionRepository = {
  async recordRetentionIntents(tx, input) {
    assertTransaction(tx, 'DeletionRepository.recordRetentionIntents');
    const result = await write<IntentRow>(tx, RETENTION_INTENTS_SQL, [
      input.cutoff,
      input.batchSize,
      input.requestedAt,
    ]);
    return Object.freeze(result.rows.map(toIntent));
  },

  async oldestExpiredClosedAt(tx, cutoff) {
    assertTransaction(tx, 'DeletionRepository.oldestExpiredClosedAt');
    const result = await tx.query<QueryRow & { closed_at: Date | null }>(OLDEST_EXPIRED_SQL, [
      cutoff,
    ]);
    return result.rows[0]?.closed_at ?? null;
  },

  async recordAccountDeletionIntents(tx, input) {
    assertTransaction(tx, 'DeletionRepository.recordAccountDeletionIntents');
    const media = await write<IntentRow>(tx, ACCOUNT_MEDIA_SQL, [input.userId, input.requestedAt]);
    const personal = await write<IntentRow>(tx, ACCOUNT_PERSONAL_DATA_SQL, [
      input.userId,
      input.requestedAt,
    ]);
    return Object.freeze([...media.rows, ...personal.rows].map(toIntent));
  },

  async findIntent(tx, id, lock = false) {
    assertTransaction(tx, 'DeletionRepository.findIntent');
    const result = await tx.query<IntentRow>(
      `SELECT ${INTENT_COLUMNS} FROM diagnosis.deletion_intents WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async applyClearance(tx, input) {
    assertTransaction(tx, 'DeletionRepository.applyClearance');
    const result = await write<IntentRow>(
      tx,
      `UPDATE diagnosis.deletion_intents
          SET state = 'CLEARED', window_ends_at = $3, decided_at = $4, version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state = 'REQUESTED'
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.generation, input.windowEndsAt, input.decidedAt],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async applyVeto(tx, input) {
    assertTransaction(tx, 'DeletionRepository.applyVeto');
    const result = await write<IntentRow>(
      tx,
      `UPDATE diagnosis.deletion_intents
          SET state = 'VETOED', version = version + 1, updated_at = now()
        WHERE id = $1 AND generation = $2 AND state IN ('REQUESTED', 'CLEARED')
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.generation],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toIntent(row);
  },

  async reopen(tx, input) {
    assertTransaction(tx, 'DeletionRepository.reopen');
    const result = await write<IntentRow>(
      tx,
      `UPDATE diagnosis.deletion_intents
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
    assertTransaction(tx, 'DeletionRepository.listDue');
    const result = await tx.query<QueryRow & { id: string }>(
      `SELECT id FROM diagnosis.deletion_intents
        WHERE state = 'CLEARED' AND window_ends_at <= $1
        ORDER BY window_ends_at, id LIMIT $2`,
      [asOf, limit],
    );
    return Object.freeze(result.rows.map((row) => row.id));
  },

  async findAsset(tx, assetId) {
    assertTransaction(tx, 'DeletionRepository.findAsset');
    const result = await tx.query<QueryRow & { id: string; bucket: string; object_key: string }>(
      'SELECT id, bucket, object_key FROM diagnosis.media_assets WHERE id = $1 FOR UPDATE',
      [assetId],
    );
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : Object.freeze({ id: row.id, bucket: row.bucket, objectKey: row.object_key });
  },

  async markIntentDeleted(tx, input) {
    assertTransaction(tx, 'DeletionRepository.markIntentDeleted');
    const result = await write<IntentRow>(
      tx,
      `UPDATE diagnosis.deletion_intents
          SET state = 'DELETED', deleted_at = $2, user_id = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND state = 'CLEARED'
      RETURNING ${INTENT_COLUMNS}`,
      [input.id, input.deletedAt],
    );
    const row = result.rows[0];
    if (row === undefined) throw new TypeError('markIntentDeleted: the intent is not CLEARED');
    return toIntent(row);
  },

  async markAssetDeleted(tx, input) {
    assertTransaction(tx, 'DeletionRepository.markAssetDeleted');
    const result = await write(
      tx,
      `UPDATE diagnosis.media_assets
          SET deletion_status = 'DELETED', uploaded_by = $2, updated_at = now()
        WHERE id = $1 AND deletion_status = 'DELETION_PENDING'`,
      [input.id, input.anonymisedUserId],
    );
    // exactly one row, or the transaction rolls back and the intent stays for the next pass
    if (result.rowCount !== 1)
      throw new TypeError('markAssetDeleted: the asset is not DELETION_PENDING');
  },

  async deletePersonalData(tx, input) {
    assertTransaction(tx, 'DeletionRepository.deletePersonalData');
    const answers = await write(
      tx,
      `DELETE FROM diagnosis.intake_answers
        WHERE diagnostic_case_id IN (SELECT id FROM diagnosis.diagnostic_cases WHERE user_id = $1)`,
      [input.userId],
    );
    const transcripts = await write(
      tx,
      `DELETE FROM diagnosis.transcripts
        WHERE diagnostic_case_id IN (SELECT id FROM diagnosis.diagnostic_cases WHERE user_id = $1)`,
      [input.userId],
    );
    const notes = await write(
      tx,
      `UPDATE diagnosis.human_reviews SET reviewer_notes = NULL, updated_at = now()
        WHERE reviewer_notes IS NOT NULL
          AND diagnostic_case_id IN (SELECT id FROM diagnosis.diagnostic_cases WHERE user_id = $1)`,
      [input.userId],
    );
    const cases = await write(
      tx,
      `UPDATE diagnosis.diagnostic_cases SET user_id = $2, updated_at = now() WHERE user_id = $1`,
      [input.userId, input.anonymisedUserId],
    );
    return Object.freeze({
      answers: answers.rowCount,
      transcripts: transcripts.rowCount,
      notes: notes.rowCount,
      cases: cases.rowCount,
    });
  },

  async recordMediaUseBlock(tx, input) {
    assertTransaction(tx, 'DeletionRepository.recordMediaUseBlock');
    const result = await write(
      tx,
      `INSERT INTO diagnosis.media_use_blocks (user_id, consent_type, blocked_at)
       VALUES ($1, $2, $3) ON CONFLICT (user_id, consent_type) DO NOTHING`,
      [input.userId, input.consentType, input.blockedAt],
    );
    return result.rowCount > 0;
  },

  async isMediaUseBlocked(tx, userId, consentType) {
    assertTransaction(tx, 'DeletionRepository.isMediaUseBlocked');
    const result = await tx.query(
      'SELECT 1 FROM diagnosis.media_use_blocks WHERE user_id = $1 AND consent_type = $2',
      [userId, consentType],
    );
    return result.rows.length > 0;
  },

  async countByState(tx) {
    assertTransaction(tx, 'DeletionRepository.countByState');
    const result = await tx.query<QueryRow & { state: DeletionState; n: string | number }>(
      'SELECT state, count(*) AS n FROM diagnosis.deletion_intents GROUP BY state',
    );
    const counts: Record<DeletionState, number> = {
      REQUESTED: 0,
      CLEARED: 0,
      VETOED: 0,
      DELETED: 0,
    };
    for (const row of result.rows) counts[row.state] = requireNumber(row.n);
    return Object.freeze(counts);
  },
};

export const deletionRepository: DeletionRepository = Object.freeze(implementation);
