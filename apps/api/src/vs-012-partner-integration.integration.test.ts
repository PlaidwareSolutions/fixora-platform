import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  DELIVERY_CONSUMERS,
  ECOSYSTEM_JOBS,
  type EcosystemWorker,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import {
  type PartnerDeliveryRequest,
  createKeyring,
  signDelivery,
  verifySignature,
} from '@fixora/platform-integrations';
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
import { ecosystemRoutes } from './routes/ecosystem.js';
import { integrationWebhookRoutes } from './routes/integrations-webhook.js';
import { stubEcosystemRoutes } from './test-support/domains.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-VS-012 Part 1 (plan `docs/implementation/FIX-VS-012-plan.md`): the partner integration and
 * webhook flow as ONE journey on the real HTTP pipeline, PostgreSQL and the composed Authorizer,
 * with the scripted partner (OD-W10-03 A) and a receiver that holds its own copy of the signing
 * value. It proves the Phase K exit gate server side: a partner failure does not change what a core
 * journey leaves behind.
 *
 * 1. staff creates the partner and the integration, references its credentials, tests and activates;
 * 2. the test-event entitlement is granted and the endpoint registered; a disallowed destination is
 *    refused and changes nothing;
 * 3. the entitled test event leaves once, signed; the receiver verifies it with its own value; it is
 *    ACKNOWLEDGED only from the confirmed answer; a replay leaves one delivery;
 * 4. a signed inbound webhook is applied once to `ecosystem` state; a replay changes nothing; a bad
 *    signature is refused and records nothing;
 * 5. the partner down: RETRYING, then FAILED_FINAL, in the items-needing-a-person list, resolved by
 *    a person with a code, audited; an ambiguous answer is never success;
 * 6. a core journey with the partner healthy and with it down leaves the same fingerprint;
 * 7. degrade, recover, rotate the signing reference (the receiver's old value no longer verifies),
 *    disable (nothing further is attempted);
 * 8. anonymous, a homeowner, a technician, an `ops_agent` and a stale staff session are refused on
 *    every route and leave nothing; the evidence table; the secret and personal-data scans.
 *
 * Deviations from the plan are recorded in its section 6 (D-1a, D-7a).
 */
const PARTNER = 'vs012-scripted';
const INBOUND_SECRET = 'vs012-canary-inbound-0123456789abcdef-0123456789abcdef';
const SIGNING_A = 'vs012-canary-signing-a-0123456789abcdef-0123456789abcd';
const SIGNING_B = 'vs012-canary-signing-b-0123456789abcdef-0123456789abcd';
const CANARIES = [INBOUND_SECRET, SIGNING_A, SIGNING_B] as const;
const ACTIVE_FROM = new Date('2026-11-01T00:00:00Z');
const RETRY = { maxAttempts: 2, backoffMs: [50] };
/** The lane's deadline on one partner call: far beyond the test, so the gate alone ends a hang. */
const DEADLINE_MS = 30_000;
const HANG_MS = 10_000;
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  stale: {
    authenticatedAt: minutes(60),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(60),
  },
} as const;

/**
 * The events each staff step leaves, and no other step leaves any: a credential reference, an
 * endpoint, an entitlement, a connection test, a recovery, a test delivery and a resolution are
 * audited but emit nothing (as FIX-ECO-002 and FIX-ECO-004 built them).
 */
/** Every staff mutation leaves exactly one audit row under its own correlation id; a read or a replay leaves none. */
const AUDITS_OF_STEP: Record<string, number> = Object.fromEntries(
  [
    'create partner',
    'create integration',
    'register endpoint',
    'reference the signing credential',
    'reference the inbound credential',
    'configure',
    'test (partner answers)',
    'grant the health-event entitlement',
    'activate',
    'grant the test-event entitlement',
    'send the test event',
    'map an external identifier',
    'send the test event (partner down)',
    'resolve the item with a code',
    'degrade',
    'recover',
    'add the new signing reference',
    'send the test event during the overlap',
    'retire the old signing reference',
    'send the test event after the old reference is retired',
    'queue a test event before disabling',
    'disable',
  ].map((step) => [step, 1]),
);
const STAFF_HOPS = 27;
/** 1 disallowed destination, 1 send while disabled, 4 actors on 30 routes, 1 stale session on 19 mutations. */
const REFUSALS = 141;
const EVENTS_OF_STEP: Record<string, readonly string[]> = {
  'create partner': ['fixora.ecosystem.partner_created'],
  configure: ['fixora.ecosystem.integration_configured'],
  activate: ['fixora.ecosystem.integration_activated'],
  'map an external identifier': ['fixora.ecosystem.external_identifier_mapped'],
  degrade: ['fixora.ecosystem.integration_degraded'],
  disable: ['fixora.ecosystem.integration_disabled'],
};

interface Evidence {
  readonly n: number;
  readonly scenario: string;
  readonly step: string;
  readonly actor: string;
  readonly operation: string;
  readonly status: number;
  readonly code: string | null;
  readonly outcome: string;
  readonly at: string;
  readonly correlation_id: string | null;
  readonly actor_user_id: string | null;
}

interface Actor {
  readonly principal: Principal | undefined;
  readonly name: string;
  readonly userId?: string;
}

/** What the receiver saw of one attempt: which of its own values verified the signature. */
interface Received {
  readonly deliveryId: string;
  readonly body: string;
  readonly signed: boolean;
  readonly verifiesWithA: boolean;
  readonly verifiesWithB: boolean;
}

type JobRunContext = Parameters<EcosystemWorker['integrationJobs'][number]['run']>[0];

const keyringOf = (value: string) =>
  createKeyring([{ secret: new SecretValue(value), activeFrom: ACTIVE_FROM }]);

