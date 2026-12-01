import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { AttentionItem, AttentionItemRepository } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { type AttentionKind, isAttentionKind } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The AttentionItem repository (FIX-ECO-004 plan D-14; OD-W10-14 A): an item needing a person, one
 * per kind, subject and reason (`attention_items_open_key`), append only. `raiseAttentionItem` inserts with
 * `ON CONFLICT DO NOTHING`, so a job that finds the same thing on every run raises it once and its
 * transaction stays usable. The conflict target is left unnamed on purpose: the statement then
 * matches the open key whether it is the full index of 0121 or the partial index FIX-ECO-005
 * makes of it, so this code keeps working across that migration (review of FIX-ECO-005). Closed kinds and reason codes, ids only: no address, no partner wording,
 * no person. The staff list and the resolution are FIX-ECO-005's (plan D-15).
 */

const COLUMNS = `id, kind, partner_id, integration_id, subject_id, reason_code, raised_at, created_at`;

interface AttentionRow extends QueryRow {
  readonly id: string;
  readonly kind: AttentionKind;
  readonly partner_id: string;
  readonly integration_id: string | null;
  readonly subject_id: string;
  readonly reason_code: string;
  readonly raised_at: Date;
  readonly created_at: Date;
}

const toItem = (row: AttentionRow): AttentionItem =>
  Object.freeze({
    id: row.id,
    kind: row.kind,
    partnerId: row.partner_id,
    integrationId: row.integration_id,
    subjectId: row.subject_id,
    reasonCode: row.reason_code,
    raisedAt: row.raised_at,
    createdAt: row.created_at,
  });

export function createAttentionItemRepository(): AttentionItemRepository {
  return Object.freeze<AttentionItemRepository>({
    async raiseAttentionItem(tx: Transaction, input) {
      const operation = 'raiseAttentionItem';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isAttentionKind(input.kind), operation, 'kind', 'an attention kind');
      assertThat(isUuid(input.partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(
        input.integrationId === null || isUuid(input.integrationId),
        operation,
        'integrationId',
        'a lowercase uuid or null',
      );
      assertThat(isUuid(input.subjectId), operation, 'subjectId', 'a lowercase uuid');
      assertThat(isCode(input.reasonCode), operation, 'reasonCode', 'an upper-case code');
      assertThat(isDate(input.raisedAt), operation, 'raisedAt', 'a valid Date');
      const inserted = (
        await write<AttentionRow>(
          tx,
          `INSERT INTO ecosystem.attention_items
             (id, kind, partner_id, integration_id, subject_id, reason_code, raised_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT DO NOTHING
           RETURNING ${COLUMNS}`,
          [
            randomUUID(),
            input.kind,
            input.partnerId,
            input.integrationId,
            input.subjectId,
            input.reasonCode,
            input.raisedAt,
          ],
        )
      ).rows[0];
      if (inserted !== undefined) return Object.freeze({ item: toItem(inserted), raised: true });
      const open = (
        await tx.query<AttentionRow>(
          `SELECT ${COLUMNS} FROM ecosystem.attention_items WHERE kind = $1 AND subject_id = $2 AND reason_code = $3`,
          [input.kind, input.subjectId, input.reasonCode],
        )
      ).rows[0];
      if (open === undefined) throw new Error(`${operation}: the open item cannot be read`);
      return Object.freeze({ item: toItem(open), raised: false });
    },

    async listAttentionItems(tx: Transaction, query) {
      const operation = 'listAttentionItems';
      assertTransaction(tx, operation);
      assertThat(isRecord(query), operation, 'query', 'an object');
      assertThat(
        typeof query.limit === 'number' && Number.isSafeInteger(query.limit) && query.limit >= 1,
        operation,
        'limit',
        'a positive integer',
      );
      const { rows } = await tx.query<AttentionRow>(
        `SELECT ${COLUMNS} FROM ecosystem.attention_items ORDER BY raised_at, id LIMIT $1`,
        [query.limit],
      );
      return Object.freeze(rows.map(toItem));
    },
  });
}

export const attentionItemRepository: AttentionItemRepository = createAttentionItemRepository();
