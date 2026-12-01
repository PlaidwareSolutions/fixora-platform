import { readFileSync } from 'node:fs';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  validateEvent,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createEcosystemWorker } from '../../contracts/application.js';
import { attentionItemRepository } from '../../infrastructure/repositories/attention-item-repository.js';
import { catalogReferenceRepository } from '../../infrastructure/repositories/catalog-reference-repository.js';
import {
  at,
  createIntegration,
  freshVariable,
  later,
  newId,
  refusal,
  useTestDatabase,
} from '../../infrastructure/repositories/ecosystem.test-support.js';
import { entitlementRepository } from '../../infrastructure/repositories/entitlement-repository.js';
import { externalIdentifierRepository } from '../../infrastructure/repositories/external-identifier-repository.js';
import { integrationRepository } from '../../infrastructure/repositories/integration-repository.js';
import { operationRepository } from '../../infrastructure/repositories/operation-repository.js';
import { partnerRepository } from '../../infrastructure/repositories/partner-repository.js';
import { syncCheckpointRepository } from '../../infrastructure/repositories/sync-checkpoint-repository.js';
import { webhookDeliveryRepository } from '../../infrastructure/repositories/webhook-delivery-repository.js';
import { createEcosystemConsumers, ecosystemHeldReport } from './erasure-held-report.js';

/**
 * G-ECO-DEL-1 (reporting half) against a real PostgreSQL: one delivery of ACCOUNT_ERASURE_REQUESTED
 * writes exactly one account-erasure.held audit row in the shared shape, through the platform
 * marker as the worker's router runs it; a redelivery, or a new envelope for the same intent and
 * generation, writes nothing; a higher generation writes a second report; no ecosystem row is read
 * or written; the report's table set equals the ecosystem schema; the DELETE guards still refuse.
 */
const ACTOR = SYSTEM_ACTORS.entries.find((e) => e.key === 'ecosystem.erasure-held-report');
const ECOSYSTEM_TABLES = [
  'partners',
  'partner_organizations',
  'integrations',
  'webhook_endpoints',
  'integration_credential_refs',
  'partner_entitlements',
  'webhook_deliveries',
  'external_identifiers',
  'external_catalog_refs',
  'sync_checkpoints',
  'attention_items',
  'aggregate_operations',
] as const;

/** The registered contracts and example, as the worker's router validates every delivery (ADR-0011 E1). */
const ROOT = findRepositoryRoot(process.cwd()) ?? '';
const contracts = loadEventContracts({ repositoryRoot: ROOT });
const [example] = JSON.parse(
  readFileSync(
    `${ROOT}/contracts/events/customer-identity/account_erasure_requested.v1.examples.json`,
    'utf8',
  ),
) as EventEnvelope[];
if (example === undefined) throw new Error('the registered example is missing');
const EXAMPLE: EventEnvelope = example;

/** A fresh envelope with the registered example's fixed values (aggregate, producer, actor). */
function envelope(payload: Record<string, unknown>): EventEnvelope {
  return {
    event_id: newId(),
    event_type: 'fixora.customer_identity.account_erasure_requested',
    event_version: 1,
    aggregate_type: EXAMPLE.aggregate_type,
    aggregate_id: String(payload.intent_id),
    occurred_at: '2026-11-29T12:00:00.000Z',
    recorded_at: '2026-11-29T12:00:00.100Z',
    actor_type: 'system',
    actor_id: EXAMPLE.actor_id,
    market_id: null,
    correlation_id: newId(),
    causation_id: newId(),
    payload,
    metadata: { ...EXAMPLE.metadata },
  };
}

const request = (intentId: string, userId: string, generation = 1) =>
  envelope({
    intent_id: intentId,
    generation,
    user_id: userId,
    trigger: 'ACCOUNT_DELETION',
    requested_at: '2026-11-29T12:00:00.000Z',
  });

/** FIX-ECO-004: the worker's other ports, unused by the held report (it opens nothing itself). */
const WORKER_PORTS = {
  database: { transaction: () => Promise.reject(new Error('the held report opens nothing')) },
  outbox: {
    append: () => Promise.reject(new Error('the held report appends nothing')),
  } as unknown as Outbox,
  logger: createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  }),
};