describe('FIX-VS-012 part 1: partner integration and webhook flow end to end (server side)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let partner: ScriptedPartner;
  let lane: EcosystemWorker;
  let server: ApiServer | undefined;
  let base = '';
  const laneSink = createMemorySink();
  /** While set, a scripted `slow` answer waits for it instead of its timer (the partner-down gate). */
  let gate: Promise<void> | undefined;
  const received: Received[] = [];
  /**
   * Partner calls made with no scripted answer left. The lane counts a throwing adapter as an
   * ambiguous answer, so without this an empty script would pass for a scripted outage.
   */
  const unscripted: string[] = [];
  const responses: string[] = [];
  const evidence: Evidence[] = [];
  let scenario = 'setup';

  const hex = (): string => randomUUID().replaceAll('-', '').toUpperCase();
  const VAR_INBOUND = `INTEGRATION_SECRET_VS012_${hex()}`;
  const VAR_SIGNING_A = `INTEGRATION_SECRET_VS012_${hex()}`;
  const VAR_SIGNING_B = `INTEGRATION_SECRET_VS012_${hex()}`;
  const secrets = {
    [VAR_INBOUND]: INBOUND_SECRET,
    [VAR_SIGNING_A]: SIGNING_A,
    [VAR_SIGNING_B]: SIGNING_B,
  };

  // the journey's state, carried from step to step
  let partnerId = '';
  let integrationId = '';
  let version = 0;
  let endpointId = '';
  let firstDeliveryId = '';
  let failedDeliveryId = '';
  let healthyPrint = '';
  let downPrint = '';
  /** Every homeowner, home and job identifier the core journeys produced (D-6). */
  const personal: string[] = [];

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  const staff = (): Actor => ({
    principal: world.reviewer.principal,
    name: 'platform-admin',
    userId: world.reviewer.userId,
  });

  /** A call by a named actor through its own session, recorded as one step of the proof (D-5). */
  async function act(
    step: string,
    who: Actor,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    key: string = randomUUID(),
  ): Promise<CallResult> {
    const result = await a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who.principal === undefined ? {} : { principal: who.principal }),
      ...(method === 'POST' ? { key, body: body ?? {} } : {}),
    });
    if (path.startsWith('/manage/')) responses.push(JSON.stringify(result.body));
    evidence.push({
      n: evidence.length + 1,
      scenario,
      step,
      actor: who.name,
      operation: operationId,
      status: result.status,
      code: result.code ?? null,
      outcome: result.status < 300 ? 'ok' : `refused ${String(result.code ?? result.status)}`,
      at: new Date().toISOString(),
      correlation_id:
        (result.body.meta as { correlation_id?: string } | undefined)?.correlation_id ?? null,
      actor_user_id: who.userId ?? null,
    });
    return result;
  }
  const ok = (result: CallResult, status = 200): CallResult => {
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    return result;
  };

  /** Runs one lane job by hand and holds it to its summary: a unit that throws is never hidden. */
  const runJob = async (name: string, summary: Record<string, number>): Promise<void> => {
    const result = await runWithContext({ correlation_id: randomUUID() }, () => {
      const job = lane.integrationJobs.find((candidate) => candidate.name === name);
      if (job === undefined) return Promise.reject(new Error(`no job ${name}`));
      const context: JobRunContext = Object.freeze({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: 60_000,
        boundReached: () => false,
      });
      return job.run(context);
    });
    expect([name, result]).toEqual([
      name,
      { outcome: 'succeeded', summary: { failed: 0, ...summary } },
    ]);
  };
  const delivery = async (id: string) => {
    const [row] = await sql<{ state: string; attempts_made: number }>(
      'SELECT state, attempts_made FROM ecosystem.webhook_deliveries WHERE id = $1',
      [id],
    );
    return row;
  };
  const sendTest = async (step: string, key?: string): Promise<CallResult> =>
    act(
      step,
      staff(),
      'sendTestDelivery',
      'POST',
      `/manage/integrations/${integrationId}/test-deliveries`,
      { webhook_endpoint_id: endpointId },
      key,
    );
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
  ] as const;
  /** Every row of every Ecosystem table, the Ecosystem audit rows and the outbox: unchanged by a refusal. */
  const written = async (): Promise<string> =>
    JSON.stringify(
      await sql(
        `SELECT ${ECOSYSTEM_TABLES.map(
          (table) =>
            `(SELECT coalesce(md5(string_agg(t::text, ',' ORDER BY t::text)), '') FROM ecosystem.${table} t) AS ${table}`,
        ).join(', ')},
                (SELECT count(*) FROM platform.audit_events WHERE action LIKE 'ecosystem.%')::text AS audit,
                (SELECT count(*) FROM platform.outbox_events)::text AS outbox`,
      ),
    );

  beforeAll(async () => {
    const scripted = createScriptedPartner({
      environment: 'development',
      partner: PARTNER,
      inboundKeyring: keyringOf(INBOUND_SECRET),
      now: () => new Date(),
      sleep: (ms) =>
        gate ??
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        }),
    });
    // The receiver (D-2a): it holds its own copies of the signing values, never the lane's keyring.
    // In script mode no transport signs, so `signed` means only that the lane resolved a keyring;
    // what is proven is WHICH referenced value that keyring holds.
    // The lane hands the adapter the bytes and the keyring it resolved from the reference; the
    // receiver signs those bytes as the transport would and verifies them against each of its own
    // values, then answers what the scenario scripted.
    const deliver: ScriptedPartner['deliver'] = (request: PartnerDeliveryRequest, context) => {
      const at = new Date();
      const headers =
        request.keyring === undefined
          ? undefined
          : signDelivery({
              deliveryId: request.deliveryId,
              body: request.body,
              keyring: request.keyring,
              now: at,
            });
      const verifies = (value: string): boolean =>
        headers !== undefined &&
        verifySignature({
          header: (name) => headers[name],
          body: request.body,
          keyring: keyringOf(value),
          now: at,
        }) === request.deliveryId;
      received.push({
        deliveryId: request.deliveryId,
        body: new TextDecoder().decode(request.body),
        signed: headers !== undefined,
        verifiesWithA: verifies(SIGNING_A),
        verifiesWithB: verifies(SIGNING_B),
      });
      try {
        return scripted.deliver(request, context);
      } catch (error) {
        unscripted.push('deliver');
        throw error;
      }
    };
    const testConnection: ScriptedPartner['testConnection'] = (context) => {
      try {
        return scripted.testConnection(context);
      } catch (error) {
        unscripted.push('testConnection');
        throw error;
      }
    };
    partner = new Proxy({} as ScriptedPartner, {
      get: (_target, property) =>
        property === 'deliver'
          ? deliver
          : property === 'testConnection'
            ? testConnection
            : (Reflect.get(scripted, property) as unknown),
    });
    api = await startIdentityApi({
      sessions: SESSIONS,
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
      sink: laneSink,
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
  }, 300_000);

  afterAll(async () => {
    try {
      await server?.close(1000);
      const file = process.env.VS012_EVIDENCE_FILE;
      if (file !== undefined && file !== '') appendFileSync(file, `${JSON.stringify(evidence)}\n`);
    } finally {
      await api?.close();
    }
  });

  const inbound = async (
    event: { eventId: string; type: string; data: unknown },
    tamper = false,
  ): Promise<{ status: number; body: unknown }> => {
    const signed = partner.callback(event as never);
    const headers: Record<string, string> = { ...signed.headers };
    if (tamper) {
      const header = headers['fixora-webhook-signature'] ?? '';
      const last = header.endsWith('0') ? '1' : '0';
      headers['fixora-webhook-signature'] = `${header.slice(0, -1)}${last}`;
    }
    const response = await fetch(`${base}/webhooks/integrations/${PARTNER}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: signed.rawBody,
    });
    const text = await response.text();
    responses.push(text);
    return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  };

  // ---- the core journey (D-7a) -----------------------------------------------------------------
  /**
   * A short core journey over the real routes: a homeowner adds a home, the assigned technician
   * goes en route to the homeowner's appointment, the homeowner reads it. The request, its
   * assignment and its appointment are seeded as the FIX-FUL-002 Part B suite seeds them (booking
   * and matching end to end are FIX-VS-004's proof). Answers the journey's fingerprint: states,
   * versions, and the type and count of every event it left, without ids or times.
   */
  async function coreJourney(label: string): Promise<string> {
    scenario = `6 core (${label})`;
    const company = await world.company();
    const technician: Person = company.tech;
    const technicianId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, technician.userId],
    );
    const owner = await homeowner(a());
    const ownerActor: Actor = {
      principal: owner.principal,
      name: 'homeowner',
      userId: owner.userId,
    };
    const outboxBefore = await sql<{ id: string }>('SELECT id FROM platform.outbox_events');
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    const requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    const appointmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', now() + interval '3 days', now() + interval '3 days 2 hours')`,
      [appointmentId, requestId, assignmentId, technicianId],
    );
    const enRoute = ok(
      await act(
        'technician goes en route',
        { principal: technician.principal, name: 'technician', userId: technician.userId },
        'markTechnicianEnRoute',
        'POST',
        `/technician/appointments/${appointmentId}/en-route`,
      ),
    );
    expect(enRoute.data).toMatchObject({ appointment: { state: 'EN_ROUTE' } });
    const read = ok(
      await act(
        'homeowner reads the appointment',
        ownerActor,
        'getAppointment',
        'GET',
        `/appointments/${appointmentId}`,
      ),
    );
    personal.push(
      owner.userId,
      owner.householdId,
      propertyId,
      requestId,
      appointmentId,
      technician.userId,
    );
    const known = new Set(outboxBefore.map((row) => row.id));
    const events = (
      await sql<{ id: string; event_type: string }>(
        `SELECT id, event_type FROM platform.outbox_events WHERE event_type NOT LIKE 'fixora.ecosystem.%'`,
      )
    )
      .filter((row) => !known.has(row.id))
      .map((row) => row.event_type)
      .sort();
    const [property] = await sql<{ version: number }>(
      'SELECT version FROM home.properties WHERE id = $1',
      [propertyId],
    );
    const [appointment] = await sql<{ state: string; version: number }>(
      'SELECT state, version FROM fulfillment.appointments WHERE id = $1',
      [appointmentId],
    );
    const [request] = await sql<{ state: string }>(
      'SELECT state FROM fulfillment.service_requests WHERE id = $1',
      [requestId],
    );
    return JSON.stringify({
      property,
      appointment,
      request,
      read: { state: read.data.state, version: read.data.version },
      events,
    });
  }

  // ---- 1 and 2 ---------------------------------------------------------------------------------
  test('1. staff creates the partner and the integration, references its credentials, tests and activates', async () => {
    scenario = '1 set up';
    const created = ok(
      await act('create partner', staff(), 'createPartner', 'POST', '/manage/partners', {
        partner_key: PARTNER,
        display_name: 'Scripted Partner',
      }),
      201,
    );
    partnerId = String(created.data.id);
    const integration = ok(
      await act(
        'create integration',
        staff(),
        'createIntegration',
        'POST',
        '/manage/integrations',
        {
          partner_id: partnerId,
          adapter_key: 'scripted-partner',
        },
      ),
      201,
    );
    integrationId = String(integration.data.id);
    version = Number(integration.data.version);
    const at = `/manage/integrations/${integrationId}`;

    scenario = '2 endpoint and entitlement';
    // a disallowed destination is refused by the guard and changes nothing
    const before = await written();
    const disallowed = await act(
      'register a private address',
      staff(),
      'registerWebhookEndpoint',
      'POST',
      `${at}/webhook-endpoints`,
      { expected_version: version, url: 'https://10.0.0.5/in' },
    );
    expect([disallowed.status, disallowed.code], JSON.stringify(disallowed.body)).toEqual([
      422,
      'INTEGRATION_ENDPOINT_REFUSED',
    ]);
    expect(await written()).toBe(before);
    const registered = ok(
      await act(
        'register endpoint',
        staff(),
        'registerWebhookEndpoint',
        'POST',
        `${at}/webhook-endpoints`,
        {
          expected_version: version,
          url: 'https://hooks.acme-partner.com/in',
        },
      ),
    );
    version = Number(registered.data.version);
    endpointId = String((registered.data.endpoints as { id: string }[])[0]?.id);

    scenario = '1 set up';
    const signing = ok(
      await act(
        'reference the signing credential',
        staff(),
        'rotateIntegrationCredential',
        'POST',
        `${at}/credential-rotations`,
        {
          expected_version: version,
          add: {
            purpose: 'OUTBOUND_SIGNING',
            webhook_endpoint_id: endpointId,
            variable_name: VAR_SIGNING_A,
          },
        },
      ),
    );
    version = Number(signing.data.version);
    const verification = ok(
      await act(
        'reference the inbound credential',
        staff(),
        'rotateIntegrationCredential',
        'POST',
        `${at}/credential-rotations`,
        {
          expected_version: version,
          add: { purpose: 'INBOUND_VERIFICATION', variable_name: VAR_INBOUND },
        },
      ),
    );
    version = Number(verification.data.version);
    const configured = ok(
      await act('configure', staff(), 'configureIntegration', 'POST', `${at}/configure`, {
        expected_version: version,
      }),
    );
    expect(configured.data.state).toBe('CONFIGURED');
    version = Number(configured.data.version);
    partner.script('testConnection', answer.success({ healthy: true }));
    const tested = ok(
      await act('test (partner answers)', staff(), 'testIntegration', 'POST', `${at}/test`, {
        expected_version: version,
      }),
    );
    expect(tested.data.outcome).toBe('PASSED');
    version = (tested.data.integration as { version: number }).version;
    // the health-event entitlement, so the activation itself is an event the partner may receive
    ok(
      await act(
        'grant the health-event entitlement',
        staff(),
        'grantPartnerEntitlementV2',
        'POST',
        `/manage/partners/${partnerId}/entitlements/v2`,
        { entitlement_key: 'INTEGRATION_ACTIVATED', reason_code: 'SCRIPTED_TEST' },
      ),
      201,
    );
    const activated = ok(
      await act('activate', staff(), 'activateIntegration', 'POST', `${at}/activate`, {
        expected_version: version,
      }),
    );
    expect(activated.data.state).toBe('ACTIVE');
    version = Number(activated.data.version);
    const status = ok(await act('read status', staff(), 'getIntegrationStatus', 'GET', at));
    expect(status.data.state).toBe('ACTIVE');
    expect(status.data.last_test).toMatchObject({ outcome: 'PASSED' });

    scenario = '2 endpoint and entitlement';
    const granted = ok(
      await act(
        'grant the test-event entitlement',
        staff(),
        'grantPartnerEntitlementV2',
        'POST',
        `/manage/partners/${partnerId}/entitlements/v2`,
        {
          entitlement_key: 'WEBHOOK_TEST',
          reason_code: 'SCRIPTED_TEST',
        },
      ),
      201,
    );
    expect(granted.data.entitlement_key).toBe('WEBHOOK_TEST');
  });

  // ---- 3 -----------------------------------------------------------------------------------------
  test('3. the entitled test event leaves once under the referenced signing credential; the receiver verifies it with its own copy of the value; ACKNOWLEDGED only from the confirmed answer; a replay leaves one delivery', async () => {
    scenario = '3 outbound';
    const key = randomUUID();
    const queued = ok(await sendTest('send the test event', key), 201);
    firstDeliveryId = String(queued.data.id);
    const replay = ok(await sendTest('replay the same request', key), 201);
    expect(replay.data.id).toBe(firstDeliveryId);
    expect(
      await sql(
        "SELECT 1 FROM ecosystem.webhook_deliveries WHERE integration_id = $1 AND event_type = 'WEBHOOK_TEST'",
        [integrationId],
      ),
    ).toHaveLength(1);
    // nothing has been confirmed yet, so nothing is acknowledged
    expect(await delivery(firstDeliveryId)).toMatchObject({ state: 'PENDING', attempts_made: 0 });
    partner.script('deliver', answer.success(200));
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name, { scanned: 1, acknowledged: 1 });
    const mine = received.filter((r) => r.deliveryId === firstDeliveryId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ signed: true, verifiesWithA: true, verifiesWithB: false });
    expect(JSON.parse(mine[0]?.body ?? '{}')).toMatchObject({
      contract: 'fixora.partner-webhook',
      contract_version: 1,
      delivery_id: firstDeliveryId,
      event_type: 'WEBHOOK_TEST',
      data: { partner_id: partnerId, integration_id: integrationId },
    });
    expect(await delivery(firstDeliveryId)).toMatchObject({
      state: 'ACKNOWLEDGED',
      attempts_made: 1,
    });
    // an acknowledged delivery is never sent again
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name, { scanned: 0 });
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name, { scanned: 0 });
    expect(received.filter((r) => r.deliveryId === firstDeliveryId)).toHaveLength(1);
    const read = ok(
      await act(
        'read the delivery',
        staff(),
        'getWebhookDeliveryV2',
        'GET',
        `/manage/integrations/${integrationId}/webhook-deliveries/${firstDeliveryId}/v2`,
      ),
    );
    expect(read.data.state).toBe('ACKNOWLEDGED');
  });

  test('3b. a health event through the FIX-ECO-004 consumer: the activation is delivered once and acknowledged; consuming it again leaves one delivery; a healthy probe raises nothing', async () => {
    scenario = '3 outbound';
    const [row] = await sql<Record<string, unknown>>(
      "SELECT * FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.ecosystem.integration_activated'",
      [integrationId],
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
    const consume = () =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().database.transaction((t) =>
          consumeOnce(t, { consumer: consumer.name, event }, (claim) =>
            consumer.handle(claim, event),
          ),
        ),
      );
    const health = () =>
      sql<{ id: string; state: string }>(
        "SELECT id, state FROM ecosystem.webhook_deliveries WHERE integration_id = $1 AND event_type <> 'WEBHOOK_TEST'",
        [integrationId],
      );
    await consume();
    await consume();
    const made = await health();
    expect(made).toHaveLength(1);
    expect(made[0]?.state).toBe('PENDING');
    partner.script('deliver', answer.success(200));
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name, { scanned: 1, acknowledged: 1 });
    expect((await health())[0]?.state).toBe('ACKNOWLEDGED');
    const got = received.filter((r) => r.deliveryId === made[0]?.id);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ signed: true, verifiesWithA: true });
    expect(JSON.parse(got[0]?.body ?? '{}')).toMatchObject({
      event_type: 'INTEGRATION_ACTIVATED',
      data: { integration_id: integrationId },
    });
    // PartnerHealthCheck with the partner answering: nothing is raised for a person
    const items = () =>
      sql<{ kind: string }>(
        'SELECT kind FROM ecosystem.attention_items WHERE integration_id = $1 ORDER BY raised_at',
        [integrationId],
      );
    const probesBefore = partner.calls.testConnection;
    partner.script('testConnection', answer.success({ healthy: true }));
    await runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name, { scanned: 1, passed: 1 });
    expect(partner.calls.testConnection).toBe(probesBefore + 1);
    expect(await items()).toEqual([]);
  });

  test('6a. the core journey with the partner healthy', async () => {
    healthyPrint = await coreJourney('partner healthy');
    // the fingerprint is not blind: it holds each record's state and version and every event left
    expect(JSON.parse(healthyPrint)).toEqual({
      property: { version: 1 },
      appointment: { state: 'EN_ROUTE', version: 2 },
      request: { state: 'ASSIGNED' },
      read: { state: 'EN_ROUTE', version: 2 },
      events: [
        'fixora.customer_identity.property_access_granted',
        'fixora.home_intelligence.property_created',
        'fixora.marketplace_fulfillment.technician_en_route',
      ],
    });
  });

  // ---- 4 -----------------------------------------------------------------------------------------
  test('4. a signed inbound webhook is applied once to ecosystem state; a replay changes nothing; a bad signature is refused and records nothing', async () => {
    scenario = '4 inbound';
    ok(
      await act(
        'map an external identifier',
        staff(),
        'mapExternalIdentifier',
        'POST',
        `/manage/partners/${partnerId}/external-identifiers`,
        {
          external_source: 'crm',
          external_id: 'ACC-1',
          source_version: 'v1',
          subject_type: 'PARTNER',
        },
      ),
      201,
    );
    const sourceVersion = async () =>
      (
        await sql<{ source_version: string }>(
          "SELECT source_version FROM ecosystem.external_identifiers WHERE partner_id = $1 AND external_source = 'crm'",
          [partnerId],
        )
      )[0]?.source_version;
    const outside = () =>
      sql(
        `SELECT (SELECT count(*) FROM platform.outbox_events WHERE event_type NOT LIKE 'fixora.ecosystem.%')::text AS events,
                (SELECT count(*) FROM home.properties)::text AS homes,
                (SELECT coalesce(sum(version), 0) FROM fulfillment.appointments)::text AS appointments`,
      );
    const outsideBefore = await outside();
    const event = {
      eventId: `evt_${randomUUID()}`,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v2' },
    };
    const first = await inbound(event);
    expect(first.status).toBe(202);
    expect(await sourceVersion()).toBe('v2');
    const after = await written();
    const again = await inbound(event);
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({ data: { duplicate: true } });
    expect(await written()).toBe(after);
    expect(
      await sql(
        'SELECT 1 FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
        [`webhook:integrations.${PARTNER}`, event.eventId],
      ),
    ).toHaveLength(1);
    // applied to ecosystem state only
    expect(await outside()).toEqual(outsideBefore);
    const forged = {
      eventId: `evt_${randomUUID()}`,
      type: 'external_identifier.synced',
      data: { external_source: 'crm', external_id: 'ACC-1', source_version: 'v3' },
    };
    const refused = await inbound(forged, true);
    expect(refused.status).toBe(401);
    expect(refused.body).toMatchObject({ error: { code: 'WEBHOOK_SIGNATURE_INVALID' } });
    expect(await sourceVersion()).toBe('v2');
    expect(await written()).toBe(after);
    expect(
      await sql('SELECT 1 FROM platform.idempotency_records WHERE idempotency_key = $1', [
        forged.eventId,
      ]),
    ).toEqual([]);
  });

  // ---- 5 and 6 -----------------------------------------------------------------------------------
  test('5 and 6b. the partner down: the core journey is unchanged while the partner calls hang and again after FAILED_FINAL; a lost answer is never success; a person resolves the item', async () => {
    scenario = '5 outage';
    const integrationBefore = await sql(
      'SELECT state, version FROM ecosystem.integrations WHERE id = $1',
      [integrationId],
    );
    const queued = ok(await sendTest('send the test event (partner down)'), 201);
    failedDeliveryId = String(queued.data.id);
    // The partner is down: the delivery and the health probe both hang until the gate opens, then
    // time out. The gate opens only after the core journey has finished, so no clock decides it.
    let open = (): void => undefined;
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    partner.script('deliver', answer.slow(HANG_MS, answer.timeout<number>()));
    partner.script('testConnection', answer.slow(HANG_MS, answer.timeout()));
    const probesBefore = partner.calls.testConnection;
    let lanesDone = 0;
    const done = <T>(value: T): T => {
      lanesDone += 1;
      return value;
    };
    const delivering = runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name, {
      scanned: 1,
      retrying: 1,
    }).then(done);
    const probing = runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name, {
      scanned: 1,
      raised: 1,
    }).then(done);
    // a failure of either job must not leave the other, or the gate, hanging
    const lanes = Promise.allSettled([delivering, probing]);
    try {
      const waitUntil = Date.now() + 10_000;
      while (
        (received.filter((r) => r.deliveryId === failedDeliveryId).length === 0 ||
          partner.calls.testConnection === probesBefore) &&
        Date.now() < waitUntil
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(received.filter((r) => r.deliveryId === failedDeliveryId)).toHaveLength(1);
      expect(partner.calls.testConnection).toBe(probesBefore + 1);
      // the core journey while both partner calls are held (D-7)
      downPrint = await coreJourney('partner calls hanging');
      // both lane jobs are still inside their partner call: the core journey never waited for them
      expect(lanesDone).toBe(0);
    } finally {
      gate = undefined;
      open();
    }
    expect(downPrint).toBe(healthyPrint);
    for (const settled of await lanes) {
      if (settled.status === 'rejected') throw settled.reason;
    }
    scenario = '5 outage';
    expect(await delivery(failedDeliveryId)).toMatchObject({ state: 'RETRYING', attempts_made: 1 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // the answer is lost: ambiguous, so it is a failed attempt, never an acknowledgement
    partner.script('deliver', answer.lostAnswer<number>());
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name, { scanned: 1, failed_final: 1 });
    expect(await delivery(failedDeliveryId)).toMatchObject({
      state: 'FAILED_FINAL',
      attempts_made: 2,
    });
    expect(received.filter((r) => r.deliveryId === failedDeliveryId)).toHaveLength(2);
    // the failure is announced once, by the lane's own registered actor
    const failed = await sql<{ actor_type: string }>(
      "SELECT actor_type FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.ecosystem.webhook_delivery_failed'",
      [failedDeliveryId],
    );
    expect(failed).toEqual([{ actor_type: 'system' }]);
    // PartnerHealthCheck again with the partner still down: the item is not raised a second time
    const probes = () =>
      sql<{ reason_code: string }>(
        "SELECT reason_code FROM ecosystem.attention_items WHERE integration_id = $1 AND kind = 'PARTNER_HEALTH_CHECK_FAILED'",
        [integrationId],
      );
    partner.script('testConnection', answer.timeout());
    await runJob(ECOSYSTEM_JOBS.PARTNER_HEALTH_CHECK.name, { scanned: 1, already_raised: 1 });
    expect(partner.calls.testConnection).toBe(probesBefore + 2);
    expect(await probes()).toEqual([{ reason_code: 'TEST_AMBIGUOUS' }]);
    // the core journey once more, with the delivery FAILED_FINAL and both items open
    expect(await coreJourney('delivery failed for good')).toBe(healthyPrint);
    scenario = '5 outage';
    // no automatic degrade (OD-W10-11 A): the integration did not move
    expect(
      await sql('SELECT state, version FROM ecosystem.integrations WHERE id = $1', [integrationId]),
    ).toEqual(integrationBefore);
    const listed = ok(
      await act(
        'list items needing a person',
        staff(),
        'listAttentionItems',
        'GET',
        '/manage/integrations/attention-items?limit=50',
      ),
    );
    const items = listed.data.items as {
      id: string;
      kind: string;
      subject_id: string;
      reason_code: string;
      state: string;
    }[];
    const item = items.find((i) => i.subject_id === failedDeliveryId);
    expect(item).toMatchObject({
      kind: 'DELIVERY_FAILED_FINAL',
      reason_code: 'RETRY_BUDGET_EXHAUSTED',
      state: 'OPEN',
    });
    const auditBefore = await sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'ecosystem.%' AND actor_id = $1",
      [world.reviewer.userId],
    );
    const resolved = ok(
      await act(
        'resolve the item with a code',
        staff(),
        'resolveAttentionItem',
        'POST',
        `/manage/integrations/attention-items/${item?.id ?? ''}/resolve`,
        {
          resolution_code: 'PARTNER_CONTACTED',
        },
      ),
    );
    expect(resolved.data.state).not.toBe('OPEN');
    const auditAfter = await sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'ecosystem.%' AND actor_id = $1",
      [world.reviewer.userId],
    );
    expect(Number(auditAfter[0]?.n)).toBe(Number(auditBefore[0]?.n) + 1);
    // the delivery stays failed: a resolution records what a person did, it does not rewrite history
    expect(await delivery(failedDeliveryId)).toMatchObject({ state: 'FAILED_FINAL' });
  }, 120_000);

  // ---- 7 -----------------------------------------------------------------------------------------
  test('7. degrade, recover, rotate the signing reference (both values verify during the overlap, only the new one once the old is retired), disable (nothing further is attempted)', async () => {
    scenario = '7 lifecycle';
    const at = `/manage/integrations/${integrationId}`;
    const degraded = ok(
      await act('degrade', staff(), 'degradeIntegration', 'POST', `${at}/degrade`, {
        expected_version: version,
        reason_code: 'PARTNER_SLOW',
      }),
    );
    expect(degraded.data.state).toBe('DEGRADED');
    version = Number(degraded.data.version);
    const recovered = ok(
      await act('recover', staff(), 'recoverIntegration', 'POST', `${at}/recover`, {
        expected_version: version,
        reason_code: 'PARTNER_RECOVERED',
      }),
    );
    expect(recovered.data.state).toBe('ACTIVE');
    version = Number(recovered.data.version);

    /** Sends one test event to the answering partner and answers which values verify it. */
    const verifiedBy = async (step: string) => {
      const sent = ok(await sendTest(step), 201);
      partner.script('deliver', answer.success(200));
      await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name, { scanned: 1, acknowledged: 1 });
      const seen = received.filter((r) => r.deliveryId === String(sent.data.id));
      expect(seen).toHaveLength(1);
      return { old: seen[0]?.verifiesWithA, new: seen[0]?.verifiesWithB };
    };
    const status = ok(await act('read the references', staff(), 'getIntegrationStatus', 'GET', at));
    const old = (
      status.data.references as { id: string; purpose: string; retired_at: string | null }[]
    ).find((r) => r.purpose === 'OUTBOUND_SIGNING' && r.retired_at === null);
    expect(old).toBeDefined();
    const added = ok(
      await act(
        'add the new signing reference',
        staff(),
        'rotateIntegrationCredential',
        'POST',
        `${at}/credential-rotations`,
        {
          expected_version: version,
          add: {
            purpose: 'OUTBOUND_SIGNING',
            webhook_endpoint_id: endpointId,
            variable_name: VAR_SIGNING_B,
          },
        },
      ),
    );
    version = Number(added.data.version);
    // the overlap: a receiver holding either value verifies the delivery
    expect(await verifiedBy('send the test event during the overlap')).toEqual({
      old: true,
      new: true,
    });
    const retired = ok(
      await act(
        'retire the old signing reference',
        staff(),
        'rotateIntegrationCredential',
        'POST',
        `${at}/credential-rotations`,
        { expected_version: version, retire_reference_id: old?.id },
      ),
    );
    version = Number(retired.data.version);
    // retired: a receiver still holding the old value refuses the signature; the new value verifies
    expect(await verifiedBy('send the test event after the old reference is retired')).toEqual({
      old: false,
      new: true,
    });

    // disable with one delivery still queued: it is never attempted, and no new one is accepted
    const queued = ok(await sendTest('queue a test event before disabling'), 201);
    const disabled = ok(
      await act('disable', staff(), 'disableIntegration', 'POST', `${at}/disable`, {
        expected_version: version,
        reason_code: 'TEST_FINISHED',
      }),
    );
    expect(disabled.data.state).toBe('DISABLED');
    version = Number(disabled.data.version);
    const attempts = received.length;
    // the lane refuses it before any send and says so in its summary: it did not crash on it
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name, { scanned: 1, refused_before_send: 1 });
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name, { scanned: 0 });
    expect(received).toHaveLength(attempts);
    expect(await delivery(String(queued.data.id))).toMatchObject({
      state: 'FAILED_FINAL',
      attempts_made: 0,
    });
    const refused = await sendTest('send the test event while disabled');
    expect([refused.status, refused.code]).toEqual([422, 'ECOSYSTEM_DELIVERY_NOT_PERMITTED']);
  });

  // ---- 8 -----------------------------------------------------------------------------------------
  test('8a. anonymous, a homeowner, a technician, an ops_agent and a stale staff session are refused on every one of the 30 Ecosystem routes and leave nothing', async () => {
    scenario = '8 negative authorization';
    const owner = await homeowner(a());
    const company = await world.company();
    const ops = await activeUser(a());
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent'",
      [ops.userId],
    );
    // every route the Ecosystem module registers, with this journey's own ids in its path
    const ids: Record<string, string> = {
      partnerId,
      integrationId,
      endpointId,
      deliveryId: firstDeliveryId,
      entitlementId: randomUUID(),
      attentionItemId: randomUUID(),
      referenceId: randomUUID(),
    };
    const v = { expected_version: version };
    const bodies: Record<string, unknown> = {
      createPartner: { partner_key: 'p-refused', display_name: 'X' },
      grantPartnerEntitlementV2: { entitlement_key: 'WEBHOOK_TEST', reason_code: 'SCRIPTED_TEST' },
      mapExternalIdentifier: {
        external_source: 'crm',
        external_id: 'ACC-9',
        source_version: 'v1',
        subject_type: 'PARTNER',
      },
      createIntegration: { partner_id: partnerId, adapter_key: 'scripted-partner' },
      configureIntegration: v,
      testIntegration: v,
      activateIntegration: v,
      degradeIntegration: { ...v, reason_code: 'PARTNER_SLOW' },
      recoverIntegration: { ...v, reason_code: 'PARTNER_RECOVERED' },
      disableIntegration: { ...v, reason_code: 'TEST_FINISHED' },
      registerWebhookEndpoint: { ...v, url: 'https://hooks.acme-partner.com/two' },
      retireWebhookEndpoint: v,
      rotateIntegrationCredential: {
        ...v,
        add: { purpose: 'INBOUND_VERIFICATION', variable_name: VAR_INBOUND },
      },
      sendTestDelivery: { webhook_endpoint_id: endpointId },
      resolveAttentionItem: { resolution_code: 'PARTNER_CONTACTED' },
    };
    const routes = ecosystemRoutes(stubEcosystemRoutes()).map((route) => {
      const path = route.path
        .replace(/^\/api\/v1/, '')
        .replace(/:([A-Za-z]+)/g, (_all, name: string) => {
          const id = ids[name];
          if (id === undefined) throw new Error(`no id for :${name}`);
          return id;
        });
      return [
        route.operationId,
        route.method as 'GET' | 'POST',
        path,
        // the pipeline asks a versioned mutation for its version before it authorises, so each has one
        bodies[route.operationId] ?? v,
      ] as const;
    });
    expect(routes).toHaveLength(30);
    expect(routes.filter(([, method]) => method === 'POST')).toHaveLength(19);
    const before = await written();
    const calls = partner.calls.testConnection;
    const refusedActors: readonly Actor[] = [
      { principal: undefined, name: 'anonymous' },
      { principal: owner.principal, name: 'homeowner', userId: owner.userId },
      { principal: company.tech.principal, name: 'technician', userId: company.tech.userId },
      { principal: ops.principal, name: 'ops-agent', userId: ops.userId },
    ];
    for (const who of refusedActors) {
      for (const [operationId, method, path, body] of routes) {
        const got = await act('refused', who, operationId, method, path, body);
        expect([who.name, operationId, got.status, got.code]).toEqual(
          who.principal === undefined
            ? [who.name, operationId, 401, 'AUTH_REQUIRED']
            : [who.name, operationId, 403, 'AUTH_FORBIDDEN'],
        );
      }
    }
    // the staff member's own session, signed in an hour ago: every mutation is refused
    const stale: Actor = {
      principal: sessionAs(world.reviewer.principal, 'stale'),
      name: 'platform-admin (stale sign-in)',
      userId: world.reviewer.userId,
    };
    for (const [operationId, method, path, body] of routes.filter(([, m]) => m === 'POST')) {
      const got = await act('refused', stale, operationId, method, path, body);
      expect([operationId, got.status, got.code]).toEqual([
        operationId,
        401,
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      ]);
    }
    expect(await written()).toBe(before);
    expect(partner.calls.testConnection).toBe(calls);
  }, 120_000);

  test('8b. every successful staff hop traces to exactly its own events and audit rows, by that actor; every refusal leaves neither', async () => {
    const hops = evidence.filter(
      (e) => e.status < 300 && e.operation !== 'getAppointment' && e.actor === 'platform-admin',
    );
    /** What each staff step left under its own correlation id; a step absent here left none. */
    const events: Record<string, string[]> = {};
    const audits: Record<string, number> = {};
    for (const hop of hops) {
      expect(hop.correlation_id, hop.step).not.toBeNull();
      for (const e of await sql<{
        event_type: string;
        actor_type: string;
        actor_id: string | null;
      }>(
        'SELECT event_type, actor_type, actor_id FROM platform.outbox_events WHERE correlation_id = $1',
        [hop.correlation_id],
      )) {
        expect([hop.step, e.actor_type, e.actor_id]).toEqual([hop.step, 'user', hop.actor_user_id]);
        (events[hop.step] ??= []).push(e.event_type);
      }
      for (const row of await sql<{ actor_id: string | null; action: string }>(
        'SELECT actor_id, action FROM platform.audit_events WHERE correlation_id = $1',
        [hop.correlation_id],
      )) {
        expect([hop.step, row.actor_id, row.action.startsWith('ecosystem.')]).toEqual([
          hop.step,
          hop.actor_user_id,
          true,
        ]);
        audits[hop.step] = (audits[hop.step] ?? 0) + 1;
      }
    }
    for (const types of Object.values(events)) types.sort();
    expect(events).toEqual(EVENTS_OF_STEP);
    expect(audits).toEqual(AUDITS_OF_STEP);
    expect(hops).toHaveLength(STAFF_HOPS);
    // every refusal carries a correlation id, and none of them left an event or an audit row
    const refusals = evidence.filter((e) => e.status >= 400);
    expect(refusals).toHaveLength(REFUSALS);
    const ids = refusals.map((e) => e.correlation_id);
    expect(ids.every((id) => id !== null)).toBe(true);
    for (const table of ['platform.outbox_events', 'platform.audit_events']) {
      expect(
        await sql(`SELECT 1 FROM ${table} WHERE correlation_id::text = ANY($1::text[])`, [
          `{${ids.join(',')}}`,
        ]),
        table,
      ).toEqual([]);
    }
    // OD-W10-04 A: every consumer that makes a delivery takes an Ecosystem event, so no core event
    // can ever become one
    const makers = lane.consumers.filter((c) =>
      (Object.values(DELIVERY_CONSUMERS) as string[]).includes(c.name),
    );
    expect(makers).toHaveLength(Object.values(DELIVERY_CONSUMERS).length);
    for (const consumer of makers) {
      expect(consumer.eventType.startsWith('fixora.ecosystem.'), consumer.name).toBe(true);
    }
    // OD-W10-04 A: only Ecosystem's own health event and the test event ever left for the partner
    const types = new Set(
      received.map((r) => (JSON.parse(r.body) as { event_type: string }).event_type),
    );
    expect([...types].sort()).toEqual(['INTEGRATION_ACTIVATED', 'WEBHOOK_TEST']);
  });

  test('8c. no credential value or variable name, and no homeowner, home or job identifier, is in a response, a delivery, an event, an audit row or a log line', async () => {
    const rows = async (text: string) =>
      JSON.stringify(await sql(`SELECT row_to_json(r)::text AS t FROM ${text}`));
    const everywhere: Record<string, string> = {
      responses: responses.join('\n'),
      deliveries: received.map((r) => r.body).join('\n'),
      logs: [...laneSink.records, ...a().sink.records].map((r) => JSON.stringify(r)).join('\n'),
      audit: await rows('platform.audit_events r'),
      outbox: await rows('platform.outbox_events r'),
      idempotency: await rows('platform.idempotency_records r'),
      metrics: JSON.stringify([...a().metrics, ...a().identityMetrics]),
    };
    for (const [where, text] of Object.entries(everywhere)) {
      expect(text.length, where).toBeGreaterThan(0);
      for (const needle of [...CANARIES, 'INTEGRATION_SECRET_']) {
        expect(text.includes(needle), `${needle.slice(0, 24)} in ${where}`).toBe(false);
      }
    }
    // what Ecosystem said, sent, emitted, audited and logged holds nothing of a homeowner's journey
    expect(personal.length).toBeGreaterThanOrEqual(12);
    const ecosystemOnly: Record<string, string> = {
      responses: everywhere.responses ?? '',
      deliveries: everywhere.deliveries ?? '',
      'lane logs': laneSink.records.map((r) => JSON.stringify(r)).join('\n'),
      // the API's own lines for the Ecosystem routes (the core journey's lines legitimately name its ids)
      'api logs': a()
        .sink.records.map((r) => JSON.stringify(r))
        .filter((line) => /\/manage\/(partners|integrations)/.test(line))
        .join('\n'),
      audit: await rows("platform.audit_events r WHERE action LIKE 'ecosystem.%'"),
      outbox: await rows("platform.outbox_events r WHERE event_type LIKE 'fixora.ecosystem.%'"),
    };
    // neither log haystack is empty by accident: each holds a line it must hold
    expect(ecosystemOnly['lane logs']).toContain('receiveIntegrationWebhook');
    expect(ecosystemOnly['lane logs']).toContain('ecosystem deliveries created');
    expect(ecosystemOnly['api logs']).toContain('sendTestDelivery');
    for (const [where, text] of Object.entries(ecosystemOnly)) {
      expect(text.length, where).toBeGreaterThan(0);
      for (const id of personal) {
        expect(text.includes(id), `a core identifier in ${where}`).toBe(false);
      }
    }
    // the scan is not blind: the receiver's deliveries do hold the ids they are allowed to
    expect(everywhere.deliveries).toContain(integrationId);
  });

  test('9. the evidence table: actor, step and outcome for every hop (printed for the completion record)', () => {
    const lines = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status)}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at}`,
    );
    process.stdout.write(
      `FIX-VS-012 part 1 evidence (${String(evidence.length)} hops)\n${lines.join('\n')}\n`,
    );
    expect(evidence).toHaveLength(174);
    expect(new Set(evidence.map((e) => e.n)).size).toBe(evidence.length);
    // every partner call of the run was one a scenario scripted
    expect(unscripted).toEqual([]);
  });
});
