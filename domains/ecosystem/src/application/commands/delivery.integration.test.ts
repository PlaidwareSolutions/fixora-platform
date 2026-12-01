import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SecretValue } from '@fixora/platform-config';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { type CatalogPage, createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import type { JobRunContext, ScheduledJob } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  DELIVERY_CONSUMERS,
  ECOSYSTEM_JOBS,
  type EcosystemApplication,
  type EcosystemWorker,
  assertPartnerBody,
  composeEcosystemApplication,
  createEcosystemWorker,
} from '../../contracts/application.js';
import { attentionItemRepository } from '../../infrastructure/repositories/attention-item-repository.js';
import {
  appRejection,
  freshLabel,
  freshVariable,
  useTestDatabase,
} from '../../infrastructure/repositories/ecosystem.test-support.js';
import { webhookDeliveryRepository } from '../../infrastructure/repositories/webhook-delivery-repository.js';

/**
 * FIX-ECO-004 against a real PostgreSQL with the scripted partner of FIX-ECO-006 (plan section 9):
 *
 * - AC-1: every command writes its event in the transaction of its state change, through the real
 *   outbox (the envelope is validated against the registered schema); a failing append rolls the
 *   command back, state and audit row with it.
 * - AC-2: a delivery consumer creates one delivery per endpoint of the event's own partner, only
 *   under a current entitlement read in its transaction; a duplicate event delivers once; an
 *   unentitled, revoked or never-exposed event is never delivered.
 * - AC-3: `DeliverWebhook` acknowledges on a 2xx; a replayed run calls the partner no more.
 * - AC-4: with the partner down a delivery goes RETRYING, then FAILED_FINAL at the attempt cap,
 *   with `WEBHOOK_DELIVERY_FAILED` and one attention item; a pre-send refusal sends nothing.
 * - The jobs raise items and never move an integration (OD-W10-11 A).
 */
const SECRET = 'eco004-signing-secret-0123456789abcdef-0123456789';
const INBOUND = 'eco004-inbound-secret-0123456789abcdef-0123456789';
const PUBLIC_ADDRESS = '93.184.216.34';
const RETRY = { maxAttempts: 3, backoffMs: [60_000, 120_000] } as const;

const REPOSITORY_ROOT = findRepositoryRoot(process.cwd()) ?? '';
const CONTRACTS = loadEventContracts({ repositoryRoot: REPOSITORY_ROOT });

/** A context the scheduler would give one run. */
const runContext = (): JobRunContext =>
  Object.freeze({
    signal: new AbortController().signal,
    correlationId: randomUUID(),
    runBoundMs: 60_000,
    boundReached: () => false,
  });

interface OutboxRow {
  readonly id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: Record<string, unknown>;
  readonly metadata_json: Record<string, unknown>;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly actor_type: 'user' | 'system';
  readonly actor_id: string;
  readonly market_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
}

const envelopeOf = (row: OutboxRow): EventEnvelope =>
  ({
    event_id: row.id,
    event_type: row.event_type,
    event_version: row.event_version,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    occurred_at: row.occurred_at.toISOString(),
    recorded_at: row.recorded_at.toISOString(),
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    market_id: row.market_id,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    payload: row.payload_json,
    metadata: row.metadata_json,
  }) as unknown as EventEnvelope;

