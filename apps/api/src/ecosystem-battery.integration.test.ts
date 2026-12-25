import { randomUUID } from 'node:crypto';

import {
  ECOSYSTEM_JOBS,
  type EcosystemWorker,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './http/authentication.js';
import { createRouter } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { integrationWebhookRoutes } from './routes/integrations-webhook.js';
import { type EcosystemFixtures, ecosystemFixtures } from './test-support/ecosystem-fixtures.js';
import { createPropertyCall, homeowner } from './test-support/home-api.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-ECO-005 plan section 3, the failure battery's API half, on the real pipeline and PostgreSQL
 * with the scripted partner:
 *
 * - Duplicate inbound: the same signed callback twice through the partner ingress is applied once
 *   (one receipt marker, one audit row), the second answered `duplicate`.
 * - The ingress takes no session: a staff bearer credential without a signature is refused.
 * - The secret battery over the partner ingress (review round 1): a valid delivery, its duplicate,
 *   a bad signature and an unknown partner, then the inbound key, the signature the receiver
 *   expected and every credential variable name are searched for in the log records, the response
 *   bodies, the audit, outbox and idempotency rows and the metrics.
 * - Partner down during a homeowner journey (invariant 4; section 17): while the integration lane's
 *   call to the down partner hangs (held by a gate the test opens only after the core command has
 *   returned, then answering a timeout), a homeowner creates a property over HTTP and it completes; the
 *   delivery then ends FAILED_FINAL, the property is unchanged by it, and the failure is in the
 *   OD-W10-14 fallback list read over HTTP by staff.
 */
const PARTNER = 'eco005-acme';
const SECRET = 'eco005-battery-secret-0123456789abcdef-0123456789';
/** The lane's deadline on one partner call: far beyond the test, so the gate alone ends the hang. */
const DEADLINE_MS = 30_000;
const HANG_MS = 10_000;
const RETRY = { maxAttempts: 2, backoffMs: [50] };

type JobRunContext = Parameters<EcosystemWorker['integrationJobs'][number]['run']>[0];

const runContext = (): JobRunContext =>
  Object.freeze({
    signal: new AbortController().signal,
    correlationId: randomUUID(),
    runBoundMs: 60_000,
    boundReached: () => false,
  });

describe('FIX-ECO-005: the failure battery over the API (duplicate inbound, outage during a core command)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let partner: ScriptedPartner;
  let lane: EcosystemWorker;
  let fixtures: EcosystemFixtures;
  let server: ApiServer | undefined;
  let base = '';
  /** The server's and the lane's log records, and every ingress response body, for the scan. */
  const sink = createMemorySink();
  const bodies: string[] = [];
  /** While set, a scripted `slow` answer waits for it instead of its timer (the partner-down gate). */
  let gate: Promise<void> | undefined;
  const variables = Array.from(
    { length: 20 },
    () => `INTEGRATION_SECRET_ECO005B_${randomUUID().replaceAll('-', '').toUpperCase()}`,
  );
  const secrets = Object.fromEntries(variables.map((name) => [name, SECRET]));
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('no variable left');
    return name;
  };
  const sql = <R extends Record<string, unknown>>(text: string, params: (string | null)[] = []) =>
    world.sql<R>(text, params);
  const runJob = (name: string) =>
    runWithContext({ correlation_id: randomUUID() }, () => {
      const job = lane.integrationJobs.find((candidate) => candidate.name === name);
      if (job === undefined) return Promise.reject(new Error(`no job ${name}`));
      return job.run(runContext());
    });

  beforeAll(async () => {
    partner = createScriptedPartner({
      environment: 'development',
      partner: PARTNER,
      inboundKeyring: createKeyring([
        { secret: new SecretValue(SECRET), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => new Date(),
      sleep: (ms) =>
        gate ??
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }),
    });
    api = await startIdentityApi({
      ecosystem: {
        adapters: [partner],
        secrets,
        resolveDestination: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        partnerCallTimeoutMs: DEADLINE_MS,
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    const logger = createLogger({
      identity: {
        service_name: 'fixora-worker',
        service_version: 'test',
        environment: 'development',
      },
      sink,
      level: 'debug',
    });
    lane = createEcosystemWorker({
      database: a().database,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
      }),
      logger,
      adapters: [partner],
      secrets,
      partnerCallTimeoutMs: DEADLINE_MS,
      jobs: { delivery: RETRY },
    });
    fixtures = ecosystemFixtures({
      api: a(),
      staffUserId: world.reviewer.userId,
      partner,
      lane,
      take,
    });
    server = createApiServer({
      router: createRouter(
        integrationWebhookRoutes(
          [
            {
              partner: PARTNER,
              adapterKey: partner.adapterKey,
              verifier: partner.inboundVerifier,
              recorder: a().ecosystem.application.inboundRecorder({
                partnerKey: PARTNER,
                adapterKey: partner.adapterKey,
              }),
            },
          ],
          'development',
        ),
      ),
      logger,
      database: a().database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
  }, 120_000);
  afterAll(async () => {
    try {
      await server?.close(1000);
    } finally {
      await api?.close();
    }
  });

  let shared: Awaited<ReturnType<EcosystemFixtures['pendingDelivery']>> | undefined;
  /** One partner (the ingress's) with an ACTIVE integration, a pending delivery and a mapping. */
  async function acme() {
    if (shared !== undefined) return shared;
    shared = await fixtures.pendingDelivery(PARTNER);
    const partnerId = shared.partnerId;
    await runWithContext({ correlation_id: randomUUID() }, () =>
      a().faults.transaction((t) =>
        a().ecosystem.application.commands.mapExternalIdentifier(t, {
          actor: { type: 'user', userId: world.reviewer.userId },
          operationId: randomUUID(),
          partnerId,
          externalSource: 'crm',
          externalId: 'ACC-1',
          sourceVersion: 'v1',
          subjectType: 'PARTNER',
        }),
      ),
    );
    return shared;
  }
  /** Posts to the ingress; the response body is kept for the scan and returned parsed. */
  const post = async (
    partnerLabel: string,
    headers: Record<string, string>,
    body: Uint8Array,
  ): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(`${base}/webhooks/integrations/${partnerLabel}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
    const text = await response.text();
    bodies.push(text);
    return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  };
  const deliver = (event: { eventId: string; type: string; data: unknown }, headers = {}) => {
    const signed = partner.callback(event as never);
    return post(PARTNER, { ...signed.headers, ...headers }, signed.rawBody);
  };

  test('duplicate inbound: the same signed callback twice is applied once and audited once; the second answers duplicate', async () => {
    const w = await acme();
    const event = {
      eventId: `evt_${randomUUID()}`,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v2' },
    };
    const audited = () =>
      sql<{ n: string }>(
        "SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1 AND action LIKE 'ecosystem.%'",
        [w.integrationId],
      );
    const first = await deliver(event);
    expect(first.status).toBe(202);
    const once = await audited();
    const again = await deliver(event);
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({ data: { duplicate: true } });
    expect(await audited()).toEqual(once);
    expect(
      await sql(
        'SELECT 1 FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
        [`webhook:integrations.${PARTNER}`, event.eventId],
      ),
    ).toHaveLength(1);
    const [mapping] = await sql<{ source_version: string }>(
      "SELECT source_version FROM ecosystem.external_identifiers WHERE external_source = 'crm' AND partner_id = $1",
      [w.partnerId],
    );
    expect(mapping?.source_version).toBe('v2');
  });

  test('the ingress takes no session: a staff bearer credential without a signature is refused and records nothing', async () => {
    await acme();
    const eventId = `evt_${randomUUID()}`;
    const signed = partner.callback({
      eventId,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v9' },
    });
    const unsigned = Object.fromEntries(
      Object.entries(signed.headers).filter(([name]) => name !== 'fixora-webhook-signature'),
    );
    const refused = await post(
      PARTNER,
      { ...unsigned, authorization: `Bearer ${world.reviewer.principal.token}` },
      signed.rawBody,
    );
    expect(refused.status).toBe(401);
    expect(refused.body).toMatchObject({ error: { code: 'WEBHOOK_SIGNATURE_INVALID' } });
    expect(
      await sql('SELECT 1 FROM platform.idempotency_records WHERE idempotency_key = $1', [eventId]),
    ).toEqual([]);
  });

  test('partner down during a homeowner journey: the core command completes while the call hangs; the delivery ends FAILED_FINAL in the fallback list; the core record is unchanged', async () => {
    const w = await acme();
    const owner = await homeowner(a());
    const integrationBefore = await sql(
      'SELECT state, version FROM ecosystem.integrations WHERE id = $1',
      [w.integrationId],
    );
    // the partner is down: the first call hangs until the gate opens and then times out; so does
    // the retry. The gate opens only after the core command has returned, so no clock decides it.
    let open = (): void => undefined;
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    partner.script(
      'deliver',
      answer.slow(HANG_MS, answer.timeout<number>()),
      answer.timeout<number>(),
    );
    const calls = partner.calls.deliver;
    let laneDone = false;
    const attempt = runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name).then((result) => {
      laneDone = true;
      return result;
    });
    const waitUntil = Date.now() + 10_000;
    while (partner.calls.deliver === calls && Date.now() < waitUntil) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(partner.calls.deliver).toBe(calls + 1);
    // the core command, over HTTP, while the partner call is held
    let created: Awaited<ReturnType<typeof createPropertyCall>>;
    try {
      created = await createPropertyCall(a(), owner.principal, owner.householdId);
      // the lane is still inside the partner call: the core command never waited for it
      expect(laneDone).toBe(false);
    } finally {
      gate = undefined;
      open();
    }
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const propertyId = created.data.property_id as string;
    const property = () =>
      sql<{ t: string }>('SELECT row_to_json(p)::text AS t FROM home.properties p WHERE id = $1', [
        propertyId,
      ]);
    const propertyBefore = await property();
    expect(propertyBefore).toHaveLength(1);
    await attempt;
    let [row] = await sql<{ state: string; attempts_made: number }>(
      'SELECT state, attempts_made FROM ecosystem.webhook_deliveries WHERE id = $1',
      [w.deliveryId],
    );
    // the cut call is an ambiguous attempt: retried, never acknowledged
    expect(row).toMatchObject({ state: 'RETRYING', attempts_made: 1 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
    [row] = await sql<{ state: string; attempts_made: number }>(
      'SELECT state, attempts_made FROM ecosystem.webhook_deliveries WHERE id = $1',
      [w.deliveryId],
    );
    expect(row).toMatchObject({ state: 'FAILED_FINAL', attempts_made: 2 });
    // the person who must act finds it in the fallback list, over HTTP
    const listed = await a().call({
      operationId: 'listAttentionItems',
      method: 'GET',
      path: '/api/v1/manage/integrations/attention-items?limit=50',
      principal: world.reviewer.principal,
    });
    expect(listed.status).toBe(200);
    expect(listed.data.items).toContainEqual(
      expect.objectContaining({
        kind: 'DELIVERY_FAILED_FINAL',
        subject_id: w.deliveryId,
        reason_code: 'RETRY_BUDGET_EXHAUSTED',
        state: 'OPEN',
      }),
    );
    // invariant 4: neither the core record nor the integration moved
    expect(await property()).toEqual(propertyBefore);
    expect(
      await sql('SELECT state, version FROM ecosystem.integrations WHERE id = $1', [
        w.integrationId,
      ]),
    ).toEqual(integrationBefore);
  }, 60_000);

  test('the secret battery over the partner ingress: valid, duplicate, bad signature and unknown partner leave no key, expected signature or credential name anywhere', async () => {
    await acme();
    const event = {
      eventId: `evt_${randomUUID()}`,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v7' },
    };
    const signed = partner.callback(event);
    const header = signed.headers['fixora-webhook-signature'] ?? '';
    // the signature the receiver computes and expects for this body (the bad one is refused against it)
    const expected = /[0-9a-f]{64}/.exec(header)?.[0] ?? '';
    expect(expected).toHaveLength(64);
    const flipped = `${expected.slice(0, -1)}${expected.endsWith('0') ? '1' : '0'}`;
    const answers = [
      await post(PARTNER, signed.headers, signed.rawBody),
      await post(PARTNER, signed.headers, signed.rawBody),
      await post(
        PARTNER,
        { ...signed.headers, 'fixora-webhook-signature': header.replace(expected, flipped) },
        signed.rawBody,
      ),
      await post('eco005-unknown', signed.headers, signed.rawBody),
    ].map((answer) => answer.status);
    expect(answers).toEqual([202, 202, 401, 404]);
    const haystacks: Record<string, string> = {
      responses: bodies.join('\n'),
      logs: [...sink.records, ...a().sink.records]
        .map((record) => JSON.stringify(record))
        .join('\n'),
      audit: JSON.stringify(
        await sql('SELECT row_to_json(r)::text AS t FROM platform.audit_events r'),
      ),
      outbox: JSON.stringify(
        await sql('SELECT row_to_json(r)::text AS t FROM platform.outbox_events r'),
      ),
      idempotency: JSON.stringify(
        await sql('SELECT row_to_json(r)::text AS t FROM platform.idempotency_records r'),
      ),
      metrics: JSON.stringify([...a().metrics, ...a().identityMetrics]),
    };
    // the ingress's own log lines are among those scanned
    expect(haystacks.logs).toContain('receiveIntegrationWebhook');
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.length, where).toBeGreaterThan(0);
      for (const needle of [SECRET, expected, 'INTEGRATION_SECRET_']) {
        expect(text.includes(needle), `${needle.slice(0, 20)} in ${where}`).toBe(false);
      }
    }
  });
});
