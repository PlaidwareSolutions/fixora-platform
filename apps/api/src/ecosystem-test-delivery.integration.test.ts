import { randomUUID } from 'node:crypto';

import {
  ECOSYSTEM_JOBS,
  type EcosystemWorker,
  TEST_DELIVERY_REQUESTED_ACTION,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { SecretValue } from '@fixora/platform-config';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type PartnerDeliveryRequest, createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type EcosystemFixtures, ecosystemFixtures } from './test-support/ecosystem-fixtures.js';
import {
  type CallResult,
  type IdentityApi,
  startIdentityApi,
} from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-MGMT-009 Part 2 (the FIX-ECO-004 D-5 hand-off; plan decisions P2-D1 to P2-D4), on the real
 * HTTP pipeline and PostgreSQL:
 *
 * - `sendTestDelivery` is the only producer of `WEBHOOK_TEST`: one `PENDING` delivery to one
 *   unretired endpoint, a fresh `source_event_id` per action, the integration under test as the
 *   subject, the instant of the action, one audit row, no outbox event, and no integration version
 *   moved; an HTTP replay answers the same delivery;
 * - it is refused, writing nothing, without a current `WEBHOOK_TEST` entitlement, on an integration
 *   that does not operate, and for an endpoint that is retired or another integration's;
 * - the integration lane sends it like any other delivery: the partner receives the version 1
 *   partner contract with `event_type` `WEBHOOK_TEST`;
 * - the version 1 entitlement and delivery routes are retired in place and never answer the key,
 *   while their `/v2` successors do.
 */
const SECRET = 'mgmt009-planted-secret-4b7d2a-0123456789abcdef-0123456789';