describe('G-ECO-DEL-1: the Ecosystem held report against PostgreSQL', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const [consumer] = createEcosystemWorker(WORKER_PORTS).consumers;

  /** One delivery as the router runs it: the event's correlation, one transaction, the marker. */
  const deliver = (event: EventEnvelope, target: EventConsumer | undefined = consumer) => {
    if (target === undefined) throw new Error('no consumer');
    const checked = validateEvent(contracts, event);
    if (!checked.ok)
      throw new Error(
        `the fixture breaks the registered contract: ${JSON.stringify(checked.issues)}`,
      );
    return runWithContext(
      { correlation_id: event.correlation_id, request_id: `job-${newId()}` },
      () =>
        db().transaction((tx) =>
          consumeOnce(tx, { consumer: target.name, event }, (handlerTx) =>
            target.handle(handlerTx, event),
          ),
        ),
    );
  };
  const reportsFor = async (userId: string) => {
    if (ACTOR === undefined) throw new Error('the system actor is not registered');
    return (await readAuditEvents(db(), { actorId: ACTOR.actor_id })).filter(
      (row) => row.resource_id === userId,
    );
  };
  const counts = async (): Promise<Record<string, number>> => {
    const result: Record<string, number> = {};
    for (const table of ECOSYSTEM_TABLES) {
      const { rows } = await inTx((tx) =>
        tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ecosystem.${table}`),
      );
      result[table] = Number(rows[0]?.n ?? Number.NaN);
    }
    return result;
  };

  /**
   * A row in every ecosystem table; the staff member `userId` grants both entitlements and revokes
   * one (the only user ids Ecosystem holds, by reference).
   */
  const seedRowsOf = (userId: string) =>
    inTx(async (tx: Transaction) => {
      const { partner, integration } = await createIntegration(tx);
      await partnerRepository.addOrganization(tx, partner.id, { displayName: 'North Division' });
      const { value: endpoint } = await integrationRepository.registerWebhookEndpoint(
        tx,
        integration.id,
        integration.version,
        { url: 'https://receiver.example/hooks/fixora' },
      );
      await integrationRepository.addCredentialReference(
        tx,
        integration.id,
        integration.version + 1,
        {
          purpose: 'INBOUND_VERIFICATION',
          webhookEndpointId: null,
          variableName: freshVariable(),
          registeredAt: at,
        },
      );
      const granted = await entitlementRepository.grantEntitlement(tx, {
        partnerId: partner.id,
        entitlementKey: 'INTEGRATION_DEGRADED',
        grantedByUserId: userId,
        grantReasonCode: 'SCRIPTED_TEST',
        grantedAt: at,
      });
      const revoked = await entitlementRepository.grantEntitlement(tx, {
        partnerId: partner.id,
        entitlementKey: 'PARTNER_CREATED',
        grantedByUserId: userId,
        grantReasonCode: 'SCRIPTED_TEST',
        grantedAt: at,
      });
      await entitlementRepository.revokeEntitlement(tx, {
        id: revoked.id,
        version: revoked.version,
        revokedByUserId: userId,
        revokeReasonCode: 'SCRIPTED_TEST_DONE',
        revokedAt: later(1),
      });
      const { delivery } = await webhookDeliveryRepository.createDeliveryForEvent(tx, {
        partnerId: partner.id,
        integrationId: integration.id,
        webhookEndpointId: endpoint.id,
        partnerEntitlementId: granted.id,
        eventType: 'INTEGRATION_DEGRADED',
        sourceEventId: newId(),
        subjectIntegrationId: integration.id,
        sourceOccurredAt: at,
      });
      await externalIdentifierRepository.mapExternalIdentifier(tx, {
        partnerId: partner.id,
        externalSource: 'accounts',
        externalId: `ACC-${newId().slice(0, 8)}`,
        sourceVersion: 'v1',
        lastSyncedAt: at,
        subjectType: 'PARTNER',
        partnerOrganizationId: null,
      });
      await catalogReferenceRepository.recordCatalogReference(tx, {
        partnerId: partner.id,
        externalSource: 'catalog',
        externalId: `MODEL-${newId().slice(0, 8)}`,
        sourceVersion: 'r1',
        lastSyncedAt: at,
      });
      await syncCheckpointRepository.recordCheckpoint(tx, {
        integrationId: integration.id,
        syncKey: 'catalog',
        cursorPosition: null,
        syncedAt: at,
      });
      // FIX-ECO-004 D-14: an item needing a person
      await attentionItemRepository.raiseAttentionItem(tx, {
        kind: 'DELIVERY_FAILED_FINAL',
        partnerId: partner.id,
        integrationId: integration.id,
        subjectId: delivery.id,
        reasonCode: 'PARTNER_REJECTED',
        raisedAt: at,
      });
      await operationRepository.recordOperation(
        tx,
        { type: 'Integration', id: integration.id },
        newId(),
        'ConfigureIntegration',
      );
    });

  test('one delivery writes one audit row in the shared shape, and no ecosystem row changes', async () => {
    const userId = newId();
    const intentId = newId();
    await seedRowsOf(userId);
    const before = await counts();
    for (const table of ECOSYSTEM_TABLES) expect(before[table], table).toBeGreaterThan(0);
    const event = request(intentId, userId);
    const outcome = await deliver(event);
    expect(outcome).toEqual({ outcome: 'applied', result: 'applied' });
    const rows = await reportsFor(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'system',
      actor_id: ACTOR?.actor_id,
      action: 'account-erasure.held',
      resource_type: 'user',
      resource_id: userId,
      before_summary: null,
      reason: null,
      correlation_id: event.correlation_id,
    });
    expect(rows[0]?.after_summary).toEqual(
      JSON.parse(
        JSON.stringify(ecosystemHeldReport(RETENTION_CLASSES, { intentId, generation: 1 })),
      ),
    );
    expect(await counts()).toEqual(before);
  });

  test('a redelivery and a new envelope for the same intent and generation write nothing; a higher generation writes a second report', async () => {
    const userId = newId();
    const intentId = newId();
    const event = request(intentId, userId);
    await deliver(event);
    expect(await deliver(event)).toEqual({ outcome: 'duplicate' });
    // the same intent and generation republished under a new event id (plan D-1)
    expect(await deliver(request(intentId, userId))).toEqual({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await reportsFor(userId)).toHaveLength(1);
    // a re-opened intent is a new generation: a new report
    expect(await deliver(request(intentId, userId, 2))).toEqual({
      outcome: 'applied',
      result: 'applied',
    });
    const rows = await reportsFor(userId);
    expect(rows.map((r) => (r.after_summary as { generation: number }).generation)).toEqual([1, 2]);
  });

  test("the report's table set equals every table of the ecosystem schema", async () => {
    const { rows } = await inTx((tx) =>
      tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'ecosystem'`,
      ),
    );
    const schema = rows.map((r) => `ecosystem.${r.table_name}`).sort();
    const report = ecosystemHeldReport(RETENTION_CLASSES, { intentId: newId(), generation: 1 });
    expect(report.tables.map((t) => t.table).sort()).toEqual(schema);
    expect(schema).toHaveLength(ECOSYSTEM_TABLES.length);
  });

  test('a failed audit write rolls back both claims, so the retry writes the report', async () => {
    const userId = newId();
    const intentId = newId();
    const event = request(intentId, userId);
    const [failing] = createEcosystemConsumers({
      audit: () => Promise.reject(new Error('audit write failed')),
      systemActors: SYSTEM_ACTORS,
      retention: RETENTION_CLASSES,
    });
    await expect(deliver(event, failing)).rejects.toThrow('audit write failed');
    expect(await reportsFor(userId)).toEqual([]);
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
    expect(await reportsFor(userId)).toHaveLength(1);
  });

  test('an injected system-actor registry reaches both the consumer and the audit writer', async () => {
    if (ACTOR === undefined) throw new Error('the system actor is not registered');
    // the same key under an actor id the platform registry does not hold: only an injected registry
    // that reaches recordAuditEvent lets the row be written under it
    const injected = { ...ACTOR, actor_id: newId() };
    const registry = {
      version: SYSTEM_ACTORS.version,
      entries: [...SYSTEM_ACTORS.entries.filter((e) => e.key !== ACTOR.key), injected],
    };
    const [withRegistry] = createEcosystemWorker({
      ...WORKER_PORTS,
      systemActors: registry,
    }).consumers;
    const userId = newId();
    expect(await deliver(request(newId(), userId), withRegistry)).toEqual({
      outcome: 'applied',
      result: 'applied',
    });
    const rows = (await readAuditEvents(db(), { actorId: injected.actor_id })).filter(
      (row) => row.resource_id === userId,
    );
    expect(rows).toHaveLength(1);
    expect(await reportsFor(userId)).toEqual([]);
  });

  test('the DELETE guards of every ecosystem entity table still refuse after a report', async () => {
    const userId = newId();
    await seedRowsOf(userId);
    await deliver(request(newId(), userId));
    // the guard that fires is named: <table>_append_only for the append-only tables, <table>_no_delete
    // otherwise (webhook_endpoints since FIX-ECO-002 D-14 made retirement writable); aggregate_operations
    // has no DELETE guard (its retention class expires it), so it is not probed
    const APPEND_ONLY = new Set(['partners', 'partner_organizations', 'attention_items']);
    for (const table of ECOSYSTEM_TABLES.filter((t) => t !== 'aggregate_operations')) {
      const refused = await refusal(inTx((tx) => tx.query(`DELETE FROM ecosystem.${table}`)));
      expect(refused.constraint, table).toBe(
        APPEND_ONLY.has(table) ? `${table}_append_only` : `${table}_no_delete`,
      );
    }
  });
});
