import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { WebhookDelivery, WebhookDeliveryRepository } from '../../domain/aggregates/model.js';
import { ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND } from '../../domain/errors/ecosystem-errors.js';
import {
  assertThat,
  isRecord,
  isDate,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type EntitlementKey,
  type WebhookDeliveryState,
  isEntitlementKey,
  isWebhookDeliveryState,
} from '../../domain/value-objects/vocabulary.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import { assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The WebhookDelivery repository (FIX-ECO-001 decisions D-1, D-9; invariants 3 and 6). One delivery
 * per event per endpoint: `createDeliveryForEvent` inserts with `ON CONFLICT DO NOTHING` on
 * `webhook_deliveries_event_key` and returns the existing delivery with `created: false`, so a
 * duplicate consumer delivery never aborts its transaction (the FIX-ENG-001 review m2 lesson). The
 * schema holds the chain by composite keys: the endpoint belongs to the integration, the integration
 * to the partner, and the entitlement to the same partner for the same event type. That the
 * entitlement is current when the delivery is created is FIX-ECO-003's rule (`assertDeliveryCreatable`)
 * and FIX-ECO-004's call. A state is saved only from a change a FIX-ECO-003 operation minted (its
 * decision D-2). No payload is stored (OD-W10-04 A; the contract is FIX-ECO-004's).
 */

const COLUMNS = `id, partner_id, integration_id, webhook_endpoint_id, partner_entitlement_id,
  event_type, source_event_id, state, state_changed_at, version, attempts_made, last_attempted_at,
  next_attempt_at, subject_integration_id, source_occurred_at, created_at, updated_at`;

interface DeliveryRow extends QueryRow {
  readonly id: string;
  readonly partner_id: string;
  readonly integration_id: string;
  readonly webhook_endpoint_id: string;
  readonly partner_entitlement_id: string;
  readonly event_type: EntitlementKey;
  readonly source_event_id: string;
  readonly state: WebhookDeliveryState;
  readonly state_changed_at: Date;
  readonly version: number;
  readonly attempts_made: number;
  readonly last_attempted_at: Date | null;
  readonly next_attempt_at: Date | null;
  readonly subject_integration_id: string | null;
  readonly source_occurred_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toDelivery = (row: DeliveryRow): WebhookDelivery =>
  Object.freeze({
    id: row.id,
    partnerId: row.partner_id,
    integrationId: row.integration_id,
    webhookEndpointId: row.webhook_endpoint_id,
    partnerEntitlementId: row.partner_entitlement_id,
    eventType: row.event_type,
    sourceEventId: row.source_event_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    version: row.version,
    attemptsMade: row.attempts_made,
    lastAttemptedAt: row.last_attempted_at,
    nextAttemptAt: row.next_attempt_at,
    subjectIntegrationId: row.subject_integration_id,
    sourceOccurredAt: row.source_occurred_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM ecosystem.webhook_deliveries WHERE id = $1`;
// FIX-ECO-004: the retry time moves with the state in the same statement (set only into RETRYING)
const SAVE_SQL = `UPDATE ecosystem.webhook_deliveries SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, next_attempt_at = $4, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 RETURNING version`;
const ATTEMPT_SQL = `UPDATE ecosystem.webhook_deliveries SET
  attempts_made = attempts_made + 1, last_attempted_at = $3, updated_at = now(),
  version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM ecosystem.webhook_deliveries WHERE id = $1';

export function createWebhookDeliveryRepository(): WebhookDeliveryRepository {
  return Object.freeze<WebhookDeliveryRepository>({
    async createDeliveryForEvent(tx: Transaction, input) {
      const operation = 'createDeliveryForEvent';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      for (const field of [
        'partnerId',
        'integrationId',
        'webhookEndpointId',
        'partnerEntitlementId',
        'sourceEventId',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(
        isEntitlementKey(input.eventType),
        operation,
        'eventType',
        'an Ecosystem event type',
      );
      assertThat(
        isUuid(input.subjectIntegrationId),
        operation,
        'subjectIntegrationId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.sourceOccurredAt), operation, 'sourceOccurredAt', 'a valid Date');
      const inserted = (
        await write<DeliveryRow>(
          tx,
          `INSERT INTO ecosystem.webhook_deliveries
             (id, partner_id, integration_id, webhook_endpoint_id, partner_entitlement_id,
              event_type, source_event_id, subject_integration_id, source_occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT ON CONSTRAINT webhook_deliveries_event_key DO NOTHING
           RETURNING ${COLUMNS}`,
          [
            id,
            input.partnerId,
            input.integrationId,
            input.webhookEndpointId,
            input.partnerEntitlementId,
            input.eventType,
            input.sourceEventId,
            input.subjectIntegrationId,
            input.sourceOccurredAt,
          ],
        )
      ).rows[0];
      if (inserted !== undefined)
        return Object.freeze({ delivery: toDelivery(inserted), created: true });
      const existing = (
        await tx.query<DeliveryRow>(
          `SELECT ${COLUMNS} FROM ecosystem.webhook_deliveries
           WHERE webhook_endpoint_id = $1 AND source_event_id = $2`,
          [input.webhookEndpointId, input.sourceEventId],
        )
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ delivery: toDelivery(existing), created: false });
    },

    async loadDelivery(tx: Transaction, id) {
      assertTransaction(tx, 'loadDelivery');
      assertThat(isUuid(id), 'loadDelivery', 'id', 'a lowercase uuid');
      const row = (await tx.query<DeliveryRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toDelivery(row);
    },

    async saveDeliveryState(tx: Transaction, change, schedule) {
      const operation = 'saveDeliveryState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isWebhookDeliveryState(change.state), operation, 'state', 'a delivery state');
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      // a retry is scheduled exactly when the move is into RETRYING
      assertThat(
        change.state === 'RETRYING'
          ? isRecord(schedule) && isDate(schedule.nextAttemptAt)
          : schedule === undefined,
        operation,
        'schedule',
        'the next attempt time exactly for a move into RETRYING',
      );
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [change.id, change.state, change.version, schedule?.nextAttemptAt ?? null],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND,
      });
      const row = (await tx.query<DeliveryRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toDelivery(row);
    },

    async recordDeliveryAttempt(tx: Transaction, deliveryId, expectedVersion, attemptedAt) {
      const operation = 'recordDeliveryAttempt';
      assertTransaction(tx, operation);
      assertThat(isUuid(deliveryId), operation, 'deliveryId', 'a lowercase uuid');
      assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isDate(attemptedAt), operation, 'attemptedAt', 'a valid Date');
      await saveVersioned(tx, {
        id: deliveryId,
        updateSql: ATTEMPT_SQL,
        updateParams: [deliveryId, expectedVersion, attemptedAt],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND,
      });
      const row = (await tx.query<DeliveryRow>(SELECT_SQL, [deliveryId])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toDelivery(row);
    },

    async listDueDeliveries(tx: Transaction, query) {
      const operation = 'listDueDeliveries';
      assertTransaction(tx, operation);
      assertThat(isRecord(query), operation, 'query', 'an object');
      assertThat(
        (['PENDING', 'RETRYING'] as readonly unknown[]).includes(query.state),
        operation,
        'state',
        'PENDING or RETRYING',
      );
      assertThat(isDate(query.now), operation, 'now', 'a valid Date');
      assertThat(
        typeof query.limit === 'number' && Number.isSafeInteger(query.limit) && query.limit >= 1,
        operation,
        'limit',
        'a positive integer',
      );
      assertThat(
        typeof query.perIntegration === 'number' &&
          Number.isSafeInteger(query.perIntegration) &&
          query.perIntegration >= 1,
        operation,
        'perIntegration',
        'a positive integer',
      );
      assertThat(
        Array.isArray(query.adapterKeys) &&
          query.adapterKeys.every((key) => typeof key === 'string' && key !== ''),
        operation,
        'adapterKeys',
        'a list of adapter labels',
      );
      // nothing can be attempted without a composed adapter (D-11): such rows are never read
      if (query.adapterKeys.length === 0) return Object.freeze([]);
      // OD-W10-16 A: fair per integration. Every due integration's first `perIntegration` rows only,
      // ranked so each integration's first row comes before anyone's second; a backlog of one
      // integration (a partner down, or many events) cannot fill the page and starve another.
      const due =
        query.state === 'PENDING'
          ? { condition: '', order: 'd.created_at, d.id', outer: 'created_at, id' }
          : {
              condition: ' AND d.next_attempt_at <= $5',
              order: 'd.next_attempt_at, d.id',
              outer: 'next_attempt_at, id',
            };
      const { rows } = await tx.query<DeliveryRow>(
        `SELECT ${COLUMNS} FROM (
           SELECT d.*, ROW_NUMBER() OVER (PARTITION BY d.integration_id ORDER BY ${due.order})
                    AS integration_rank
           FROM ecosystem.webhook_deliveries d
           JOIN ecosystem.integrations i ON i.id = d.integration_id
           WHERE d.state = $1 AND i.adapter_key = ANY($2::text[])${due.condition}
         ) due
         WHERE integration_rank <= $3
         ORDER BY integration_rank, ${due.outer}
         LIMIT $4`,
        query.state === 'PENDING'
          ? [query.state, [...query.adapterKeys], query.perIntegration, query.limit]
          : [query.state, [...query.adapterKeys], query.perIntegration, query.limit, query.now],
      );
      return Object.freeze(rows.map(toDelivery));
    },
  });
}

export const webhookDeliveryRepository: WebhookDeliveryRepository =
  createWebhookDeliveryRepository();
