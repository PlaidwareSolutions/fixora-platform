import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Suppression, SuppressionRepository } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type DeliveryChannel,
  type SuppressionScope,
  isDeliveryChannel,
  isSuppressionScope,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne } from './sql.js';

/**
 * The Suppression repository (FIX-ENG-001 decisions D-1, D-10). A suppression is an immutable record
 * that a user must not be messaged on a channel: append only. No lift operation exists yet: an
 * interim, fail-closed choice (specification section 17: never broaden contact eligibility), not a
 * decided rule; who may lift one and what it attaches to are OD-ENG-001-03. It names its subject by user reference and channel, never an
 * address or a hash of one (OD-W7-14 with counsel; FIX-ID-008 owns addresses).
 */

const COLUMNS = 'id, user_id, channel, reason_code, scope, effective_at, created_at';

interface SuppressionRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly channel: DeliveryChannel;
  readonly reason_code: string;
  readonly scope: SuppressionScope;
  readonly effective_at: Date;
  readonly created_at: Date;
}

const toSuppression = (row: SuppressionRow): Suppression =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    channel: row.channel,
    reasonCode: row.reason_code,
    scope: row.scope,
    effectiveAt: row.effective_at,
    createdAt: row.created_at,
  });

export function createSuppressionRepository(): SuppressionRepository {
  return Object.freeze<SuppressionRepository>({
    async createSuppression(tx: Transaction, input) {
      const operation = 'createSuppression';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(isDeliveryChannel(input.channel), operation, 'channel', 'IN_APP or EMAIL');
      assertThat(isCode(input.reasonCode), operation, 'reasonCode', 'an upper-case code');
      assertThat(isDate(input.effectiveAt), operation, 'effectiveAt', 'a valid Date');
      // FIX-ENG-007 D-9: every writer before the unsubscribe link suppresses ALL
      const scope = input.scope ?? 'ALL';
      assertThat(isSuppressionScope(scope), operation, 'scope', 'ALL or MARKETING');
      const row = await insertOne<SuppressionRow>(
        tx,
        operation,
        `INSERT INTO engagement.suppressions (id, user_id, channel, reason_code, scope, effective_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
        [id, input.userId, input.channel, input.reasonCode, scope, input.effectiveAt],
      );
      return toSuppression(row);
    },

    async listSuppressions(tx: Transaction, userId) {
      assertTransaction(tx, 'listSuppressions');
      assertThat(isUuid(userId), 'listSuppressions', 'userId', 'a lowercase uuid');
      const { rows } = await tx.query<SuppressionRow>(
        `SELECT ${COLUMNS} FROM engagement.suppressions WHERE user_id = $1
         ORDER BY effective_at, id`,
        [userId],
      );
      return Object.freeze(rows.map(toSuppression));
    },

    async loadSuppression(tx: Transaction, id) {
      assertTransaction(tx, 'loadSuppression');
      assertThat(isUuid(id), 'loadSuppression', 'id', 'a lowercase uuid');
      const { rows } = await tx.query<SuppressionRow>(
        `SELECT ${COLUMNS} FROM engagement.suppressions WHERE id = $1`,
        [id],
      );
      const row = rows[0];
      return row === undefined ? undefined : toSuppression(row);
    },
  });
}

export const suppressionRepository: SuppressionRepository = createSuppressionRepository();