describe('FIX-MGMT-009 Part 2: the test delivery and the version 2 routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let partner: ScriptedPartner;
  let lane: EcosystemWorker;
  const sent: PartnerDeliveryRequest[] = [];
  const variables = Array.from(
    { length: 40 },
    () => `INTEGRATION_SECRET_MGMT009_${randomUUID().replaceAll('-', '').toUpperCase()}`,
  );
  const secrets = Object.fromEntries(variables.map((name) => [name, SECRET]));
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('no variable left');
    return name;
  };
  const sql = <R extends Record<string, unknown>>(text: string, params: (string | null)[] = []) =>
    world.sql<R>(text, params);

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    key: string = randomUUID(),
  ): Promise<CallResult> =>
    a().call({
      operationId,
      method,
      path: `/api/v1/manage${path}`,
      principal: world.reviewer.principal,
      ...(method === 'POST' ? { key, body: body ?? {} } : {}),
    });

  beforeAll(async () => {
    const scripted = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        { secret: new SecretValue(SECRET), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => new Date(),
    });
    // the same partner, recording what the lane hands it to send
    // the same partner (the scripted one is frozen, so a proxy over an empty target reads through
    // to it), recording what the lane hands it to send
    const deliver: ScriptedPartner['deliver'] = (request, context) => {
      sent.push(request);
      return scripted.deliver(request, context);
    };
    partner = new Proxy({} as ScriptedPartner, {
      get: (_target, property) =>
        property === 'deliver' ? deliver : (Reflect.get(scripted, property) as unknown),
    });
    api = await startIdentityApi({
      ecosystem: {
        adapters: [partner],
        secrets,
        resolveDestination: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        partnerCallTimeoutMs: 200,
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    lane = createEcosystemWorker({
      database: a().database,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
      }),
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
        level: 'debug',
      }),
      adapters: [partner],
      secrets,
      partnerCallTimeoutMs: 200,
    });
  }, 300_000);
  afterAll(async () => {
    await api?.close();
  });

  const fixtures = (): EcosystemFixtures =>
    ecosystemFixtures({ api: a(), staffUserId: world.reviewer.userId, partner, lane, take });

  /** An active, signed integration; with `entitled`, its partner holds WEBHOOK_TEST. */
  async function testable(entitled = true) {
    const partnerId = await fixtures().newPartner();
    const i = await fixtures().newIntegration(partnerId, 'ACTIVE', { signed: true });
    const entitlementId = entitled ? await fixtures().grant(partnerId, 'WEBHOOK_TEST') : '';
    return { partnerId, ...i, endpointId: i.endpointId ?? '', entitlementId };
  }

  async function written(integrationId: string): Promise<string> {
    const [row] = await sql<{ d: string; a: string; o: string; v: string }>(
      `SELECT (SELECT count(*) FROM ecosystem.webhook_deliveries WHERE integration_id = $1)::text AS d,
              (SELECT count(*) FROM platform.audit_events WHERE action = $2)::text AS a,
              (SELECT count(*) FROM platform.outbox_events WHERE event_type LIKE 'fixora.ecosystem.%')::text AS o,
              (SELECT version FROM ecosystem.integrations WHERE id = $1)::text AS v`,
      [integrationId, TEST_DELIVERY_REQUESTED_ACTION],
    );
    return JSON.stringify(row);
  }

  test('one PENDING WEBHOOK_TEST delivery to the endpoint, a fresh source event, one audit row, no event, no version moved; a replay answers the same delivery', async () => {
    const f = await testable();
    const [before] = await sql<{ o: string; v: number }>(
      `SELECT (SELECT count(*) FROM platform.outbox_events)::text AS o,
              (SELECT version FROM ecosystem.integrations WHERE id = $1) AS v`,
      [f.integrationId],
    );
    const key = randomUUID();
    const path = `/integrations/${f.integrationId}/test-deliveries`;
    const body = { webhook_endpoint_id: f.endpointId };
    const first = await call('sendTestDelivery', 'POST', path, body, key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.data).toMatchObject({
      integration_id: f.integrationId,
      webhook_endpoint_id: f.endpointId,
      event_type: 'WEBHOOK_TEST',
      state: 'PENDING',
      version: 1,
    });
    const replay = await call('sendTestDelivery', 'POST', path, body, key);
    expect(replay.status).toBe(201);
    expect(replay.data.id).toBe(first.data.id);

    const rows = await sql<{
      id: string;
      partner_id: string;
      event_type: string;
      source_event_id: string;
      subject_integration_id: string;
      source_occurred_at: Date;
      key: string;
    }>(
      `SELECT d.id, d.partner_id, d.event_type, d.source_event_id, d.subject_integration_id,
              d.source_occurred_at, e.entitlement_key AS key
         FROM ecosystem.webhook_deliveries d
         JOIN ecosystem.partner_entitlements e ON e.id = d.partner_entitlement_id
        WHERE d.integration_id = $1`,
      [f.integrationId],
    );
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      id: first.data.id,
      partner_id: f.partnerId,
      event_type: 'WEBHOOK_TEST',
      subject_integration_id: f.integrationId,
      key: 'WEBHOOK_TEST',
    });
    expect(Math.abs((row?.source_occurred_at.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    // the source event is fresh: no outbox row has that id, and none was written
    const [event] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM platform.outbox_events WHERE id = $1',
      [row?.source_event_id ?? ''],
    );
    expect(event?.n).toBe('0');
    const [after] = await sql<{ o: string; v: number }>(
      `SELECT (SELECT count(*) FROM platform.outbox_events)::text AS o,
              (SELECT version FROM ecosystem.integrations WHERE id = $1) AS v`,
      [f.integrationId],
    );
    expect(after).toEqual(before);
    const audit = await sql<{ actor_id: string; after_summary: unknown }>(
      `SELECT actor_id, after_summary FROM platform.audit_events
        WHERE action = $1 AND resource_id = $2`,
      [TEST_DELIVERY_REQUESTED_ACTION, f.integrationId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_id).toBe(world.reviewer.userId);
    // ids, the closed key and the state only: no address, no variable name
    expect(audit[0]?.after_summary).toEqual({
      webhook_delivery_id: first.data.id,
      webhook_endpoint_id: f.endpointId,
      event_type: 'WEBHOOK_TEST',
      state: 'PENDING',
    });

    // a second action is a second delivery with its own source event
    const second = await call('sendTestDelivery', 'POST', path, body);
    expect(second.status).toBe(201);
    const sources = await sql<{ source_event_id: string }>(
      'SELECT source_event_id FROM ecosystem.webhook_deliveries WHERE integration_id = $1',
      [f.integrationId],
    );
    expect(new Set(sources.map((s) => s.source_event_id)).size).toBe(2);
  });

  test('refused, writing nothing: no entitlement, a revoked one, an integration that does not operate, a retired or foreign endpoint', async () => {
    const cases: {
      name: string;
      status: number;
      code: string;
      reason?: string;
      f: () => Promise<{ integrationId: string; endpointId: string }>;
    }[] = [
      {
        name: 'no WEBHOOK_TEST entitlement',
        status: 422,
        code: 'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
        reason: 'ENTITLEMENT_NOT_CURRENT',
        f: () => testable(false),
      },
      {
        name: 'a revoked WEBHOOK_TEST entitlement',
        status: 422,
        code: 'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
        reason: 'ENTITLEMENT_NOT_CURRENT',
        f: async () => {
          const t = await testable();
          const revoked = await call(
            'revokePartnerEntitlementV2',
            'POST',
            `/partners/${t.partnerId}/entitlements/${t.entitlementId}/revoke/v2`,
            { expected_version: 1, reason_code: 'TEST_FINISHED' },
          );
          expect(revoked.status).toBe(200);
          return t;
        },
      },
      {
        name: 'an integration that does not operate',
        status: 422,
        code: 'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
        reason: 'INTEGRATION_NOT_OPERATING',
        f: async () => {
          const partnerId = await fixtures().newPartner();
          const i = await fixtures().newIntegration(partnerId, 'CONFIGURED', { signed: true });
          await fixtures().grant(partnerId, 'WEBHOOK_TEST');
          return { integrationId: i.integrationId, endpointId: i.endpointId ?? '' };
        },
      },
      {
        name: "another integration's endpoint",
        status: 404,
        code: 'INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND',
        f: async () => {
          const t = await testable();
          const other = await testable();
          return { integrationId: t.integrationId, endpointId: other.endpointId };
        },
      },
      {
        name: 'a retired endpoint',
        status: 404,
        code: 'INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND',
        f: async () => {
          const t = await testable();
          const base = `/integrations/${t.integrationId}`;
          const registered = await call(
            'registerWebhookEndpoint',
            'POST',
            `${base}/webhook-endpoints`,
            {
              expected_version: t.version,
              url: 'https://hooks.acme-partner.com/second',
            },
          );
          expect(registered.status).toBe(200);
          const endpoints = registered.data.endpoints as { id: string }[];
          const second = endpoints.find((e) => e.id !== t.endpointId)?.id ?? '';
          const retired = await call(
            'retireWebhookEndpoint',
            'POST',
            `${base}/webhook-endpoints/${second}/retire`,
            { expected_version: registered.data.version },
          );
          expect(retired.status).toBe(200);
          return { integrationId: t.integrationId, endpointId: second };
        },
      },
      {
        name: 'a disabled integration',
        status: 422,
        code: 'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
        reason: 'INTEGRATION_NOT_OPERATING',
        f: async () => {
          const t = await testable();
          const disabled = await call(
            'disableIntegration',
            'POST',
            `/integrations/${t.integrationId}/disable`,
            {
              expected_version: t.version,
              reason_code: 'TEST_FINISHED',
            },
          );
          expect(disabled.status).toBe(200);
          return t;
        },
      },
      {
        name: 'a body without an endpoint id',
        status: 400,
        code: 'INTEGRATION_REQUEST_INVALID',
        f: async () => ({ ...(await testable()), endpointId: 'not-a-uuid' }),
      },
    ];
    for (const c of cases) {
      const f = await c.f();
      const before = await written(f.integrationId);
      const got = await call(
        'sendTestDelivery',
        'POST',
        `/integrations/${f.integrationId}/test-deliveries`,
        {
          webhook_endpoint_id: f.endpointId,
        },
      );
      expect([got.status, got.code], c.name).toEqual([c.status, c.code]);
      if (c.reason !== undefined) {
        expect((got.body as { error?: { details?: unknown } }).error?.details, c.name).toEqual({
          reason: c.reason,
        });
      }
      expect(await written(f.integrationId), c.name).toBe(before);
    }
  });

  test('a DEGRADED integration still operates: the test delivery is queued', async () => {
    const partnerId = await fixtures().newPartner();
    const i = await fixtures().newIntegration(partnerId, 'DEGRADED', { signed: true });
    await fixtures().grant(partnerId, 'WEBHOOK_TEST');
    const got = await call(
      'sendTestDelivery',
      'POST',
      `/integrations/${i.integrationId}/test-deliveries`,
      {
        webhook_endpoint_id: i.endpointId,
      },
    );
    expect([got.status, got.data.event_type, got.data.state]).toEqual([
      201,
      'WEBHOOK_TEST',
      'PENDING',
    ]);
  });

  test('the lane sends it like any other delivery: the partner contract version 1 with event_type WEBHOOK_TEST', async () => {
    const f = await testable();
    const queued = await call(
      'sendTestDelivery',
      'POST',
      `/integrations/${f.integrationId}/test-deliveries`,
      {
        webhook_endpoint_id: f.endpointId,
      },
    );
    expect(queued.status).toBe(201);
    partner.script('deliver', ...Array.from({ length: 20 }, () => answer.success(200)));
    sent.length = 0;
    await runWithContext({ correlation_id: randomUUID() }, () => {
      const job = lane.integrationJobs.find((j) => j.name === ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
      if (job === undefined) throw new Error('no delivery job');
      return job.run({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: 60_000,
        boundReached: () => false,
      });
    });
    const mine = sent.find((r) => r.deliveryId === queued.data.id);
    expect(mine, 'the test delivery was handed to the partner').toBeDefined();
    const contract = JSON.parse(new TextDecoder().decode(mine?.body)) as Record<string, unknown>;
    expect(contract).toMatchObject({
      contract: 'fixora.partner-webhook',
      contract_version: 1,
      delivery_id: queued.data.id,
      event_type: 'WEBHOOK_TEST',
      data: { partner_id: f.partnerId, integration_id: f.integrationId },
    });
    const read = await call(
      'getWebhookDeliveryV2',
      'GET',
      `/integrations/${f.integrationId}/webhook-deliveries/${String(queued.data.id)}/v2`,
    );
    expect(read.status).toBe(200);
    expect(read.data.state).toBe('ACKNOWLEDGED');
  });

  test('version 1 is retired in place: it never answers WEBHOOK_TEST, while /v2 does', async () => {
    const f = await testable();
    // grant: version 1 refuses the key before anything is written; version 2 grants it
    const partnerId = await fixtures().newPartner();
    const refused = await call(
      'grantPartnerEntitlement',
      'POST',
      `/partners/${partnerId}/entitlements`,
      {
        entitlement_key: 'WEBHOOK_TEST',
        reason_code: 'TEST_DELIVERIES',
      },
    );
    expect([refused.status, refused.code]).toEqual([400, 'INTEGRATION_REQUEST_INVALID']);
    const [none] = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM ecosystem.partner_entitlements WHERE partner_id = $1',
      [partnerId],
    );
    expect(none?.n).toBe('0');
    // list: version 1 omits it, version 2 lists it
    const v1 = await call('getPartnerEntitlements', 'GET', `/partners/${f.partnerId}/entitlements`);
    const v2 = await call(
      'getPartnerEntitlementsV2',
      'GET',
      `/partners/${f.partnerId}/entitlements/v2`,
    );
    const keys = (r: CallResult) =>
      (r.data.items as { entitlement_key: string }[]).map((e) => e.entitlement_key);
    expect(keys(v1)).not.toContain('WEBHOOK_TEST');
    expect(keys(v2)).toContain('WEBHOOK_TEST');
    // delivery read: version 1 answers not found for a test delivery, version 2 answers it
    const queued = await call(
      'sendTestDelivery',
      'POST',
      `/integrations/${f.integrationId}/test-deliveries`,
      {
        webhook_endpoint_id: f.endpointId,
      },
    );
    const at = `/integrations/${f.integrationId}/webhook-deliveries/${String(queued.data.id)}`;
    const old = await call('getWebhookDelivery', 'GET', at);
    expect([old.status, old.code]).toEqual([404, 'ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND']);
    const current = await call('getWebhookDeliveryV2', 'GET', `${at}/v2`);
    expect([current.status, current.data.event_type]).toEqual([200, 'WEBHOOK_TEST']);
    // revoke: version 1 answers not found and its transaction rolls back; the grant stays current
    const revokeOld = await call(
      'revokePartnerEntitlement',
      'POST',
      `/partners/${f.partnerId}/entitlements/${f.entitlementId}/revoke`,
      { expected_version: 1, reason_code: 'TEST_FINISHED' },
    );
    expect([revokeOld.status, revokeOld.code]).toEqual([
      404,
      'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND',
    ]);
    const [still] = await sql<{ revoked_at: Date | null; version: number }>(
      'SELECT revoked_at, version FROM ecosystem.partner_entitlements WHERE id = $1',
      [f.entitlementId],
    );
    expect(still).toEqual({ revoked_at: null, version: 1 });
    const revokeNew = await call(
      'revokePartnerEntitlementV2',
      'POST',
      `/partners/${f.partnerId}/entitlements/${f.entitlementId}/revoke/v2`,
      { expected_version: 1, reason_code: 'TEST_FINISHED' },
    );
    expect([revokeNew.status, revokeNew.data.current]).toEqual([200, false]);
    // version 1 answers not found whatever the entitlement's state or version: neither a revoked
    // one nor a stale version tells it apart from an unknown one (review M1)
    for (const expected_version of [1, 2, 99]) {
      const again = await call(
        'revokePartnerEntitlement',
        'POST',
        `/partners/${f.partnerId}/entitlements/${f.entitlementId}/revoke`,
        { expected_version, reason_code: 'TEST_FINISHED' },
      );
      expect([again.status, again.code], String(expected_version)).toEqual([
        404,
        'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND',
      ]);
    }
  });
});
