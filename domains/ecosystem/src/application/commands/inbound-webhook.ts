import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { AppError } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import type { Integration, Partner } from '../../domain/aggregates/model.js';
import { ECOSYSTEM_INBOUND_NOT_ACCEPTED } from '../../domain/errors/ecosystem-rule-errors.js';
import {
  assertExternalProvenance,
  assertInboundAccepted,
  inboundEventKey,
  isOperatingIntegration,
} from '../../domain/state-machines/invariant-rules.js';
import { isExternalToken, isLabel, isRecord } from '../../domain/value-objects/checks.js';
import {
  type EcosystemRuntime,
  type SystemActor,
  auditChange,
  creationRecord,
  handOver,
  observed,
} from './runtime.js';

const INBOUND_OPERATION = 'RecordInboundWebhook';

/**
 * `RecordInboundWebhook` (specification section 7; FIX-ECO-002 plan D-11; OD-W10-10 A): the recorder
 * the FIX-ECO-006 ingress (`/webhooks/integrations/<partner>`) calls in the receipt's transaction,
 * after the partner's verifier proved the delivery and the pipeline deduplicated it by the partner's
 * event id. It changes only `ecosystem` state.
 *
 * **The record (G-ECO-001-3).** No new table: the ingress receipt marker is the deduplication record
 * (a replay never reaches `record`, so it changes nothing), the `ecosystem` row it changes keeps its
 * provenance with Fixora's sync time, and one audit row `ecosystem.inbound-webhook.recorded` names the
 * partner, the integration, the event type and the outcome, never the external id or the payload. No
 * payload is stored (OD-W10-04 A, OD-W10-07 B).
 *
 * **What an inbound event may do (closed).** `external_identifier.synced` moves the source version
 * of a mapping staff already made (`MapExternalIdentifier`); `catalog_reference.synced` records a
 * catalogue reference (OD-W10-05 A: source, id, version only). Any other type, a malformed body or
 * an unknown mapping is recorded `REJECTED` with a closed reason and answered normally: a thrown
 * error would roll the receipt back and make the partner retry a delivery that can never apply.
 */

export const INBOUND_WEBHOOK_ACTOR_KEY = 'ecosystem.inbound-webhook';
export const INBOUND_RECORDED_ACTION = 'ecosystem.inbound-webhook.recorded';

export const INBOUND_EVENT_TYPES = Object.freeze([
  'external_identifier.synced',
  'catalog_reference.synced',
] as const);

export const INBOUND_REJECTIONS = Object.freeze([
  'EVENT_TYPE_UNKNOWN',
  'PAYLOAD_INVALID',
  'IDENTIFIER_NOT_MAPPED',
] as const);
type InboundRejection = (typeof INBOUND_REJECTIONS)[number];
type InboundOutcome = 'APPLIED' | 'NOT_NEWER' | 'REJECTED';

/** The verified event the ingress hands over (`VerifiedWebhook` of `@fixora/platform-webhooks`). */
export interface InboundEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly payload: JsonValue;
}

export interface InboundWebhookRecorder {
  accepting(tx: Transaction): Promise<boolean>;
  record(tx: Transaction, event: InboundEvent): Promise<void>;
}

const INTEGRATION_PAGE = 100;

/** The partner's integration through the composed adapter that operates now, or `undefined`. */
async function operatingIntegration(
  runtime: EcosystemRuntime,
  tx: Transaction,
  partnerKey: string,
  adapterKey: string,
): Promise<{ readonly partner: Partner; readonly integration: Integration } | undefined> {
  const partner = await runtime.partners.findPartnerByKey(tx, partnerKey);
  if (partner === undefined) return undefined;
  // every integration of the partner, page by page: an operating one past the first page counts
  let after: string | undefined;
  for (;;) {
    const page =
      (await runtime.integrations.listIntegrations(tx, {
        limit: INTEGRATION_PAGE,
        partnerId: partner.id,
        ...(after === undefined ? {} : { after }),
      })) ?? [];
    const integration = page.find(
      (i) => i.adapterKey === adapterKey && isOperatingIntegration(i.state),
    );
    if (integration !== undefined) return { partner, integration };
    const last = page.at(-1);
    if (page.length < INTEGRATION_PAGE || last === undefined) return undefined;
    after = last.id;
  }
}

