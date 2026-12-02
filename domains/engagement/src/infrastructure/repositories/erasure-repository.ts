import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  ErasureIntent,
  ErasurePhase,
  ErasureRepository,
  ExportRow,
} from '../../domain/aggregates/model.js';
import { ENGAGEMENT_ERASURE_INTENT_NOT_FOUND } from '../../domain/errors/engagement-event-errors.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The erasure intents and a user's records (FIX-ENG-004 decisions D-11 and D-12; ADR-0017; FD-14
 * statements 2 and 3). The intent is the Engagement tombstone of the user's account erasure and
 * follows the account's own intent: written by compare-and-set, its phase moves held by the guard
 * of the migration. The export read returns the user's own records as exported rows (no provider
 * reference, no wording, no reason text). The delete removes the user's delivery attempts,
 * notifications, preference projections, review requests, promotional sends and marketing opt-out requests (FIX-ENG-007 D-14), and the database admits it only while
 * the user has a CLEARED intent past its window (`engagement.reject_delete_unless_erased`); the
 * suppressions are kept (OD-W7-14).
 */

const PHASES: readonly ErasurePhase[] = ['REQUESTED', 'CLEARED', 'VETOED', 'DELETED'];
const isPhase = (value: unknown): value is ErasurePhase =>
  typeof value === 'string' && (PHASES as readonly string[]).includes(value);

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

const OPEN_OF_USER_SQL = `SELECT ${COLUMNS} FROM engagement.erasure_intents
  WHERE user_id = $1 AND phase <> 'DELETED'`;
const BY_ACCOUNT_SQL = `SELECT ${COLUMNS} FROM engagement.erasure_intents
  WHERE account_intent_id = $1`;
const INSERT_SQL = `INSERT INTO engagement.erasure_intents
    (id, user_id, account_intent_id, generation, requested_at)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (user_id) WHERE phase <> 'DELETED' DO NOTHING
  RETURNING ${COLUMNS}`;
