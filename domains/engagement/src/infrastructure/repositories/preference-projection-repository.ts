import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  PreferenceProjection,
  PreferenceProjectionRepository,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isBoolean,
  isDate,
  isRecord,
  isTopic,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { type DeliveryChannel, isDeliveryChannel } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The PreferenceProjection repository (FIX-ENG-001 decisions D-1, D-8; invariant 1). A projection
 * of Customer & Identity's communication preferences, never the authority: FIX-ENG-002 reads
 * current consent and preference through the Customer & Identity port at decision time. A change is
 * applied only when it is strictly later than the stored one, so a late or replayed event never
 * overwrites a newer preference; the database refuses an update that does not move the source time
 * forward. A missing row means unknown, never a default (OD-W7-12 placeholder).
 */

const COLUMNS = 'user_id, channel, topic, enabled, source_occurred_at, created_at, updated_at';

interface PreferenceRow extends QueryRow {
  readonly user_id: string;
  readonly channel: DeliveryChannel;
  readonly topic: string;
  readonly enabled: boolean;
  readonly source_occurred_at: Date;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toPreference = (row: PreferenceRow): PreferenceProjection =>
  Object.freeze({
    userId: row.user_id,
    channel: row.channel,
    topic: row.topic,
    enabled: row.enabled,
    sourceOccurredAt: row.source_occurred_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const UPSERT_SQL = `INSERT INTO engagement.preference_projections AS p
    (user_id, channel, topic, enabled, source_occurred_at)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (user_id, channel, topic) DO UPDATE SET
    enabled = excluded.enabled, source_occurred_at = excluded.source_occurred_at, updated_at = now()
  WHERE p.source_occurred_at < excluded.source_occurred_at
  RETURNING ${COLUMNS}`;
const SELECT_SQL = `SELECT ${COLUMNS} FROM engagement.preference_projections
  WHERE user_id = $1 AND channel = $2 AND topic = $3`;

export function createPreferenceProjectionRepository(): PreferenceProjectionRepository {
  return Object.freeze<PreferenceProjectionRepository>({
    async projectPreference(tx: Transaction, change) {
      const operation = 'projectPreference';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(isDeliveryChannel(change.channel), operation, 'channel', 'IN_APP or EMAIL');
      assertThat(isTopic(change.topic), operation, 'topic', 'a snake_case key');
      assertThat(isBoolean(change.enabled), operation, 'enabled', 'a boolean');
      assertThat(isDate(change.sourceOccurredAt), operation, 'sourceOccurredAt', 'a valid Date');
      const written = (
        await write<PreferenceRow>(tx, UPSERT_SQL, [
          change.userId,
          change.channel,
          change.topic,
          change.enabled,
          change.sourceOccurredAt,
        ])
      ).rows[0];
      if (written !== undefined) {
        return Object.freeze({ applied: true, preference: toPreference(written) });
      }
      const stored = (
        await tx.query<PreferenceRow>(SELECT_SQL, [change.userId, change.channel, change.topic])
      ).rows[0];
      if (stored === undefined) throw new Error(`${operation}: the stored row cannot be read`);
      return Object.freeze({ applied: false, preference: toPreference(stored) });
    },

    async listPreferences(tx: Transaction, userId) {
      assertTransaction(tx, 'listPreferences');
      assertThat(isUuid(userId), 'listPreferences', 'userId', 'a lowercase uuid');
      const { rows } = await tx.query<PreferenceRow>(
        `SELECT ${COLUMNS} FROM engagement.preference_projections WHERE user_id = $1
         ORDER BY channel, topic`,
        [userId],
      );
      return Object.freeze(rows.map(toPreference));
    },
  });
}

export const preferenceProjectionRepository: PreferenceProjectionRepository =
  createPreferenceProjectionRepository();