export function createInboundWebhookRecorder(
  runtime: EcosystemRuntime,
  options: {
    readonly partnerKey: string;
    readonly adapterKey: string;
    readonly systemActors?: SystemActorRegistry;
  },
): InboundWebhookRecorder {
  if (!isLabel(options.partnerKey) || !isLabel(options.adapterKey)) {
    throw new TypeError('createInboundWebhookRecorder: partnerKey and adapterKey are labels');
  }
  const actor: SystemActor = Object.freeze({
    type: 'system',
    id: systemActorId(INBOUND_WEBHOOK_ACTOR_KEY, options.systemActors ?? SYSTEM_ACTORS),
  });
  const name = INBOUND_OPERATION;

  return Object.freeze({
    async accepting(tx: Transaction): Promise<boolean> {
      return (
        (await operatingIntegration(runtime, tx, options.partnerKey, options.adapterKey)) !==
        undefined
      );
    },

    record(tx: Transaction, event: InboundEvent): Promise<void> {
      return observed(runtime, name, { type: 'Integration', id: undefined }, async () => {
        const found = await operatingIntegration(
          runtime,
          tx,
          options.partnerKey,
          options.adapterKey,
        );
        if (found === undefined) {
          // `accepting` answered in this transaction: refuse as the rule does (FIX-ECO-003 D-7)
          throw new AppError(ECOSYSTEM_INBOUND_NOT_ACCEPTED, {
            details: { reason: 'INTEGRATION_NOT_OPERATING' },
          });
        }
        const { partner, integration } = found;
        assertInboundAccepted(integration);
        inboundEventKey(partner.id, event.eventId);
        const syncedAt = runtime.clock();
        const outcome = await apply(runtime, tx, actor, partner, event, syncedAt);
        await auditChange(runtime, tx, {
          actor,
          action: INBOUND_RECORDED_ACTION,
          resource: { type: 'integration', id: integration.id },
          before: null,
          after: {
            partner_id: partner.id,
            event_type: isInboundType(event.eventType) ? event.eventType : 'UNKNOWN',
            outcome: outcome.outcome,
            reason: outcome.reason ?? null,
          },
        });
      });
    },
  });
}

const isInboundType = (value: unknown): value is (typeof INBOUND_EVENT_TYPES)[number] =>
  typeof value === 'string' && (INBOUND_EVENT_TYPES as readonly string[]).includes(value);

const rejected = (reason: InboundRejection) => Object.freeze({ outcome: 'REJECTED', reason });

async function apply(
  runtime: EcosystemRuntime,
  tx: Transaction,
  actor: SystemActor,
  partner: Partner,
  event: InboundEvent,
  syncedAt: Date,
): Promise<{ readonly outcome: InboundOutcome; readonly reason?: InboundRejection }> {
  if (!isInboundType(event.eventType)) return rejected('EVENT_TYPE_UNKNOWN');
  const data = event.payload;
  if (!isRecord(data)) return rejected('PAYLOAD_INVALID');
  const provenance = {
    externalSource: data.external_source,
    externalId: data.external_id,
    sourceVersion: data.source_version,
    lastSyncedAt: syncedAt,
  };
  if (
    !isLabel(provenance.externalSource) ||
    !isExternalToken(provenance.externalId) ||
    !isExternalToken(provenance.sourceVersion)
  ) {
    return rejected('PAYLOAD_INVALID');
  }
  assertExternalProvenance(provenance);
  const source = provenance.externalSource;
  const externalId = provenance.externalId;
  const sourceVersion = provenance.sourceVersion;
  if (event.eventType === 'external_identifier.synced') {
    const mapped = await runtime.identifiers.resolveExternalIdentifier(
      tx,
      partner.id,
      source,
      externalId,
    );
    if (mapped === undefined) return rejected('IDENTIFIER_NOT_MAPPED');
    if (mapped.sourceVersion === sourceVersion) return { outcome: 'NOT_NEWER' };
    const synced = await runtime.identifiers.recordIdentifierSync(tx, {
      id: mapped.id,
      sourceVersion,
      lastSyncedAt: syncedAt,
    });
    return { outcome: synced?.applied === true ? 'APPLIED' : 'NOT_NEWER' };
  }
  const stored = await runtime.catalog.findCatalogReference(tx, partner.id, source, externalId);
  if (stored?.sourceVersion === sourceVersion) {
    return { outcome: 'NOT_NEWER' };
  }
  const result = await runtime.catalog.recordCatalogReference(tx, {
    partnerId: partner.id,
    externalSource: source,
    externalId,
    sourceVersion,
    lastSyncedAt: syncedAt,
  });
  if (!result.applied) return { outcome: 'NOT_NEWER' };
  // the same per-reference record as SyncExternalCatalog hands over, under the reference's id
  await handOver(
    runtime,
    tx,
    INBOUND_OPERATION,
    [creationRecord('ExternalCatalogReference', 'recordInboundWebhook', result.value.id)],
    actor,
  );
  return { outcome: 'APPLIED' };
}
