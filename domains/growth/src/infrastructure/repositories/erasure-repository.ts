import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  ErasureIntent,
  ErasurePhase,
  ErasureRepository,
} from '../../domain/aggregates/model.js';
import { GROWTH_ERASURE_INTENT_NOT_FOUND } from '../../domain/errors/growth-event-errors.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The erasure intents and a user's records (FIX-GROW-004 plan D-7; ADR-0017; FD-14 statements 2
 * and 3; the FIX-ENG-004 shape). The intent is the Growth tombstone of the user's account erasure
 * and follows the account's own intent: written by compare-and-set, its phase moves held by the
 * guard of migration `0129`. The delete removes the user's attributions, campaign recipients and
 * lifecycle state, and the database admits it only while the user has a CLEARED intent past its
 * window, or a DELETED one (`growth.reject_delete_unless_erased`). The staff columns of campaigns,
 * versions, audiences and segments are never touched (plan D-8).
 */

const PHASES: readonly ErasurePhase[] = ['REQUESTED', 'CLEARED', 'VETOED', 'DELETED'];
const isPhase = (value: unknown): value is ErasurePhase =>
  typeof value === 'string' && (PHASES as readonly string[]).includes(value);

const MAX_PAGE = 500;

const COLUMNS = `id, user_id, account_intent_id, generation, phase, requested_at, erasable_from,
  decided_at, deleted_at, version`;

interface IntentRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly account_intent_id: string | null;
  readonly generation: number;
  readonly phase: ErasurePhase;
  readonly requested_at: Date;
  readonly erasable_from: Date | null;
  readonly decided_at: Date | null;
  readonly deleted_at: Date | null;
  readonly version: number;
}

const toIntent = (row: IntentRow): ErasureIntent =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    accountIntentId: row.account_intent_id,
    generation: row.generation,
    phase: row.phase,
    requestedAt: row.requested_at,
    erasableFrom: row.erasable_from,
    decidedAt: row.decided_at,
    deletedAt: row.deleted_at,
    version: row.version,
  });

const OPEN_OF_USER_SQL = `SELECT ${COLUMNS} FROM growth.erasure_intents
  WHERE user_id = $1 AND phase <> 'DELETED'`;
const BY_ACCOUNT_SQL = `SELECT ${COLUMNS} FROM growth.erasure_intents
  WHERE account_intent_id = $1`;
const INSERT_SQL = `INSERT INTO growth.erasure_intents
    (id, user_id, account_intent_id, generation, requested_at)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (user_id) WHERE phase <> 'DELETED' DO NOTHING
  RETURNING ${COLUMNS}`;
