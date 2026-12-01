import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { WebhookDelivery, WebhookDeliveryRepository } from '../../domain/aggregates/model.js';
import { ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND } from '../../domain/errors/ecosystem-errors.js';
import {
  assertThat,
  isRecord,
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
  event_type, source_event_id, state, state_changed_at, version, created_at, updated_at`;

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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM ecosystem.webhook_deliveries WHERE id = $1`;
const SAVE_SQL = `UPDATE ecosystem.webhook_deliveries SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 RETURNING version`;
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
      const inserted = (
        await write<DeliveryRow>(
          tx,
          `INSERT INTO ecosystem.webhook_deliveries
             (id, partner_id, integration_id, webhook_endpoint_id, partner_entitlement_id,
              event_type, source_event_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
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

    async saveDeliveryState(tx: Transaction, change) {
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
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [change.id, change.state, change.version],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND,
      });
      const row = (await tx.query<DeliveryRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toDelivery(row);
    },
  });
}

export const webhookDeliveryRepository: WebhookDeliveryRepository =
  createWebhookDeliveryRepository();