describe('FIX-ECO-004: events, deliveries and jobs against PostgreSQL', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const staff = { type: 'user' as const, userId: randomUUID() };
  const variables = Array.from({ length: 80 }, () => freshVariable());
  const secrets: Record<string, string> = Object.fromEntries(
    variables.map((name) => [name, SECRET]),
  );
  /** A worker whose environment lacks one variable (the deployable's configuration, D-16). */
  const workerWithout = (variable: string) =>
    createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      adapters: [partner],
      secrets: Object.fromEntries(Object.entries(secrets).filter(([name]) => name !== variable)),
      partnerCallTimeoutMs: 200,
      clock: now,
      jobs: { delivery: RETRY },
    });
  const runOn = (lane: EcosystemWorker, name: string) =>
    run(() => {
      const job = lane.integrationJobs.find((candidate) => candidate.name === name);
      if (job === undefined) return Promise.reject(new Error(`no job ${name}`));
      return job.run(runContext());
    });
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('the variable pool is exhausted');
    return name;
  };
  let clock = new Date('2026-12-01T09:00:00.000Z');
  const now = () => clock;
  let partner: ScriptedPartner;
  let outbox: Outbox;
  let app: EcosystemApplication;
  let worker: EcosystemWorker;

  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });

  beforeAll(() => {
    partner = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        { secret: new SecretValue(INBOUND), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now,
    });
    outbox = createOutbox({ contracts: CONTRACTS });
    app = composeEcosystemApplication({
      database: db(),
      logger,
      adapters: [partner],
      secrets,
      resolveDestination: () =>
        Promise.resolve([Object.freeze({ address: PUBLIC_ADDRESS, family: 4 as const })]),
      outbox,
      partnerCallTimeoutMs: 200,
      clock: now,
    });
    worker = createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      adapters: [partner],
      secrets,
      partnerCallTimeoutMs: 200,
      clock: now,
      jobs: { delivery: RETRY, integrationsInParallel: 2 },
    });
  });

  const run = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, work);
  const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> => run(() => inTx(work));
  const op = () => randomUUID();
  const rows = async <T>(sql: string, params: readonly unknown[] = []): Promise<T[]> =>
    db().transaction(async (t) => (await t.query(sql, params as never[])).rows as unknown as T[]);
  // read back through the platform package (FIX-RISK-004), never by SQL on another schema
  const eventsOf = async (aggregateId: string, eventType?: string): Promise<OutboxRow[]> =>
    (await readOutboxEvents(db(), { aggregateId }))
      .map((row) => row as unknown as OutboxRow)
      .filter((row) => eventType === undefined || row.event_type === eventType);
  const jobOf = (name: string): ScheduledJob => {
    const job = worker.integrationJobs.find((candidate) => candidate.name === name);
    if (job === undefined) throw new Error(`no job ${name}`);
    return job;
  };
  const runJob = (name: string) => run(() => jobOf(name).run(runContext()));
  const consumerOf = (name: string): EventConsumer => {
    const consumer = worker.consumers.find((candidate) => candidate.name === name);
    if (consumer === undefined) throw new Error(`no consumer ${name}`);
    return consumer;
  };
  /** One delivery of an envelope as the worker's router runs it: one transaction, the marker. */
  const consume = (name: string, event: EventEnvelope) =>
    run(() =>
      db().transaction((t) =>
        consumeOnce(t, { consumer: name, event }, (claimTx) =>
          consumerOf(name).handle(claimTx, event),
        ),
      ),
    );
  const deliveriesOf = (sourceEventId: string) =>
    rows<{
      id: string;
      partner_id: string;
      integration_id: string;
      state: string;
      attempts_made: number;
      next_attempt_at: Date | null;
      subject_integration_id: string;
    }>(
      `SELECT id, partner_id, integration_id, state, attempts_made, next_attempt_at,
              subject_integration_id
       FROM ecosystem.webhook_deliveries WHERE source_event_id = $1 ORDER BY created_at, id`,
      [sourceEventId],
    );
  const attentionOf = (subjectId: string) =>
    rows<{ kind: string; reason_code: string; integration_id: string | null }>(
      `SELECT kind, reason_code, integration_id FROM ecosystem.attention_items WHERE subject_id = $1`,
      [subjectId],
    );

  /**
   * A partner with an ACTIVE integration through the scripted adapter: one endpoint with a
   * resolvable signing reference (or one that never resolves), an inbound reference, and current
   * entitlements for the given keys.
   */
  async function world(options: { readonly entitled?: readonly string[] } = {}) {
    const signingVariable = take();
    const created = await tx((t) =>
      app.commands.createPartner(t, {
        actor: staff,
        operationId: op(),
        partnerKey: freshLabel(),
        displayName: 'Scripted Partner',
      }),
    );
    const partnerId = created.aggregateId;
    const integration = await tx((t) =>
      app.commands.createIntegration(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        adapterKey: 'scripted-partner',
      }),
    );
    const integrationId = integration.aggregateId;
    const registered = await tx((t) =>
      app.commands.registerWebhookEndpoint(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: integration.data.version,
        url: 'https://hooks.acme-partner.com/in',
      }),
    );
    const endpointId = registered.data.endpoints[0]?.id ?? '';
    const signed = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: registered.data.version,
        add: {
          purpose: 'OUTBOUND_SIGNING',
          webhook_endpoint_id: endpointId,
          variable_name: signingVariable,
        },
      }),
    );
    const inbound = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: signed.data.version,
        add: { purpose: 'INBOUND_VERIFICATION', variable_name: take() },
      }),
    );
    const configured = await tx((t) =>
      app.commands.configureIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: inbound.data.version,
      }),
    );
    partner.script('testConnection', answer.success({ healthy: true }));
    const tested = await tx((t) =>
      app.commands.testIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: configured.data.version,
      }),
    );
    const entitlements: Record<string, string> = {};
    for (const key of options.entitled ?? []) {
      const granted = await tx((t) =>
        app.commands.grantPartnerEntitlement(t, {
          actor: staff,
          operationId: op(),
          partnerId,
          entitlementKey: key,
          reasonCode: 'SCRIPTED_TEST',
        }),
      );
      entitlements[key] = granted.aggregateId;
    }
    const activated = await tx((t) =>
      app.commands.activateIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: tested.data.integration.version,
      }),
    );
    const [activation] = await eventsOf(integrationId, 'fixora.ecosystem.integration_activated');
    if (activation === undefined) throw new Error('no activation event');
    return {
      partnerId,
      integrationId,
      endpointId,
      signingVariable,
      entitlements,
      version: activated.data.version,
      activation: envelopeOf(activation),
    };
  }

  // the jobs that visit every operating integration run first, while the suite holds few ------

  test('PartnerHealthCheck: a refused probe raises one item and never moves the integration (OD-W10-11 A)', async () => {
    // the first test of the suite: this is the only operating integration
    const w = await world();
    partner.script('testConnection', answer.success({ healthy: false }));
    const result = await runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name);
    expect(result.summary).toMatchObject({ scanned: 1, raised: 1 });
    // the same reason again raises nothing; another reason is its own item (one per subject and reason)
    partner.script('testConnection', answer.success({ healthy: false }));
    expect((await runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name)).summary).not.toHaveProperty(
      'raised',
    );
    partner.script('testConnection', answer.timeout());
    await runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name);
    expect(
      [...(await attentionOf(w.integrationId))].sort((a, b) =>
        a.reason_code.localeCompare(b.reason_code),
      ),
    ).toEqual([
      {
        kind: 'PARTNER_HEALTH_CHECK_FAILED',
        reason_code: 'TEST_AMBIGUOUS',
        integration_id: w.integrationId,
      },
      {
        kind: 'PARTNER_HEALTH_CHECK_FAILED',
        reason_code: 'TEST_REFUSED',
        integration_id: w.integrationId,
      },
    ]);
    expect((await app.queries.getIntegrationStatus(w.integrationId)).state).toBe('ACTIVE');
  });

  test('CatalogSync: reads each known feed through the port; an unusable page raises an item and records nothing', async () => {
    // the second test of the suite: this is the only feed of an operating integration
    const w = await world();
    partner.script('fetchCatalogPage', answer.success({ entries: [], nextCursor: null }));
    await tx((t) =>
      app.commands.syncExternalCatalog(t, {
        actor: staff,
        operationId: op(),
        integrationId: w.integrationId,
        externalSource: 'catalog',
      }),
    );
    const entry = { externalId: `M-${randomUUID().slice(0, 8)}`, sourceVersion: 'r2' };
    partner.script('fetchCatalogPage', answer.success({ entries: [entry], nextCursor: null }));
    const synced = await runJob(ECOSYSTEM_JOBS.CATALOG_SYNC.name);
    expect(synced.summary).toMatchObject({ scanned: 2, recorded: 1 });
    const [reference] = await rows<{ id: string }>(
      `SELECT id FROM ecosystem.external_catalog_refs WHERE external_id = $1`,
      [entry.externalId],
    );
    expect((await eventsOf(reference?.id ?? '')).map((e) => [e.event_type, e.actor_id])).toEqual([
      [
        'fixora.ecosystem.external_catalog_synced',
        systemActorId(ECOSYSTEM_JOBS.CATALOG_SYNC.actor),
      ],
    ]);
    partner.script('fetchCatalogPage', answer.refusal());
    await runJob(ECOSYSTEM_JOBS.CATALOG_SYNC.name);
    expect(await attentionOf(w.integrationId)).toEqual([
      {
        kind: 'CATALOG_SYNC_FAILED',
        reason_code: 'PARTNER_UNAVAILABLE',
        integration_id: w.integrationId,
      },
    ]);
  });

  // AC-1 -------------------------------------------------------------------------------------------

  test('AC-1: each command writes its event in its own transaction, validated, with ids, codes and instants only', async () => {
    const w = await world();
    expect((await eventsOf(w.partnerId)).map((e) => e.event_type)).toEqual([
      'fixora.ecosystem.partner_created',
    ]);
    const integrationEvents = await eventsOf(w.integrationId);
    expect(integrationEvents.map((e) => e.event_type)).toEqual([
      'fixora.ecosystem.integration_configured',
      'fixora.ecosystem.integration_activated',
    ]);
    const [configured, activated] = integrationEvents;
    expect(configured?.payload_json).toMatchObject({
      integration_id: w.integrationId,
      partner_id: w.partnerId,
      previous_state: 'DRAFT',
    });
    expect(activated?.actor_type).toBe('user');
    expect(activated?.actor_id).toBe(staff.userId);
    expect(Object.keys(activated?.payload_json ?? {}).sort()).toEqual([
      'activated_at',
      'integration_id',
      'partner_id',
    ]);
    const degraded = await tx((t) =>
      app.commands.degradeIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: w.integrationId,
        expectedVersion: w.version,
        reasonCode: 'PARTNER_SLOW',
      }),
    );
    await tx((t) =>
      app.commands.disableIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: w.integrationId,
        expectedVersion: degraded.data.version,
        reasonCode: 'PARTNER_GONE',
      }),
    );
    const later = await eventsOf(w.integrationId);
    expect(
      later
        .slice(2)
        .map((e) => [e.event_type, e.payload_json.actor_kind ?? e.payload_json.previous_state]),
    ).toEqual([
      ['fixora.ecosystem.integration_degraded', 'STAFF'],
      ['fixora.ecosystem.integration_disabled', 'DEGRADED'],
    ]);
    const mapped = await tx((t) =>
      app.commands.mapExternalIdentifier(t, {
        actor: staff,
        operationId: op(),
        partnerId: w.partnerId,
        externalSource: 'accounts',
        externalId: `ACC-${randomUUID().slice(0, 8)}`,
        sourceVersion: 'v1',
        subjectType: 'PARTNER',
      }),
    );
    expect((await eventsOf(mapped.aggregateId)).map((e) => e.event_type)).toEqual([
      'fixora.ecosystem.external_identifier_mapped',
    ]);
  });

  test('AC-1: a catalogue sync writes one EXTERNAL_CATALOG_SYNCED per reference written', async () => {
    const w = await world();
    const page: CatalogPage = {
      entries: [
        { externalId: `M-${randomUUID().slice(0, 8)}`, sourceVersion: 'r1' },
        { externalId: `M-${randomUUID().slice(0, 8)}`, sourceVersion: 'r1' },
      ],
      nextCursor: null,
    };
    partner.script('fetchCatalogPage', answer.success(page));
    await tx((t) =>
      app.commands.syncExternalCatalog(t, {
        actor: staff,
        operationId: op(),
        integrationId: w.integrationId,
        externalSource: 'catalog',
      }),
    );
    const refs = await rows<{ id: string }>(
      `SELECT id FROM ecosystem.external_catalog_refs WHERE partner_id = $1`,
      [w.partnerId],
    );
    expect(refs).toHaveLength(2);
    for (const ref of refs) {
      expect((await eventsOf(ref.id)).map((e) => e.event_type)).toEqual([
        'fixora.ecosystem.external_catalog_synced',
      ]);
    }
  });

  test('AC-1: a failing append rolls the state change back: no state, no audit row, no event', async () => {
    const w = await world();
    const failing = composeEcosystemApplication({
      database: db(),
      logger,
      outbox: { append: () => Promise.reject(new Error('outbox unavailable')) },
      clock: now,
    });
    const before = (await readAuditEvents(db(), { actorId: staff.userId })).length;
    await expect(
      tx((t) =>
        failing.commands.degradeIntegration(t, {
          actor: staff,
          operationId: op(),
          integrationId: w.integrationId,
          expectedVersion: w.version,
          reasonCode: 'PARTNER_SLOW',
        }),
      ),
    ).rejects.toThrow('outbox unavailable');
    expect((await app.queries.getIntegrationStatus(w.integrationId)).state).toBe('ACTIVE');
    expect((await readAuditEvents(db(), { actorId: staff.userId })).length).toBe(before);
    expect(await eventsOf(w.integrationId, 'fixora.ecosystem.integration_degraded')).toEqual([]);
  });

  // AC-2 -------------------------------------------------------------------------------------------

  /**
   * Ends what a test left PENDING without a partner call: the revocation makes the next
   * DeliverWebhook refuse it before sending (NOT_DELIVERABLE), so later tests see only their own.
   */
  async function settle(
    ...worlds: readonly {
      readonly partnerId: string;
      readonly entitlements: Record<string, string>;
    }[]
  ) {
    // every world revoked before the run, so none of them is sent by it
    for (const w of worlds) await revokeAll(w);
    const calls = partner.calls.deliver;
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(partner.calls.deliver).toBe(calls);
  }
  async function revokeAll(w: {
    readonly partnerId: string;
    readonly entitlements: Record<string, string>;
  }) {
    for (const entitlementId of Object.values(w.entitlements)) {
      await tx((t) =>
        app.commands.revokePartnerEntitlement(t, {
          actor: staff,
          operationId: op(),
          partnerId: w.partnerId,
          entitlementId,
          reasonCode: 'SUITE_DONE',
          expectedVersion: 1,
        }),
      );
    }
  }

  test('AC-2: an entitled health event creates one PENDING delivery per endpoint; the same event again creates none', async () => {
    const w = await world({ entitled: ['INTEGRATION_ACTIVATED'] });
    const name = DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED;
    expect(await consume(name, w.activation)).toMatchObject({ outcome: 'applied' });
    expect(await consume(name, w.activation)).toMatchObject({ outcome: 'duplicate' });
    const deliveries = await deliveriesOf(w.activation.event_id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      partner_id: w.partnerId,
      integration_id: w.integrationId,
      state: 'PENDING',
      attempts_made: 0,
      subject_integration_id: w.integrationId,
    });
    // a republished envelope (a new marker) still finds the delivery of that event and endpoint
    const replay = await run(() =>
      db().transaction((t) => consumerOf(name).handle(t, w.activation)),
    );
    expect(replay).toBe('skipped');
    expect(await deliveriesOf(w.activation.event_id)).toHaveLength(1);
    await settle(w);
  });

  test('AC-3: an unentitled, revoked or never-exposed event is never delivered', async () => {
    const unentitled = await world();
    await consume(DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED, unentitled.activation);
    expect(await deliveriesOf(unentitled.activation.event_id)).toEqual([]);

    const revoked = await world({ entitled: ['INTEGRATION_ACTIVATED'] });
    const entitlementId = revoked.entitlements.INTEGRATION_ACTIVATED ?? '';
    await tx((t) =>
      app.commands.revokePartnerEntitlement(t, {
        actor: staff,
        operationId: op(),
        partnerId: revoked.partnerId,
        entitlementId,
        reasonCode: 'PARTNER_OFFBOARDED',
        expectedVersion: 1,
      }),
    );
    await consume(DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED, revoked.activation);
    expect(await deliveriesOf(revoked.activation.event_id)).toEqual([]);

    // an entitlement for a key that is never exposed delivers nothing, even if one exists
    const configuredOnly = await world({ entitled: ['INTEGRATION_CONFIGURED'] });
    expect(worker.consumers.map((c) => c.eventType)).not.toContain(
      'fixora.ecosystem.integration_configured',
    );
    await consume(DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED, configuredOnly.activation);
    expect(await deliveriesOf(configuredOnly.activation.event_id)).toEqual([]);
  });

  test("AC-3: an event goes only to its own partner's endpoints, never to another entitled partner", async () => {
    const own = await world({ entitled: ['INTEGRATION_ACTIVATED'] });
    const other = await world({ entitled: ['INTEGRATION_ACTIVATED'] });
    await consume(DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED, own.activation);
    const deliveries = await deliveriesOf(own.activation.event_id);
    expect(deliveries.map((d) => d.partner_id)).toEqual([own.partnerId]);
    expect(deliveries.map((d) => d.partner_id)).not.toContain(other.partnerId);
    await settle(own);
    await settle(other);
  });

  // AC-3 and AC-4 ----------------------------------------------------------------------------------

  /** A world with one PENDING delivery of its activation event. */
  async function pending(options: Parameters<typeof world>[0] = {}) {
    const w = await world({ entitled: ['INTEGRATION_ACTIVATED'], ...options });
    await consume(DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED, w.activation);
    const [delivery] = await deliveriesOf(w.activation.event_id);
    if (delivery === undefined) throw new Error('no delivery');
    return { ...w, deliveryId: delivery.id };
  }

  test('AC-2: DeliverWebhook acknowledges on a 2xx; a replayed run calls the partner no more', async () => {
    const p = await pending();
    partner.script('deliver', answer.success(204));
    const before = partner.calls.deliver;
    const first = await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(first.outcome).toBe('succeeded');
    const second = await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(second.outcome).toBe('succeeded');
    expect(partner.calls.deliver).toBe(before + 1);
    const [delivery] = await deliveriesOf(p.activation.event_id);
    expect(delivery).toMatchObject({
      state: 'ACKNOWLEDGED',
      attempts_made: 1,
      next_attempt_at: null,
    });
    expect(await eventsOf(p.deliveryId)).toEqual([]);
    expect(await attentionOf(p.deliveryId)).toEqual([]);
  });

  test('AC-4: the partner down: RETRYING with the backoff, then FAILED_FINAL at the cap, the failure event and one attention item', async () => {
    const p = await pending();
    partner.script('deliver', answer.timeout(), answer.lostAnswer(), answer.timeout());
    const start = clock;
    try {
      await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
      let [delivery] = await deliveriesOf(p.activation.event_id);
      expect(delivery).toMatchObject({ state: 'RETRYING', attempts_made: 1 });
      expect(delivery?.next_attempt_at?.getTime()).toBe(start.getTime() + RETRY.backoffMs[0]);
      // not due yet: the retry job does not call the partner
      const calls = partner.calls.deliver;
      await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
      expect(partner.calls.deliver).toBe(calls);
      clock = new Date(start.getTime() + RETRY.backoffMs[0]);
      await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
      [delivery] = await deliveriesOf(p.activation.event_id);
      expect(delivery).toMatchObject({ state: 'RETRYING', attempts_made: 2 });
      clock = new Date(clock.getTime() + RETRY.backoffMs[1]);
      await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
      [delivery] = await deliveriesOf(p.activation.event_id);
      expect(delivery).toMatchObject({
        state: 'FAILED_FINAL',
        attempts_made: 3,
        next_attempt_at: null,
      });
    } finally {
      clock = start;
    }
    const [failed] = await eventsOf(p.deliveryId, 'fixora.ecosystem.webhook_delivery_failed');
    expect(failed?.actor_id).toBe(systemActorId(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.actor));
    expect(failed?.payload_json).toMatchObject({
      webhook_delivery_id: p.deliveryId,
      partner_id: p.partnerId,
      integration_id: p.integrationId,
      event_type: 'INTEGRATION_ACTIVATED',
      final_reason: 'RETRY_BUDGET_EXHAUSTED',
      attempts_made: 3,
      escalate: true,
    });
    expect(await attentionOf(p.deliveryId)).toEqual([
      {
        kind: 'DELIVERY_FAILED_FINAL',
        reason_code: 'RETRY_BUDGET_EXHAUSTED',
        integration_id: p.integrationId,
      },
    ]);
    const audit = await readAuditEvents(db(), {
      actorId: systemActorId(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.actor),
    });
    expect(
      audit.filter(
        (row) =>
          row.resource_id === p.deliveryId && row.action === 'ecosystem.attention-item.raised',
      ),
    ).toHaveLength(1);
    // the integration is never moved by a partner's answer (OD-W10-11 A)
    expect((await app.queries.getIntegrationStatus(p.integrationId)).state).toBe('ACTIVE');
  });

  test('AC-4: a definite refusal ends the delivery at once (PARTNER_REJECTED); the item is raised once', async () => {
    const p = await pending();
    partner.script('deliver', answer.refusal());
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    const [delivery] = await deliveriesOf(p.activation.event_id);
    expect(delivery).toMatchObject({ state: 'FAILED_FINAL', attempts_made: 1 });
    expect(await attentionOf(p.deliveryId)).toEqual([
      expect.objectContaining({ kind: 'DELIVERY_FAILED_FINAL', reason_code: 'PARTNER_REJECTED' }),
    ]);
  });

  test('the gate runs before the call: a revoked entitlement ends the delivery NOT_DELIVERABLE and nothing is sent', async () => {
    const p = await pending();
    await tx((t) =>
      app.commands.revokePartnerEntitlement(t, {
        actor: staff,
        operationId: op(),
        partnerId: p.partnerId,
        entitlementId: p.entitlements.INTEGRATION_ACTIVATED ?? '',
        reasonCode: 'PARTNER_OFFBOARDED',
        expectedVersion: 1,
      }),
    );
    const calls = partner.calls.deliver;
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(partner.calls.deliver).toBe(calls);
    const [delivery] = await deliveriesOf(p.activation.event_id);
    expect(delivery).toMatchObject({ state: 'FAILED_FINAL', attempts_made: 0 });
    const [failed] = await eventsOf(p.deliveryId, 'fixora.ecosystem.webhook_delivery_failed');
    expect(failed?.payload_json).toMatchObject({
      final_reason: 'NOT_DELIVERABLE',
      attempts_made: 0,
    });
  });

  test('a signing secret that does not resolve ends the delivery SECRET_UNAVAILABLE before any call', async () => {
    const p = await pending();
    const calls = partner.calls.deliver;
    await runOn(workerWithout(p.signingVariable), ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(partner.calls.deliver).toBe(calls);
    expect(await attentionOf(p.deliveryId)).toEqual([
      expect.objectContaining({ reason_code: 'SECRET_UNAVAILABLE' }),
    ]);
  });

  test('D-11: with no adapter composed the delivery is deferred and nothing is written', async () => {
    const p = await pending();
    const bare = createEcosystemWorker({ database: db(), outbox, logger, secrets, clock: now });
    const result = await runOn(bare, ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    // with no adapter composed the job reads no delivery at all (OD-W10-16 A: nothing to page past)
    expect(result.summary).toEqual({ scanned: 0, failed: 0 });
    const [delivery] = await deliveriesOf(p.activation.event_id);
    expect(delivery).toMatchObject({ state: 'PENDING', attempts_made: 0 });
    // tidy: the next suite run of DeliverWebhook acknowledges it
    partner.script('deliver', answer.success(200));
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
  });

  test('D-6: the body sent is the version 1 partner contract, the same bytes on every attempt', async () => {
    const bodies: Uint8Array[] = [];
    const recording = {
      ...partner,
      adapterKey: partner.adapterKey,
      inboundVerifier: partner.inboundVerifier,
      testConnection: partner.testConnection.bind(partner),
      fetchCatalogPage: partner.fetchCatalogPage.bind(partner),
      deliver: (request: Parameters<ScriptedPartner['deliver']>[0], context: never) => {
        bodies.push(request.body);
        return partner.deliver(request, context);
      },
    };
    const p = await pending();
    const lane = createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      adapters: [recording],
      secrets,
      partnerCallTimeoutMs: 200,
      clock: now,
      jobs: { delivery: RETRY },
    });
    partner.script('deliver', answer.timeout(), answer.success(200));
    const start = clock;
    try {
      await runOn(lane, ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
      clock = new Date(start.getTime() + RETRY.backoffMs[0]);
      await runOn(lane, ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
    } finally {
      clock = start;
    }
    const mine = bodies.filter((b) => new TextDecoder().decode(b).includes(p.deliveryId));
    expect(mine).toHaveLength(2);
    expect(Buffer.from(mine[0] ?? []).equals(Buffer.from(mine[1] ?? []))).toBe(true);
    const body: unknown = JSON.parse(new TextDecoder().decode(mine[0]));
    assertPartnerBody(body);
    expect(body).toEqual({
      contract: 'fixora.partner-webhook',
      contract_version: 1,
      delivery_id: p.deliveryId,
      event_id: p.activation.event_id,
      event_type: 'INTEGRATION_ACTIVATED',
      occurred_at: p.activation.occurred_at,
      data: { partner_id: p.partnerId, integration_id: p.integrationId },
    });
  });

  // the jobs -----------------------------------------------------------------------------------------

  test('IntegrationSync: an endpoint whose signing reference does not resolve raises one item', async () => {
    const w = await world();
    const lane = workerWithout(w.signingVariable);
    await runOn(lane, ECOSYSTEM_JOBS.INTEGRATION_SYNC.name);
    await runOn(lane, ECOSYSTEM_JOBS.INTEGRATION_SYNC.name);
    expect(await attentionOf(w.integrationId)).toEqual([
      {
        kind: 'INTEGRATION_SYNC_FAILED',
        reason_code: 'CREDENTIAL_UNRESOLVED',
        integration_id: w.integrationId,
      },
    ]);
    expect((await app.queries.getIntegrationStatus(w.integrationId)).state).toBe('ACTIVE');
  });

  test('ExternalIdentifierReconciliation: a subject mapped twice from one source raises SUBJECT_MAPPED_TWICE once', async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const mapped = await tx((t) =>
        app.commands.mapExternalIdentifier(t, {
          actor: staff,
          operationId: op(),
          partnerId: w.partnerId,
          externalSource: 'accounts',
          externalId: `ACC-${randomUUID().slice(0, 8)}`,
          sourceVersion: 'v1',
          subjectType: 'PARTNER',
        }),
      );
      ids.push(mapped.aggregateId);
    }
    await runJob(ECOSYSTEM_JOBS.EXTERNAL_IDENTIFIER_RECONCILIATION.name);
    await runJob(ECOSYSTEM_JOBS.EXTERNAL_IDENTIFIER_RECONCILIATION.name);
    for (const id of ids) {
      expect(await attentionOf(id)).toEqual([
        {
          kind: 'IDENTIFIER_RECONCILIATION_DIFFERENCE',
          reason_code: 'SUBJECT_MAPPED_TWICE',
          integration_id: null,
        },
      ]);
    }
  });

  test('an attention item is append only', async () => {
    const p = await pending();
    partner.script('deliver', answer.refusal());
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    const refused = await appRejection(
      rows(`DELETE FROM ecosystem.attention_items WHERE subject_id = $1`, [p.deliveryId]),
    ).catch((error: unknown) => error);
    expect(refused).toBeDefined();
    expect(await attentionOf(p.deliveryId)).toHaveLength(1);
  });

  // OD-W10-16 A: one integration's backlog never starves another ---------------------------------

  /** PENDING deliveries of one world's endpoint beyond its first, written as the consumer writes them. */
  async function backlog(w: Awaited<ReturnType<typeof pending>>, count: number) {
    for (let i = 0; i < count; i += 1) {
      await inTx((t) =>
        webhookDeliveryRepository.createDeliveryForEvent(t, {
          partnerId: w.partnerId,
          integrationId: w.integrationId,
          webhookEndpointId: w.endpointId,
          partnerEntitlementId: w.entitlements.INTEGRATION_ACTIVATED ?? '',
          eventType: 'INTEGRATION_ACTIVATED',
          sourceEventId: randomUUID(),
          subjectIntegrationId: w.integrationId,
          sourceOccurredAt: clock,
        }),
      );
    }
  }
  /** Other integrations with due rows in this state (earlier tests' leftovers). */
  const dueIntegrations = async (state: string): Promise<number> => {
    const [row] = await rows<{ n: string }>(
      `SELECT count(DISTINCT integration_id)::text AS n FROM ecosystem.webhook_deliveries
       WHERE state = $1`,
      [state],
    );
    return Number(row?.n ?? '0');
  };
  /** An adapter whose partner is down for the integrations in `down`, and answers 200 otherwise. */
  function partnerDownFor(down: Set<string>) {
    const sent: string[] = [];
    const adapter = {
      ...partner,
      adapterKey: partner.adapterKey,
      inboundVerifier: partner.inboundVerifier,
      testConnection: partner.testConnection.bind(partner),
      fetchCatalogPage: partner.fetchCatalogPage.bind(partner),
      deliver: (request: Parameters<ScriptedPartner['deliver']>[0]) => {
        const body = JSON.parse(new TextDecoder().decode(request.body)) as {
          delivery_id: string;
          data: { integration_id: string };
        };
        sent.push(body.delivery_id);
        return Promise.resolve(
          down.has(body.data.integration_id)
            ? ({ kind: 'NOT_DELIVERED', reason: 'CONNECT_FAILED' } as const)
            : ({ kind: 'ACKNOWLEDGED', status: 200 } as const),
        );
      },
    };
    return { adapter, sent };
  }
  const laneWith = (adapter: object, pageSize: number, perIntegration: number) =>
    createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      adapters: [adapter as ScriptedPartner],
      secrets,
      partnerCallTimeoutMs: 200,
      clock: now,
      jobs: {
        delivery: { maxAttempts: 10, backoffMs: [60_000] },
        integrationsInParallel: 1,
        settings: {
          DELIVER_WEBHOOK: { intervalMs: 15_000, runBoundMs: 60_000, pageSize, perIntegration },
          WEBHOOK_DELIVERY_RETRY: {
            intervalMs: 30_000,
            runBoundMs: 60_000,
            pageSize,
            perIntegration,
          },
        },
      },
    });
  const stateOf = async (deliveryId: string) =>
    (
      await rows<{ state: string }>(
        `SELECT state FROM ecosystem.webhook_deliveries WHERE id = $1`,
        [deliveryId],
      )
    )[0]?.state;

  test('OD-W10-16 A: a down partner with more due rows than a page holds starves no other integration (DeliverWebhook, WebhookDeliveryRetry)', async () => {
    const down = await pending();
    const pageSize = (await dueIntegrations('PENDING')) + 2;
    const retryLeftovers = await dueIntegrations('RETRYING');
    // more due rows than either page holds, all older than the other integrations' rows
    await backlog(down, Math.max(pageSize, retryLeftovers + 3) + 1);
    const total = Math.max(pageSize, retryLeftovers + 3) + 2;
    const other = await pending();
    const { adapter, sent } = partnerDownFor(new Set([down.integrationId]));
    const start = clock;
    try {
      // DeliverWebhook: the other integration's delivery goes out in the first run
      await runOn(laneWith(adapter, pageSize, 1), ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
      expect(await stateOf(other.deliveryId)).toBe('ACKNOWLEDGED');
      // one row of the down integration, not the page: the rest wait for later runs
      const downRows = await rows<{ state: string; n: string }>(
        `SELECT state, count(*)::text AS n FROM ecosystem.webhook_deliveries
         WHERE integration_id = $1 GROUP BY state ORDER BY state`,
        [down.integrationId],
      );
      expect(downRows).toEqual([
        { state: 'PENDING', n: String(total - 1) },
        { state: 'RETRYING', n: '1' },
      ]);

      // WebhookDeliveryRetry: every down row RETRYING first, then a later one of a third integration
      await runOn(laneWith(adapter, 1000, 1000), ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
      clock = new Date(start.getTime() + 1_000);
      const third = await pending();
      const once = partnerDownFor(new Set([third.integrationId]));
      await runOn(laneWith(once.adapter, 1000, 1000), ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
      expect(await stateOf(third.deliveryId)).toBe('RETRYING');
      clock = new Date(start.getTime() + 61_000);
      const retryPage = await dueIntegrations('RETRYING');
      expect(total).toBeGreaterThan(retryPage);
      const before = sent.length;
      await runOn(laneWith(adapter, retryPage, 1), ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
      expect(await stateOf(third.deliveryId)).toBe('ACKNOWLEDGED');
      expect(sent.slice(before).filter((id) => id === third.deliveryId)).toHaveLength(1);
      await settle(third); // at the later clock: a revocation is never before its grant
    } finally {
      clock = start;
    }
    // tidy: the revocations end every row of the three before sending at their next attempt
    await settle(down, other);
  });

  test('OD-W10-16 A: rows of an integration whose adapter is not composed are never read (D-11)', async () => {
    const deferred = await pending();
    const read = (adapterKeys: readonly string[]) =>
      inTx((t) =>
        webhookDeliveryRepository.listDueDeliveries(t, {
          state: 'PENDING',
          now: clock,
          limit: 1000,
          perIntegration: 1000,
          adapterKeys,
        }),
      );
    expect((await read(['scripted-partner'])).map((d) => d.id)).toContain(deferred.deliveryId);
    expect((await read(['another-partner'])).map((d) => d.id)).not.toContain(deferred.deliveryId);
    expect(await read([])).toEqual([]);
    await settle(deferred);
  });

  test('D-14: one open item per kind, subject and reason: a second reason on one integration is raised too', async () => {
    const w = await world();
    const raise = (reasonCode: string) =>
      inTx((t) =>
        attentionItemRepository.raiseAttentionItem(t, {
          kind: 'INTEGRATION_SYNC_FAILED',
          partnerId: w.partnerId,
          integrationId: w.integrationId,
          subjectId: w.integrationId,
          reasonCode,
          raisedAt: clock,
        }),
      );
    expect((await raise('CREDENTIAL_UNRESOLVED')).raised).toBe(true);
    expect((await raise('SIGNING_REFERENCE_MISSING')).raised).toBe(true);
    expect((await raise('CREDENTIAL_UNRESOLVED')).raised).toBe(false);
    expect((await attentionOf(w.integrationId)).map((i) => i.reason_code).sort()).toEqual([
      'CREDENTIAL_UNRESOLVED',
      'SIGNING_REFERENCE_MISSING',
    ]);
  });

  test("OD-W10-16 A: rank before age: with perIntegration 2 each integration's first row comes before any second", async () => {
    const x = await pending();
    await backlog(x, 2);
    const y = await pending();
    await backlog(y, 1);
    const rowsOf = async (integrationId: string) =>
      (
        await rows<{ id: string }>(
          `SELECT id FROM ecosystem.webhook_deliveries WHERE integration_id = $1
           ORDER BY created_at, id`,
          [integrationId],
        )
      ).map((row) => row.id);
    const [x0, x1] = await rowsOf(x.integrationId);
    const [y0, y1] = await rowsOf(y.integrationId);
    const mine = new Set([...(await rowsOf(x.integrationId)), ...(await rowsOf(y.integrationId))]);
    const read = await inTx((t) =>
      webhookDeliveryRepository.listDueDeliveries(t, {
        state: 'PENDING',
        now: clock,
        limit: 100_000,
        perIntegration: 2,
        adapterKeys: ['scripted-partner'],
      }),
    );
    // x's third row is past its perIntegration; y's first comes before x's second although younger
    expect(read.map((d) => d.id).filter((id) => mine.has(id))).toEqual([x0, y0, x1, y1]);
    await settle(x, y);
  });

  test('OD-W10-16 A: several hanging partners do not hold every lane before a healthy integration starts (review round 2)', async () => {
    const hanging = [await pending(), await pending(), await pending()];
    for (const h of hanging) await backlog(h, 1); // two due rows each
    const healthy = await pending();
    const down = new Set(hanging.map((h) => h.integrationId));
    let calls = 0;
    const adapter = {
      ...partner,
      adapterKey: partner.adapterKey,
      inboundVerifier: partner.inboundVerifier,
      testConnection: partner.testConnection.bind(partner),
      fetchCatalogPage: partner.fetchCatalogPage.bind(partner),
      deliver: (request: Parameters<ScriptedPartner['deliver']>[0]) => {
        calls += 1;
        const body = JSON.parse(new TextDecoder().decode(request.body)) as {
          data: { integration_id: string };
        };
        // a hanging partner: the lane's deadline cut the call (AMBIGUOUS)
        return Promise.resolve(
          down.has(body.data.integration_id)
            ? ({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' } as const)
            : ({ kind: 'ACKNOWLEDGED', status: 200 } as const),
        );
      },
    };
    const lane = laneWith(adapter, 1000, 10);
    const job = lane.integrationJobs.find((j) => j.name === ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    if (job === undefined) throw new Error('no job');
    // the run's bound is reached after four partner calls: room for one call per integration only
    await run(() =>
      job.run(
        Object.freeze({
          signal: new AbortController().signal,
          correlationId: randomUUID(),
          runBoundMs: 60_000,
          boundReached: () => calls >= 4,
        }),
      ),
    );
    expect(await stateOf(healthy.deliveryId)).toBe('ACKNOWLEDGED');
    for (const h of hanging) {
      // one attempt each, then the integration waited for the next run
      expect(await stateOf(h.deliveryId)).toBe('RETRYING');
    }
    expect(calls).toBe(4);
    await settle(...hanging, healthy);
  });
});