const SAVE_SQL = `UPDATE growth.erasure_intents SET phase = $3, account_intent_id = $4,
  generation = $5, requested_at = $6, erasable_from = $7, decided_at = $8, deleted_at = $9,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
const VERSION_SQL = 'SELECT version FROM growth.erasure_intents WHERE id = $1';
const SELECT_SQL = `SELECT ${COLUMNS} FROM growth.erasure_intents WHERE id = $1`;
const LOCK_SQL = `SELECT ${COLUMNS} FROM growth.erasure_intents WHERE id = $1 FOR UPDATE`;
const ERASABLE_SQL = `SELECT ${COLUMNS} FROM growth.erasure_intents
  WHERE phase = 'CLEARED' AND erasable_from <= $1 ORDER BY erasable_from, id LIMIT $2`;
const ANY_OF_USER_SQL = 'SELECT 1 AS found FROM growth.erasure_intents WHERE user_id = $1 LIMIT 1';
const RECENTLY_ERASED_SQL = `SELECT ${COLUMNS} FROM growth.erasure_intents
  WHERE phase = 'DELETED' AND deleted_at >= $1 ORDER BY deleted_at DESC, id LIMIT $2`;

const DELETE_ATTRIBUTIONS_SQL = `DELETE FROM growth.attributions a
  USING growth.campaign_recipients r
  WHERE r.id = a.campaign_recipient_id AND r.recipient_user_id = $1`;
const DELETE_RECIPIENTS_SQL =
  'DELETE FROM growth.campaign_recipients WHERE recipient_user_id = $1';
const DELETE_LIFECYCLE_SQL = 'DELETE FROM growth.lifecycle_states WHERE user_id = $1';

const assertLimit = (limit: unknown, operation: string): void => {
  assertThat(
    typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE,
    operation,
    'limit',
    `an integer from 1 to ${String(MAX_PAGE)}`,
  );
};

export function createErasureRepository(): ErasureRepository {
  return Object.freeze<ErasureRepository>({
    async findIntentByAccountIntent(tx: Transaction, accountIntentId) {
      const operation = 'findIntentByAccountIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(accountIntentId), operation, 'accountIntentId', 'a lowercase uuid');
      const row = (await tx.query<IntentRow>(BY_ACCOUNT_SQL, [accountIntentId])).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async openIntent(tx: Transaction, input) {
      const operation = 'openIntent';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(
        input.accountIntentId === null || isUuid(input.accountIntentId),
        operation,
        'accountIntentId',
        'a lowercase uuid or null',
      );
      assertThat(isVersionNumber(input.generation), operation, 'generation', 'a positive integer');
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      // the open-intent key makes a replay or a race insert nothing; the transaction stays usable
      const inserted = (
        await write<IntentRow>(tx, INSERT_SQL, [
          randomUUID(),
          input.userId,
          input.accountIntentId,
          input.generation,
          input.requestedAt,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ created: true, intent: toIntent(inserted) });
      }
      const existing = (await tx.query<IntentRow>(OPEN_OF_USER_SQL, [input.userId])).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the open intent cannot be read`);
      return Object.freeze({ created: false, intent: toIntent(existing) });
    },

    async saveIntent(tx: Transaction, change) {
      const operation = 'saveIntent';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      assertThat(isPhase(change.phase), operation, 'phase', 'an erasure phase');
      assertThat(isVersionNumber(change.generation), operation, 'generation', 'a positive integer');
      for (const [field, value] of [
        ['erasableFrom', change.erasableFrom],
        ['decidedAt', change.decidedAt],
        ['deletedAt', change.deletedAt],
      ] as const) {
        assertThat(value === null || isDate(value), operation, field, 'a valid Date or null');
      }
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [
          change.id,
          change.version,
          change.phase,
          change.accountIntentId,
          change.generation,
          change.requestedAt,
          change.erasableFrom,
          change.decidedAt,
          change.deletedAt,
        ],
        currentVersionSql: VERSION_SQL,
        notFound: GROWTH_ERASURE_INTENT_NOT_FOUND,
      });
      const row = (await tx.query<IntentRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toIntent(row);
    },

    async lockIntent(tx: Transaction, id) {
      assertTransaction(tx, 'lockIntent');
      assertThat(isUuid(id), 'lockIntent', 'id', 'a lowercase uuid');
      const row = (await tx.query<IntentRow>(LOCK_SQL, [id])).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async hasErasureIntent(tx: Transaction, userId) {
      assertTransaction(tx, 'hasErasureIntent');
      assertThat(isUuid(userId), 'hasErasureIntent', 'userId', 'a lowercase uuid');
      return (await tx.query(ANY_OF_USER_SQL, [userId])).rows.length > 0;
    },

    async listRecentlyErased(tx: Transaction, since, limit) {
      const operation = 'listRecentlyErased';
      assertTransaction(tx, operation);
      assertThat(isDate(since), operation, 'since', 'a valid Date');
      assertLimit(limit, operation);
      const { rows } = await tx.query<IntentRow>(RECENTLY_ERASED_SQL, [since, limit]);
      return Object.freeze(rows.map(toIntent));
    },

    async listErasable(tx: Transaction, asOf, limit) {
      const operation = 'listErasable';
      assertTransaction(tx, operation);
      assertThat(isDate(asOf), operation, 'asOf', 'a valid Date');
      assertLimit(limit, operation);
      const { rows } = await tx.query<IntentRow>(ERASABLE_SQL, [asOf, limit]);
      return Object.freeze(rows.map(toIntent));
    },

    async deleteUserRecords(tx: Transaction, userId) {
      assertTransaction(tx, 'deleteUserRecords');
      assertThat(isUuid(userId), 'deleteUserRecords', 'userId', 'a lowercase uuid');
      // attributions before their recipients (the foreign key); the guard admits each delete only
      // while the user has a CLEARED intent past its window, or a DELETED one
      const attributions = (await write(tx, DELETE_ATTRIBUTIONS_SQL, [userId])).rowCount;
      const recipients = (await write(tx, DELETE_RECIPIENTS_SQL, [userId])).rowCount;
      const lifecycleStates = (await write(tx, DELETE_LIFECYCLE_SQL, [userId])).rowCount;
      return Object.freeze({ attributions, recipients, lifecycleStates });
    },
  });
}

export const erasureRepository: ErasureRepository = createErasureRepository();
