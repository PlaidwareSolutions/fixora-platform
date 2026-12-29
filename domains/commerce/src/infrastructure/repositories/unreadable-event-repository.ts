import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { UnreadableEventRepository } from '../../domain/aggregates/model.js';
import { assertThat, isProvider, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, insertOne } from './sql.js';

/**
 * G-COM-006-3 (migration `0180`): the provider's events Fixora could not read, by their labels only, and
 * the item that lists them. The table is append only. Nothing here is logged.
 */

const EVENT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{1,200}$/;
const EVENT_TYPE = /^[a-z][a-z0-9_.]{0,99}$/;

const isPageSize = (value: unknown): boolean =>
  Number.isSafeInteger(value) && Number(value) >= 1 && Number(value) <= 50;

const assertEvent = (
  operation: string,
  event: { readonly provider: string; readonly eventId: string },
): void => {
  assertThat(isProvider(event.provider), operation, 'provider', 'a provider key');
  assertThat(EVENT_ID.test(event.eventId), operation, 'eventId', 'an event id');
};

interface PlaceRow extends QueryRow {
  readonly known: boolean;
  readonly item_id: string | null;
}

interface ListedRow extends QueryRow {
  readonly reconciliation_item_id: string;
  readonly provider_event_id: string;
  readonly event_type: string;
  readonly provider_payee_reference: string;
  readonly payee_organization_id: string | null;
  readonly total: number;
}

const toListed = (row: ListedRow) =>
  Object.freeze({
    reconciliationItemId: row.reconciliation_item_id,
    eventId: row.provider_event_id,
    eventType: row.event_type,
    accountReference: row.provider_payee_reference,
    payeeOrganizationId: row.payee_organization_id,
    total: row.total,
  });

/** The events `u`, with the company Fixora holds the account for. */
const LISTED_FROM = `commerce.unreadable_provider_events u
  LEFT JOIN commerce.payee_provider_references r
    ON r.provider = u.provider AND r.provider_payee_reference = u.provider_payee_reference`;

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
          `SELECT EXISTS (SELECT 1 FROM commerce.unreadable_provider_events
                           WHERE provider = $1 AND provider_event_id = $2) AS known,
                  (SELECT i.id FROM commerce.reconciliation_items i
                    WHERE i.status = 'OPEN' AND EXISTS (
                      SELECT 1 FROM commerce.unreadable_provider_events u
                       WHERE u.reconciliation_item_id = i.id AND u.provider = $1)
                    ORDER BY i.detected_at, i.id LIMIT 1) AS item_id`,
          [event.provider, event.eventId],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the database gave no answer`);
      return Object.freeze({
        known: row.known,
        openItemId: row.item_id ?? undefined,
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
      assertThat(EVENT_TYPE.test(event.eventType), operation, 'eventType', 'an event type');
      assertThat(
        ACCOUNT.test(event.accountReference),
        operation,
        'accountReference',
        'an account id',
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
           (provider, provider_event_id, event_type, provider_payee_reference, reconciliation_item_id)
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

    async listUnreadableEvents(tx: Transaction, reconciliationItemIds, shown) {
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
      for (const bound of ['perType', 'perItem'] as const) {
        assertThat(isPageSize(shown[bound]), operation, bound, 'an integer from 1 to 50');
      }
      if (reconciliationItemIds.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<ListedRow>(
        `WITH of_item AS (
           SELECT u.reconciliation_item_id, u.provider_event_id, u.event_type,
                  u.provider_payee_reference, r.payee_organization_id, u.created_at,
                  count(*) OVER (PARTITION BY u.reconciliation_item_id)::int AS total,
                  row_number() OVER (PARTITION BY u.reconciliation_item_id, u.event_type
                    ORDER BY u.created_at, u.provider_event_id) AS of_type
             FROM ${LISTED_FROM}
            WHERE u.reconciliation_item_id = ANY($1::uuid[])),
         placed AS (
           SELECT *, row_number() OVER (PARTITION BY reconciliation_item_id
                    ORDER BY of_type, created_at, provider_event_id) AS place
             FROM of_item WHERE of_type <= $2)
         SELECT reconciliation_item_id, provider_event_id, event_type, provider_payee_reference,
                payee_organization_id, total
           FROM placed WHERE place <= $3
          ORDER BY created_at, provider_event_id`,
        [[...reconciliationItemIds], shown.perType, shown.perItem],
      );
      return Object.freeze(rows.map(toListed));
    },

    async pageUnreadableEvents(tx: Transaction, input) {
      const operation = 'pageUnreadableEvents';
      assertTransaction(tx, operation);
      const { reconciliationItemId, after, limit } = input;
      assertThat(
        isUuid(reconciliationItemId),
        operation,
        'reconciliationItemId',
        'a lowercase uuid',
      );
      assertThat(after === null || EVENT_ID.test(after), operation, 'after', 'an event id or null');
      assertThat(isPageSize(limit), operation, 'limit', 'an integer from 1 to 50');
      // an `after` that is no event of this item answers an empty page
      const { rows } = await tx.query<ListedRow>(
        `SELECT u.reconciliation_item_id, u.provider_event_id, u.event_type,
                u.provider_payee_reference, r.payee_organization_id,
                (SELECT count(*)::int FROM commerce.unreadable_provider_events
                  WHERE reconciliation_item_id = $1) AS total
           FROM ${LISTED_FROM}
          WHERE u.reconciliation_item_id = $1
            AND ($2::text IS NULL OR (u.created_at, u.provider_event_id) > (
              SELECT a.created_at, a.provider_event_id FROM commerce.unreadable_provider_events a
               WHERE a.reconciliation_item_id = $1 AND a.provider_event_id = $2))
          ORDER BY u.created_at, u.provider_event_id LIMIT $3`,
        [reconciliationItemId, after, limit],
      );
      return Object.freeze(rows.map(toListed));
    },
  });