const SAVE_SQL = `UPDATE engagement.erasure_intents SET phase = $3, account_intent_id = $4,
  generation = $5, requested_at = $6, erasable_from = $7, decided_at = $8, deleted_at = $9,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
const VERSION_SQL = 'SELECT version FROM engagement.erasure_intents WHERE id = $1';
const SELECT_SQL = `SELECT ${COLUMNS} FROM engagement.erasure_intents WHERE id = $1`;
const LOCK_SQL = `SELECT ${COLUMNS} FROM engagement.erasure_intents WHERE id = $1 FOR UPDATE`;
const ERASABLE_SQL = `SELECT ${COLUMNS} FROM engagement.erasure_intents
  WHERE phase = 'CLEARED' AND erasable_from <= $1 ORDER BY erasable_from, id LIMIT $2`;

const UNDERWAY_SQL = `SELECT 1 AS found FROM engagement.erasure_intents
  WHERE user_id = $1 AND phase IN ('CLEARED', 'DELETED') LIMIT 1`;
const RECENTLY_ERASED_SQL = `SELECT ${COLUMNS} FROM engagement.erasure_intents
  WHERE phase = 'DELETED' AND deleted_at >= $1 ORDER BY deleted_at DESC, id LIMIT $2`;

const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : null);

const EXPORT_NOTIFICATIONS_SQL = `SELECT id, notification_type, channel, state, related_record_type,
    related_record_id, template_version_id, created_at, state_changed_at, read_at, withheld_at,
    withheld_reason
  FROM engagement.notifications WHERE recipient_user_id = $1 ORDER BY created_at, id`;
const EXPORT_ATTEMPTS_SQL = `SELECT a.id, a.notification_id, a.attempt_number, a.attempted_at,
    a.outcome_code, a.outcome_recorded_at
  FROM engagement.delivery_attempts a
  JOIN engagement.notifications n ON n.id = a.notification_id
  WHERE n.recipient_user_id = $1 ORDER BY a.attempted_at, a.id`;
const EXPORT_PREFERENCES_SQL = `SELECT channel, topic, enabled, source_occurred_at
  FROM engagement.preference_projections WHERE user_id = $1 ORDER BY channel, topic`;
const EXPORT_SUPPRESSIONS_SQL = `SELECT id, channel, effective_at
  FROM engagement.suppressions WHERE user_id = $1 ORDER BY effective_at, id`;
// FIX-HO-014 P4-8: the person's own answers (closed codes) are their data
const EXPORT_REVIEWS_SQL = `SELECT id, work_order_id, state, requested_at, submitted_at,
  answer_arrived_in_window, answer_work_explained, answer_problem_fixed, answer_area_left_clean,
  answer_would_book_again
  FROM engagement.reviews WHERE requested_of_user_id = $1 ORDER BY requested_at, id`;

// FIX-ENG-007 D-14: the person's promotional sends (campaign type and settlement; no wording)
const EXPORT_PROMOTIONAL_SENDS_SQL = `SELECT id, campaign_type, created_at, settled_at, settled_outcome
  FROM engagement.promotional_sends WHERE recipient_user_id = $1 ORDER BY created_at, id`;
// FIX-ENG-007 D-14: the person's marketing opt-out through an unsubscribe link
const EXPORT_OPT_OUT_REQUESTS_SQL = `SELECT id, requested_at, forwarded_at
  FROM engagement.marketing_opt_out_requests WHERE user_id = $1 ORDER BY requested_at, id`;
// FIX-ENG-008 D-11: the person's own referral; never an attribution row (it would link the
// referred person to a referral, and through it to the referrer)
const EXPORT_REFERRALS_SQL = `SELECT reference, state, created_at
  FROM engagement.referrals WHERE referrer_user_id = $1 ORDER BY created_at, id`;

const DELETE_ATTEMPTS_SQL = `DELETE FROM engagement.delivery_attempts a
  USING engagement.notifications n
  WHERE n.id = a.notification_id AND n.recipient_user_id = $1`;
const DELETE_NOTIFICATIONS_SQL =
  'DELETE FROM engagement.notifications WHERE recipient_user_id = $1';
const DELETE_PREFERENCES_SQL = 'DELETE FROM engagement.preference_projections WHERE user_id = $1';
const DELETE_REVIEWS_SQL = 'DELETE FROM engagement.reviews WHERE requested_of_user_id = $1';
const DELETE_PROMOTIONAL_SENDS_SQL =
  'DELETE FROM engagement.promotional_sends WHERE recipient_user_id = $1';
const DELETE_OPT_OUT_REQUESTS_SQL =
  'DELETE FROM engagement.marketing_opt_out_requests WHERE user_id = $1';
// FIX-ENG-008 D-10: the attribution rows of the person's referral and the person's own attribution
// row, then the referral (the foreign key). A referral another person owns keeps its state when a
// referred person is erased: reverting it would tell the referrer.
const DELETE_REFERRAL_ATTRIBUTIONS_SQL = `DELETE FROM engagement.referral_attributions a
  WHERE a.referred_user_id = $1
    OR a.referral_id IN (SELECT r.id FROM engagement.referrals r WHERE r.referrer_user_id = $1)`;
const DELETE_REFERRALS_SQL = 'DELETE FROM engagement.referrals WHERE referrer_user_id = $1';

/** Rows as exported: dates as ISO strings, everything else as stored (identifiers, codes, flags). */
function exported(rows: readonly QueryRow[]): readonly ExportRow[] {
  return Object.freeze(
    rows.map((row) =>
      Object.freeze(
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            value instanceof Date ? iso(value) : (value as string | number | boolean | null),
          ]),
        ),
      ),
    ),
  );
}

export function createErasureRepository(): ErasureRepository {
  return Object.freeze<ErasureRepository>({
    async findOpenIntentOfUser(tx: Transaction, userId) {
      assertTransaction(tx, 'findOpenIntentOfUser');
      assertThat(isUuid(userId), 'findOpenIntentOfUser', 'userId', 'a lowercase uuid');
      const row = (await tx.query<IntentRow>(OPEN_OF_USER_SQL, [userId])).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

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
      if (inserted !== undefined)
        return Object.freeze({ created: true, intent: toIntent(inserted) });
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
        notFound: ENGAGEMENT_ERASURE_INTENT_NOT_FOUND,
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

    async isErasureUnderway(tx: Transaction, userId) {
      assertTransaction(tx, 'isErasureUnderway');
      assertThat(isUuid(userId), 'isErasureUnderway', 'userId', 'a lowercase uuid');
      return (await tx.query(UNDERWAY_SQL, [userId])).rows.length > 0;
    },

    async listRecentlyErased(tx: Transaction, since, limit) {
      const operation = 'listRecentlyErased';
      assertTransaction(tx, operation);
      assertThat(isDate(since), operation, 'since', 'a valid Date');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const { rows } = await tx.query<IntentRow>(RECENTLY_ERASED_SQL, [since, limit]);
      return Object.freeze(rows.map(toIntent));
    },

    async listErasable(tx: Transaction, asOf, limit) {
      const operation = 'listErasable';
      assertTransaction(tx, operation);
      assertThat(isDate(asOf), operation, 'asOf', 'a valid Date');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const { rows } = await tx.query<IntentRow>(ERASABLE_SQL, [asOf, limit]);
      return Object.freeze(rows.map(toIntent));
    },

    async readUserRecords(tx: Transaction, userId) {
      assertTransaction(tx, 'readUserRecords');
      assertThat(isUuid(userId), 'readUserRecords', 'userId', 'a lowercase uuid');
      const read = async (sql: string) => exported((await tx.query(sql, [userId])).rows);
      return Object.freeze({
        notifications: await read(EXPORT_NOTIFICATIONS_SQL),
        deliveryAttempts: await read(EXPORT_ATTEMPTS_SQL),
        preferences: await read(EXPORT_PREFERENCES_SQL),
        suppressions: await read(EXPORT_SUPPRESSIONS_SQL),
        reviewRequests: await read(EXPORT_REVIEWS_SQL),
        promotionalSends: await read(EXPORT_PROMOTIONAL_SENDS_SQL),
        marketingOptOutRequests: await read(EXPORT_OPT_OUT_REQUESTS_SQL),
        referrals: await read(EXPORT_REFERRALS_SQL),
      });
    },

    async deleteUserRecords(tx: Transaction, userId) {
      assertTransaction(tx, 'deleteUserRecords');
      assertThat(isUuid(userId), 'deleteUserRecords', 'userId', 'a lowercase uuid');
      // attempts before their notifications (the foreign key); the guard admits each delete only
      // while the user has a CLEARED intent past its window
      const attempts = (await write(tx, DELETE_ATTEMPTS_SQL, [userId])).rowCount;
      const notifications = (await write(tx, DELETE_NOTIFICATIONS_SQL, [userId])).rowCount;
      const preferences = (await write(tx, DELETE_PREFERENCES_SQL, [userId])).rowCount;
      const reviews = (await write(tx, DELETE_REVIEWS_SQL, [userId])).rowCount;
      const promotionalSends = (await write(tx, DELETE_PROMOTIONAL_SENDS_SQL, [userId])).rowCount;
      const marketingOptOutRequests = (await write(tx, DELETE_OPT_OUT_REQUESTS_SQL, [userId]))
        .rowCount;
      const referralAttributions = (await write(tx, DELETE_REFERRAL_ATTRIBUTIONS_SQL, [userId]))
        .rowCount;
      const referrals = (await write(tx, DELETE_REFERRALS_SQL, [userId])).rowCount;
      return Object.freeze({
        notifications,
        attempts,
        preferences,
        reviews,
        promotionalSends,
        marketingOptOutRequests,
        referrals,
        referralAttributions,
      });
    },
  });
}

export const erasureRepository: ErasureRepository = createErasureRepository();
