import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import type {
  AttentionItemRepository,
  CatalogReferenceRepository,
  ExternalIdentifierRepository,
  IntegrationRepository,
  PartnerRepository,
  WebhookDeliveryRepository,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  EVENT_OF_RECORD,
  NO_EVENT,
  type TransitionContext,
  type TransitionSink,
} from '../ports/transition-sink.js';
import {
  type EventContext,
  externalCatalogSyncedEvent,
  externalIdentifierMappedEvent,
  integrationActivatedEvent,
  integrationConfiguredEvent,
  integrationDegradedEvent,
  integrationDisabledEvent,
  partnerCreatedEvent,
  webhookDeliveryFailedEvent,
} from './ecosystem-events.js';

/**
 * The transactional outbox writer of FIX-ECO-004 (plan decisions D-1, D-14): it replaces the pending
 * sink of FIX-ECO-002 (D-12). For every record a command hands over it reads the saved row inside
 * the caller's transaction (the `ecosystem` schema only, through this domain's own repositories) and
 * appends the event `EVENT_OF_RECORD` names in that same transaction, so a rolled-back command writes
 * no event and a failing append rolls the state change back (a failure here is never caught). A
 * record the table does not hold is a `TypeError`.
 *
 * Every move into `FAILED_FINAL` is also flagged for a person (OD-W10-14 A; plan D-14): one
 * `ecosystem.attention_items` row of kind `DELIVERY_FAILED_FINAL` under the delivery's id with the
 * closed final reason, and one audit row, in the same transaction as the move and its event.
 */

export interface SinkReaders {
  readonly partners: Pick<PartnerRepository, 'loadPartner'>;
  readonly integrations: Pick<IntegrationRepository, 'loadIntegration'>;
  readonly identifiers: Pick<ExternalIdentifierRepository, 'loadExternalIdentifier'>;
  readonly catalog: Pick<CatalogReferenceRepository, 'loadCatalogReference'>;
  readonly deliveries: Pick<WebhookDeliveryRepository, 'loadDelivery'>;
  readonly attention: Pick<AttentionItemRepository, 'raiseAttentionItem'>;
}

/** The audit action of a raised attention item (plan D-14). */
export const ATTENTION_RAISED_ACTION = 'ecosystem.attention-item.raised';

const missing = (record: TransitionRecord, what: string): TypeError =>
  new TypeError(`${record.aggregate}:${record.operation}: the ${what} is not in the transaction`);

async function eventOf(
  readers: SinkReaders,
  tx: Transaction,
  record: TransitionRecord,
  context: EventContext,
): Promise<OutboxEventInput | undefined> {
  const key = `${record.aggregate}:${record.operation}`;
  const announced = EVENT_OF_RECORD[key];
  if (announced === undefined) {
    throw new TypeError(`the transition ${key} has no entry in the event table (FIX-ECO-004 D-1)`);
  }
  if (announced === NO_EVENT) return undefined;
  switch (announced) {
    case 'PARTNER_CREATED': {
      const partner = await readers.partners.loadPartner(tx, record.aggregateId);
      if (partner === undefined) throw missing(record, 'partner');
      return partnerCreatedEvent(context, partner);
    }
    case 'EXTERNAL_IDENTIFIER_MAPPED': {
      const identifier = await readers.identifiers.loadExternalIdentifier(tx, record.aggregateId);
      if (identifier === undefined) throw missing(record, 'external identifier');
      return externalIdentifierMappedEvent(context, identifier);
    }
    case 'EXTERNAL_CATALOG_SYNCED': {
      const reference = await readers.catalog.loadCatalogReference(tx, record.aggregateId);
      if (reference === undefined) throw missing(record, 'catalogue reference');
      return externalCatalogSyncedEvent(context, reference);
    }
    case 'WEBHOOK_DELIVERY_FAILED': {
      const delivery = await readers.deliveries.loadDelivery(tx, record.aggregateId);
      if (delivery === undefined) throw missing(record, 'delivery');
      return webhookDeliveryFailedEvent(context, record, delivery);
    }
    default:
      break;
  }
  const integration = await readers.integrations.loadIntegration(tx, record.aggregateId);
  if (integration === undefined) throw missing(record, 'integration');
  switch (announced) {
    case 'INTEGRATION_CONFIGURED':
      return integrationConfiguredEvent(context, record, integration);
    case 'INTEGRATION_ACTIVATED':
      return integrationActivatedEvent(context, record, integration);
    case 'INTEGRATION_DEGRADED':
      return integrationDegradedEvent(context, record, integration);
    case 'INTEGRATION_DISABLED':
      return integrationDisabledEvent(context, record, integration);
    default:
      throw new TypeError(`${key}: no builder for ${announced}`);
  }
}

export function createOutboxTransitionSink(options: {
  readonly outbox: Outbox;
  readonly readers: SinkReaders;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
}): TransitionSink {
  const { outbox, readers, audit } = options;
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError('createOutboxTransitionSink: outbox must provide append');
  }
  const flag = async (
    tx: Transaction,
    record: TransitionRecord,
    event: OutboxEventInput,
    context: TransitionContext,
  ): Promise<void> => {
    const payload = event.payload as Readonly<Record<string, unknown>>;
    const { item, raised } = await readers.attention.raiseAttentionItem(tx, {
      kind: 'DELIVERY_FAILED_FINAL',
      partnerId: String(payload.partner_id),
      integrationId: String(payload.integration_id),
      subjectId: record.aggregateId,
      reasonCode: String(payload.final_reason),
      raisedAt: event.occurred_at,
    });
    if (!raised) return;
    await audit(tx, {
      actor: context.actor,
      action: ATTENTION_RAISED_ACTION,
      resource: { type: 'webhook_delivery', id: record.aggregateId },
      after: { attention_item_id: item.id, kind: item.kind, reason_code: item.reasonCode },
    });
  };
  return Object.freeze({
    kind: 'OUTBOX' as const,
    async record(
      tx: Transaction,
      records: readonly TransitionRecord[],
      context: TransitionContext,
    ): Promise<void> {
      for (const record of records) {
        const event = await eventOf(readers, tx, record, { actor: context.actor });
        if (event === undefined) continue;
        // never caught: a failing append rolls the state change back (AC-1 atomicity)
        await outbox.append(tx, event);
        if (record.aggregate === 'WebhookDelivery') await flag(tx, record, event, context);
      }
    },
  });
}
