import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Attribution, AttributionRepository } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The Attribution repository (FIX-GROW-001 decisions D-1, D-12; invariant 5). An attribution is a
 * derived fact, append only: it names the recipient and the canonical event observed by reference
 * and never touches the event's own record. One fact per event per recipient, recorded
 * idempotently for a redelivered event. No window, weight, credit or score (OD-W9-10 deferred).
 */

const COLUMNS =
  'id, campaign_recipient_id, source_event_id, source_event_type, occurred_at, created_at';

interface AttributionRow extends QueryRow {
  readonly id: string;
  readonly campaign_recipient_id: string;
  readonly source_event_id: string;
  readonly source_event_type: string;
  readonly occurred_at: Date;
  readonly created_at: Date;
}

const toAttribution = (row: AttributionRow): Attribution =>
  Object.freeze({
    id: row.id,
    campaignRecipientId: row.campaign_recipient_id,
    sourceEventId: row.source_event_id,
    sourceEventType: row.source_event_type,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  });

export function createAttributionRepository(): AttributionRepository {
  return Object.freeze<AttributionRepository>({
    async recordAttribution(tx: Transaction, input) {
      const operation = 'recordAttribution';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.campaignRecipientId),
        operation,
        'campaignRecipientId',
        'a lowercase uuid',
      );
      assertThat(isUuid(input.sourceEventId), operation, 'sourceEventId', 'a lowercase uuid');
      assertThat(
        isCode(input.sourceEventType),
        operation,
        'sourceEventType',
        'an upper-case event type',
      );
      assertThat(isDate(input.occurredAt), operation, 'occurredAt', 'a valid Date');
      const inserted = (
        await write<AttributionRow>(
          tx,
          `INSERT INTO growth.attributions
             (id, campaign_recipient_id, source_event_id, source_event_type, occurred_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ON CONSTRAINT attributions_event_key DO NOTHING
           RETURNING ${COLUMNS}`,
          [
            id,
            input.campaignRecipientId,
            input.sourceEventId,
            input.sourceEventType,
            input.occurredAt,
          ],
        )
      ).rows[0];
      if (inserted !== undefined)
        return Object.freeze({ attribution: toAttribution(inserted), created: true });
      const existing = (
        await tx.query<AttributionRow>(
          `SELECT ${COLUMNS} FROM growth.attributions
           WHERE campaign_recipient_id = $1 AND source_event_id = $2`,
          [input.campaignRecipientId, input.sourceEventId],
        )
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ attribution: toAttribution(existing), created: false });
    },

    async listAttributions(tx: Transaction, campaignRecipientId) {
      const operation = 'listAttributions';
      assertTransaction(tx, operation);
      assertThat(isUuid(campaignRecipientId), operation, 'campaignRecipientId', 'a lowercase uuid');
      const { rows } = await tx.query<AttributionRow>(
        `SELECT ${COLUMNS} FROM growth.attributions
         WHERE campaign_recipient_id = $1 ORDER BY occurred_at, id`,
        [campaignRecipientId],
      );
      return Object.freeze(rows.map(toAttribution));
    },
  });
}

export const attributionRepository: AttributionRepository = createAttributionRepository();
