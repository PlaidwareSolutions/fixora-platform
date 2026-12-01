import { randomUUID } from 'node:crypto';

import { DELIVERY_CONSUMERS, type EcosystemWorker } from '@fixora/domain-ecosystem/application';
import type { Transaction } from '@fixora/platform-database';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { type ScriptedPartner, answer } from '@fixora/platform-integrations/scripted';
import { runWithContext } from '@fixora/platform-observability';

import type { IdentityApi } from './identity-api.js';

/**
 * FIX-ECO-005: Ecosystem fixtures for the API suites (the matrix and the battery), made through the
 * Ecosystem application as a staff member, never by SQL: a partner, an integration taken to a
 * stage, an entitlement, and a PENDING delivery created by the real delivery consumer.
 */
export type Stage = 'DRAFT' | 'REFERENCED' | 'CONFIGURED' | 'TESTED' | 'ACTIVE' | 'DEGRADED';

export interface EcosystemFixtureDeps {
  readonly api: IdentityApi;
  readonly staffUserId: string;
  readonly partner: ScriptedPartner;
  /** The integration lane composed for the suite: its delivery consumers make the deliveries. */
  readonly lane: EcosystemWorker;
  /** A fresh `INTEGRATION_SECRET_*` name the composition can resolve. */
  readonly take: () => string;
}

const hex = (): string => randomUUID().replaceAll('-', '').toUpperCase();

export function ecosystemFixtures(deps: EcosystemFixtureDeps) {
  const app = () => deps.api.ecosystem.application;
  const staffActor = () => ({ type: 'user' as const, userId: deps.staffUserId });
  const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `fixture-${randomUUID()}` }, () =>
      deps.api.faults.transaction(work),
    );
  const op = () => randomUUID();
  const take = deps.take;
  const partner = deps.partner;
  const lane = deps.lane;
  const sql = async <R extends Record<string, unknown>>(text: string, params: string[] = []) =>
    deps.api.database.transaction(async (t) => [...(await t.query<R>(text, params)).rows]);

  async function newPartner(partnerKey?: string): Promise<string> {
    const created = await tx((t) =>
      app().commands.createPartner(t, {
        actor: staffActor(),
        operationId: op(),
        partnerKey: partnerKey ?? `p-${hex().toLowerCase().slice(0, 16)}`,
        displayName: 'Scripted Partner',
      }),
    );
    return created.aggregateId;
  }

  const ORDER: readonly Stage[] = [
    'DRAFT',
    'REFERENCED',
    'CONFIGURED',
    'TESTED',
    'ACTIVE',
    'DEGRADED',
  ];
  /** An integration of the partner taken to `stage`; with `signed`, one endpoint with a signing reference. */
  async function newIntegration(
    partnerId: string,
    stage: Stage,
    options: { readonly signed?: boolean; readonly entitled?: boolean } = {},
  ): Promise<{ integrationId: string; version: number; endpointId?: string }> {
    const reached = (s: Stage) => ORDER.indexOf(stage) >= ORDER.indexOf(s);
    const created = await tx((t) =>
      app().commands.createIntegration(t, {
        actor: staffActor(),
        operationId: op(),
        partnerId,
        adapterKey: 'scripted-partner',
      }),
    );
    const integrationId = created.aggregateId;
    let version = created.data.version;
    let endpointId: string | undefined;
    if (options.signed === true) {
      const registered = await tx((t) =>
        app().commands.registerWebhookEndpoint(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: version,
          url: 'https://hooks.acme-partner.com/in',
        }),
      );
      endpointId = registered.data.endpoints[0]?.id;
      const signed = await tx((t) =>
        app().commands.rotateIntegrationCredential(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: registered.data.version,
          add: {
            purpose: 'OUTBOUND_SIGNING',
            webhook_endpoint_id: endpointId,
            variable_name: take(),
          },
        }),
      );
      version = signed.data.version;
    }
    if (reached('REFERENCED')) {
      const referenced = await tx((t) =>
        app().commands.rotateIntegrationCredential(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: version,
          add: { purpose: 'INBOUND_VERIFICATION', variable_name: take() },
        }),
      );
      version = referenced.data.version;
    }
    if (reached('CONFIGURED')) {
      const configured = await tx((t) =>
        app().commands.configureIntegration(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: version,
        }),
      );
      version = configured.data.version;
    }
    if (reached('TESTED')) {
      partner.script('testConnection', answer.success({ healthy: true }));
      const tested = await tx((t) =>
        app().commands.testIntegration(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: version,
        }),
      );
      version = tested.data.integration.version;
    }
    if (options.entitled === true) await grant(partnerId, 'INTEGRATION_ACTIVATED');
    if (reached('ACTIVE')) {
      const activated = await tx((t) =>
        app().commands.activateIntegration(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: version,
        }),
      );
      version = activated.data.version;
    }
    if (reached('DEGRADED')) {
      const degraded = await tx((t) =>
        app().commands.degradeIntegration(t, {
          actor: staffActor(),
          operationId: op(),
          integrationId,
          expectedVersion: version,
          reasonCode: 'PARTNER_SLOW',
        }),
      );
      version = degraded.data.version;
    }
    return { integrationId, version, ...(endpointId === undefined ? {} : { endpointId }) };
  }

  async function grant(partnerId: string, key: string): Promise<string> {
    const granted = await tx((t) =>
      app().commands.grantPartnerEntitlement(t, {
        actor: staffActor(),
        operationId: op(),
        partnerId,
        entitlementKey: key,
        reasonCode: 'SCRIPTED_TEST',
      }),
    );
    return granted.aggregateId;
  }

  /** A PENDING delivery of the activation event, created by the real delivery consumer. */
  async function pendingDelivery(partnerKey?: string) {
    const partnerId = await newPartner(partnerKey);
    const i = await newIntegration(partnerId, 'ACTIVE', { signed: true, entitled: true });
    const [row] = await sql<Record<string, unknown>>(
      "SELECT * FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.ecosystem.integration_activated'",
      [i.integrationId],
    );
    if (row === undefined) throw new Error('no activation event');
    const event = {
      event_id: row.id,
      event_type: row.event_type,
      event_version: row.event_version,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      occurred_at: (row.occurred_at as Date).toISOString(),
      recorded_at: (row.recorded_at as Date).toISOString(),
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      market_id: row.market_id,
      correlation_id: row.correlation_id,
      causation_id: row.causation_id,
      payload: row.payload_json,
      metadata: row.metadata_json,
    } as unknown as Parameters<EventConsumer['handle']>[1];
    const consumer = lane.consumers.find(
      (c) => c.name === DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED,
    );
    if (consumer === undefined) throw new Error('no consumer');
    await tx((t) =>
      consumeOnce(t, { consumer: consumer.name, event }, (claim) => consumer.handle(claim, event)),
    );
    const [made] = await sql<{ id: string }>(
      'SELECT id FROM ecosystem.webhook_deliveries WHERE integration_id = $1',
      [i.integrationId],
    );
    return { partnerId, ...i, deliveryId: made?.id ?? '' };
  }

  return { newPartner, newIntegration, grant, pendingDelivery };
}

export type EcosystemFixtures = ReturnType<typeof ecosystemFixtures>;
