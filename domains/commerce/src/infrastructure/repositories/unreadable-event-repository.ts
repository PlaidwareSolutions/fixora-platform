import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { UnreadableEventRepository } from '../../domain/aggregates/model.js';
import {
  assertThat,
  isProvider,
  isProviderReference,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, insertOne } from './sql.js';

/**
 * G-COM-006-3 (migration `0178`): the provider's events Fixora could not read, by their labels only, and
 * the item that lists them. The table is append only. Nothing here is logged.
 */

const EVENT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const EVENT_TYPE = /^[a-z][a-z0-9_.]{0,99}$/;

const assertEvent = (
  operation: string,
  event: { readonly provider: string; readonly eventId: string; readonly eventType: string },
): void => {
  assertThat(isProvider(event.provider), operation, 'provider', 'a provider key');
  assertThat(EVENT_ID.test(event.eventId), operation, 'eventId', 'an event id');
  assertThat(EVENT_TYPE.test(event.eventType), operation, 'eventType', 'an event type');
};

interface PlaceRow extends QueryRow {
  readonly known: boolean;
  readonly item_id: string | null;
  readonly listed: number;
  readonly listed_of_type: number;
}

interface ListedRow extends QueryRow {
  readonly reconciliation_item_id: string;
  readonly provider_event_id: string;
  readonly event_type: string;
  readonly provider_account_reference: string;
}

export const unreadableEventRepository: UnreadableEventRepository =
  Object.freeze<UnreadableEventRepository>({
    async lockUnreadableEvents(tx: Transaction, provider) {
      const operation = 'lockUnreadableEvents';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      // no row exists to lock before the first item
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `commerce.unreadable-provider-event:${provider}`,
      ]);
    },

    async placeOfUnreadableEvent(tx: Transaction, event) {
      const operation = 'placeOfUnreadableEvent';
      assertTransaction(tx, operation);
      assertEvent(operation, event);
      const row = (
        await tx.query<PlaceRow>(
          `WITH open_item AS (
             SELECT i.id FROM commerce.reconciliation_items i
              WHERE i.status = 'OPEN' AND EXISTS (
                SELECT 1 FROM commerce.unreadable_provider_events u
                 WHERE u.reconciliation_item_id = i.id AND u.provider = $1)
              ORDER BY i.detected_at, i.id LIMIT 1)
           SELECT EXISTS (SELECT 1 FROM commerce.unreadable_provider_events
                           WHERE provider = $1 AND provider_event_id = $2) AS known,
                  (SELECT id FROM open_item) AS item_id,
                  count(u.provider_event_id)::int AS listed,
                  count(u.provider_event_id) FILTER (WHERE u.event_type = $3)::int AS listed_of_type
             FROM commerce.unreadable_provider_events u
            WHERE u.reconciliation_item_id = (SELECT id FROM open_item)`,
          [event.provider, event.eventId, event.eventType],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the database gave no answer`);
      return Object.freeze({
        known: row.known,
        openItemId: row.item_id ?? undefined,
        listed: row.listed,
        listedOfType: row.listed_of_type,
      });
    },

    async touchOpenItem(tx: Transaction, reconciliationItemId) {
      const operation = 'touchOpenItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
      const { rows } = await tx.query<{ readonly id: string } & QueryRow>(
        `UPDATE commerce.reconciliation_items SET version = version + 1, updated_at = now()
          WHERE id = $1 AND status = 'OPEN' RETURNING id`,
        [reconciliationItemId],
      );
      return rows.length === 1;
    },

    async recordUnreadableEvent(tx: Transaction, event) {
      const operation = 'recordUnreadableEvent';
      assertTransaction(tx, operation);
      assertEvent(operation, event);
      assertThat(
        isProviderReference(event.accountReference),
        operation,
        'accountReference',
        'a provider reference',
      );
      assertThat(
        isUuid(event.reconciliationItemId),
        operation,
        'reconciliationItemId',
        'a lowercase uuid',
      );
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.unreadable_provider_events
           (provider, provider_event_id, event_type, provider_account_reference, reconciliation_item_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING provider_event_id`,
        [
          event.provider,
          event.eventId,
          event.eventType,
          event.accountReference,
          event.reconciliationItemId,
        ],
      );
    },

    async listUnreadableEvents(tx: Transaction, reconciliationItemIds) {
      const operation = 'listUnreadableEvents';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(reconciliationItemIds) &&
          reconciliationItemIds.length <= 51 &&
          reconciliationItemIds.every(isUuid),
        operation,
        'reconciliationItemIds',
        'at most 51 lowercase uuids',
      );
      if (reconciliationItemIds.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<ListedRow>(
        `SELECT reconciliation_item_id, provider_event_id, event_type, provider_account_reference
           FROM commerce.unreadable_provider_events
          WHERE reconciliation_item_id = ANY($1::uuid[])
          ORDER BY created_at, provider_event_id`,
        [[...reconciliationItemIds]],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            reconciliationItemId: row.reconciliation_item_id,
            eventId: row.provider_event_id,
            eventType: row.event_type,
            accountReference: row.provider_account_reference,
          }),
        ),
      );
    },
  });
