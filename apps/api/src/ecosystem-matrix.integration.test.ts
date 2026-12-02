import { randomUUID } from 'node:crypto';

import {
  type EcosystemApplication,
  type EcosystemWorker,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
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

import { ecosystemRoutes } from './routes/ecosystem.js';
import { stubEcosystemRoutes } from './test-support/domains.js';
import { homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import {
  type EcosystemFixtures,
  type Stage,
  ecosystemFixtures,
} from './test-support/ecosystem-fixtures.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-ECO-005 plan section 2: the authorization matrix over every Ecosystem staff route (30 since FIX-MGMT-009 Part 2), on
 * the real HTTP pipeline, PostgreSQL, the migrated seeds and the real Customer & Identity
 * `Authorizer`. Each refusal is its own named case: anonymous, a homeowner, a technician and a
 * contractor administrator; staff without the route's own key (a role holding every other
 * Ecosystem key) and staff holding only another key (each of the other eight); staff without the
 * second factor, with a session too old, and (on every POST, a power action) without a recent
 * sign-in; a malformed and a missing resource. Staff holding only the route's key are allowed, so
 * each route needs exactly its own key. No refusal writes anything (every `ecosystem` table, the
 * Ecosystem audit and outbox rows). Then the secret battery (plan section 3): a planted secret value
 * and planted `INTEGRATION_SECRET_*` names never appear in a response, a log record, an audit row,
 * an outbox row, a stored idempotency answer or a metric.
 */
const SECRET_VALUE = 'eco005-planted-secret-6f1e0c-0123456789abcdef-0123456789';
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
  },
} as const;

const KEYS = [
  'ecosystem.partner.create',
  'ecosystem.partner.read',
  'ecosystem.integration.read',
  'ecosystem.integration.configure',
  'ecosystem.integration.state.change',
  'ecosystem.entitlement.change',
  'ecosystem.external-identifier.map',
  'ecosystem.attention-item.read',
  'ecosystem.attention-item.resolve',
] as const;
type Key = (typeof KEYS)[number];

const hex = (): string => randomUUID().replaceAll('-', '').toUpperCase();

/** What a row's setup made; each row reads only the ids it needs. */
interface Fixture {
  readonly partnerId: string;
  readonly integrationId: string;
  readonly version: number;
  readonly entitlementId: string;
  readonly endpointId: string;
  readonly referenceId: string;
  readonly deliveryId: string;
  readonly itemId: string;
}

interface Row {
  readonly operationId: string;
  readonly method: 'GET' | 'POST';
  readonly key: Key;
  readonly setup: () => Promise<Partial<Fixture>>;
  readonly path: (f: Partial<Fixture>) => string;
  readonly body?: (f: Partial<Fixture>) => unknown;
  /** The status an allowed call answers. */
  readonly allowed: 200 | 201;
  /** The same call naming an id in the wrong shape: 400 `INTEGRATION_REQUEST_INVALID`. */
  readonly malformed: (f: Partial<Fixture>) => { path: string; body?: unknown };
  /** The same call naming a resource that does not exist, and the answer's status and code. */
  readonly missing:
    | ((f: Partial<Fixture>) => { path: string; body?: unknown; status: number; code: string })
    | null;
}

describe('FIX-ECO-005: the Ecosystem authorization matrix (30 routes) and the secret battery', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let partner: ScriptedPartner;
  let lane: EcosystemWorker;
  const variables = Array.from({ length: 400 }, () => `INTEGRATION_SECRET_ECO005_${hex()}`);
  const planted = [...variables];
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('no variable left');
    return name;
  };
  const bodies: string[] = [];
  /** The lane's own log records (it runs in `fixora-worker`; here beside the API for the scan). */
  const laneSink = createMemorySink();
  const principals = new Map<string, Principal | undefined>();
  let staffUserId = '';
  const executed = { allowed: 0, refused: 0 };

  const app = (): EcosystemApplication => a().ecosystem.application;
  const staffActor = () => ({ type: 'user' as const, userId: staffUserId });
  const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `fixture-${randomUUID()}` }, () =>
      a().faults.transaction(work),
    );
  const op = () => randomUUID();
  const sql = <R extends Record<string, unknown>>(text: string, params: (string | null)[] = []) =>
    world.sql<R>(text, params);

  const call = async (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
  ): Promise<CallResult> => {
    const got = await a().call({
      operationId,
      method,
      path: `/api/v1/manage${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });
    bodies.push(JSON.stringify(got.body));
    return got;
  };

  /** Everything an Ecosystem call could write: equal before and after = nothing written. */
  async function fingerprint(): Promise<string> {
    const tables = await sql<{ name: string }>(
      "SELECT format('%I.%I', schemaname, relname) AS name FROM pg_stat_user_tables WHERE schemaname = 'ecosystem' ORDER BY relname COLLATE \"C\"",
    );
    const hashes: string[] = [];
    for (const table of tables) {
      // the names come from the catalog, never from input
      const [row] = await sql<{ h: string }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM ${table.name} t`,
      );
      hashes.push(`${table.name}:${row?.h ?? ''}`);
    }
    const [audit] = await sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE action LIKE 'ecosystem.%'",
    );
    const [outbox] = await sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type LIKE 'fixora.ecosystem.%'",
    );
    return JSON.stringify({ hashes, audit: audit?.n, outbox: outbox?.n });
  }

  beforeAll(async () => {
    partner = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        { secret: new SecretValue(SECRET_VALUE), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => new Date(),
    });
    const secrets = Object.fromEntries(planted.map((name) => [name, SECRET_VALUE]));
    api = await startIdentityApi({
      sessions: SESSIONS,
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
        sink: laneSink,
        level: 'debug',
      }),
      adapters: [partner],
      secrets,
      partnerCallTimeoutMs: 200,
    });
    staffUserId = world.reviewer.userId;
    const company = await world.company();
    const owner = await homeowner(a());
    principals.set('anonymous', undefined);
    principals.set('homeowner', owner.principal);
    principals.set('technician', company.tech.principal);
    principals.set('contractor administrator', company.admin.principal);
    principals.set('staff', world.reviewer.principal);
    principals.set(
      'staff without the second factor',
      sessionAs(world.reviewer.principal, 'one-factor'),
    );
    principals.set('staff with a session too old', sessionAs(world.reviewer.principal, 'too-old'));
    principals.set(
      'staff without a recent sign-in',
      sessionAs(world.reviewer.principal, 'not-recent'),
    );
    // per key, a staff role with every other Ecosystem key, and one with only that key (plan D-10)
    for (const [index, key] of KEYS.entries()) {
      for (const [prefix, clause] of [
        ['all_but', "p.key LIKE 'ecosystem.%' AND p.key <> $1"],
        ['only', 'p.key = $1'],
      ] as const) {
        const role = `test_eco005_${prefix}_${String(index)}`;
        await sql(
          "INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, 'staff', 'platform') ON CONFLICT (key) DO NOTHING",
          [role],
        );
        await sql(
          `INSERT INTO identity.role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p
           WHERE r.key = $2 AND ${clause} ON CONFLICT DO NOTHING`,
          [key, role],
        );
        const person = await activeUser(a());
        await sql(
          "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2",
          [person.userId, role],
        );
        principals.set(`${prefix}:${key}`, person.principal);
      }
    }
  }, 300_000);
  afterAll(async () => {
    await api?.close();
  });

  // ---- fixtures, through the application as the staff member -----------------------------------

  const fixtures = () =>
    ecosystemFixtures({
      api: a(),
      staffUserId,
      partner,
      lane,
      take,
    });
  const newPartner = () => fixtures().newPartner();
  const newIntegration: EcosystemFixtures['newIntegration'] = (...args) =>
    fixtures().newIntegration(...args);
  const grant: EcosystemFixtures['grant'] = (...args) => fixtures().grant(...args);
  const delivery = async (): Promise<Partial<Fixture>> => fixtures().pendingDelivery();

  /** An open attention item, as a job raises it (a fixture row: the jobs are the lane's). */
  async function item(): Promise<Partial<Fixture>> {
    const partnerId = await newPartner();
    const i = await newIntegration(partnerId, 'DRAFT');
    const [raised] = await sql<{ id: string }>(
      `INSERT INTO ecosystem.attention_items (kind, partner_id, integration_id, subject_id, reason_code, raised_at)
       VALUES ('INTEGRATION_SYNC_FAILED', $1, $2, $2, 'CREDENTIAL_UNRESOLVED', now()) RETURNING id`,
      [partnerId, i.integrationId],
    );
    return { partnerId, ...i, itemId: raised?.id ?? '' };
  }

  const integrationAt =
    (stage: Stage, options: { signed?: boolean } = {}) =>
    async () => {
      const partnerId = await newPartner();
      return { partnerId, ...(await newIntegration(partnerId, stage, options)) };
    };
  const partnerOnly = async () => ({ partnerId: await newPartner() });
  /** FIX-MGMT-009 Part 2: an active, signed integration whose partner holds WEBHOOK_TEST. */
  const testable = async (): Promise<Partial<Fixture>> => {
    const partnerId = await newPartner();
    const i = await newIntegration(partnerId, 'ACTIVE', { signed: true });
    await grant(partnerId, 'WEBHOOK_TEST');
    return { partnerId, ...i };
  };

  // ---- the rows ---------------------------------------------------------------------------------

  const BAD = 'not-a-uuid';
  const NOPE = () => randomUUID();
  const versioned = (f: Partial<Fixture>, extra: Record<string, unknown> = {}) => ({
    expected_version: f.version,
    ...extra,
  });
  const integrationMissing =
    (suffix: string, body?: (f: Partial<Fixture>) => unknown) => (f: Partial<Fixture>) => ({
      path: `/integrations/${NOPE()}${suffix}`,
      ...(body === undefined ? {} : { body: body(f) }),
      status: 404,
      code: 'ECOSYSTEM_INTEGRATION_NOT_FOUND',
    });
  const integrationMalformed =
    (suffix: string, body?: (f: Partial<Fixture>) => unknown) => (f: Partial<Fixture>) => ({
      path: `/integrations/${BAD}${suffix}`,
      ...(body === undefined ? {} : { body: body(f) }),
    });
  const reasoned = (operationId: string, verb: string, stage: Stage): Row => ({
    operationId,
    method: 'POST',
    key: 'ecosystem.integration.state.change',
    setup: integrationAt(stage),
    path: (f) => `/integrations/${f.integrationId ?? ''}/${verb}`,
    body: (f) => versioned(f, { reason_code: 'STAFF_REVIEW' }),
    allowed: 200,
    malformed: integrationMalformed(`/${verb}`, (f) =>
      versioned(f, { reason_code: 'STAFF_REVIEW' }),
    ),
    missing: integrationMissing(`/${verb}`, (f) => versioned(f, { reason_code: 'STAFF_REVIEW' })),
  });

  const ROWS: readonly Row[] = [
    {
      operationId: 'createPartner',
      method: 'POST',
      key: 'ecosystem.partner.create',
      setup: () => Promise.resolve({}),
      path: () => '/partners',
      body: () => ({ partner_key: `p-${hex().toLowerCase().slice(0, 16)}`, display_name: 'P' }),
      allowed: 201,
      malformed: () => ({
        path: '/partners',
        body: { partner_key: 'p-x', display_name: 'P', id: BAD },
      }),
      missing: null,
    },
    {
      operationId: 'listPartners',
      method: 'GET',
      key: 'ecosystem.partner.read',
      setup: partnerOnly,
      path: () => '/partners?limit=5',
      allowed: 200,
      malformed: () => ({ path: `/partners?after=${BAD}` }),
      missing: () => ({
        path: `/partners?after=${NOPE()}`,
        status: 400,
        code: 'INTEGRATION_REQUEST_INVALID',
      }),
    },
    {
      operationId: 'getPartner',
      method: 'GET',
      key: 'ecosystem.partner.read',
      setup: partnerOnly,
      path: (f) => `/partners/${f.partnerId ?? ''}`,
      allowed: 200,
      malformed: () => ({ path: `/partners/${BAD}` }),
      missing: () => ({
        path: `/partners/${NOPE()}`,
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'getPartnerEntitlements',
      method: 'GET',
      key: 'ecosystem.partner.read',
      setup: partnerOnly,
      path: (f) => `/partners/${f.partnerId ?? ''}/entitlements`,
      allowed: 200,
      malformed: () => ({ path: `/partners/${BAD}/entitlements` }),
      missing: () => ({
        path: `/partners/${NOPE()}/entitlements`,
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'grantPartnerEntitlement',
      method: 'POST',
      key: 'ecosystem.entitlement.change',
      setup: partnerOnly,
      path: (f) => `/partners/${f.partnerId ?? ''}/entitlements`,
      body: () => ({ entitlement_key: 'INTEGRATION_DEGRADED', reason_code: 'SCRIPTED_TEST' }),
      allowed: 201,
      malformed: () => ({
        path: `/partners/${BAD}/entitlements`,
        body: { entitlement_key: 'INTEGRATION_DEGRADED', reason_code: 'SCRIPTED_TEST' },
      }),
      missing: () => ({
        path: `/partners/${NOPE()}/entitlements`,
        body: { entitlement_key: 'INTEGRATION_DEGRADED', reason_code: 'SCRIPTED_TEST' },
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'revokePartnerEntitlement',
      method: 'POST',
      key: 'ecosystem.entitlement.change',
      setup: async () => {
        const partnerId = await newPartner();
        return { partnerId, entitlementId: await grant(partnerId, 'INTEGRATION_ACTIVATED') };
      },
      path: (f) => `/partners/${f.partnerId ?? ''}/entitlements/${f.entitlementId ?? ''}/revoke`,
      body: () => ({ expected_version: 1, reason_code: 'PARTNER_OFFBOARDED' }),
      allowed: 200,
      malformed: (f) => ({
        path: `/partners/${f.partnerId ?? ''}/entitlements/${BAD}/revoke`,
        body: { expected_version: 1, reason_code: 'PARTNER_OFFBOARDED' },
      }),
      missing: (f) => ({
        path: `/partners/${f.partnerId ?? ''}/entitlements/${NOPE()}/revoke`,
        body: { expected_version: 1, reason_code: 'PARTNER_OFFBOARDED' },
        status: 404,
        code: 'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND',
      }),
    },
    {
      operationId: 'mapExternalIdentifier',
      method: 'POST',
      key: 'ecosystem.external-identifier.map',
      setup: partnerOnly,
      path: (f) => `/partners/${f.partnerId ?? ''}/external-identifiers`,
      body: () => ({
        external_source: 'crm',
        external_id: `ACC-${hex().slice(0, 8)}`,
        source_version: 'v1',
        subject_type: 'PARTNER',
      }),
      allowed: 201,
      malformed: () => ({
        path: `/partners/${BAD}/external-identifiers`,
        body: {
          external_source: 'crm',
          external_id: 'A',
          source_version: 'v1',
          subject_type: 'PARTNER',
        },
      }),
      missing: () => ({
        path: `/partners/${NOPE()}/external-identifiers`,
        body: {
          external_source: 'crm',
          external_id: 'A',
          source_version: 'v1',
          subject_type: 'PARTNER',
        },
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'resolveExternalIdentifier',
      method: 'GET',
      key: 'ecosystem.partner.read',
      setup: async () => {
        const partnerId = await newPartner();
        await tx((t) =>
          app().commands.mapExternalIdentifier(t, {
            actor: staffActor(),
            operationId: op(),
            partnerId,
            externalSource: 'crm',
            externalId: 'ACC-1',
            sourceVersion: 'v1',
            subjectType: 'PARTNER',
          }),
        );
        return { partnerId };
      },
      path: (f) =>
        `/partners/${f.partnerId ?? ''}/external-identifiers?external_source=crm&external_id=ACC-1`,
      allowed: 200,
      malformed: () => ({
        path: `/partners/${BAD}/external-identifiers?external_source=crm&external_id=ACC-1`,
      }),
      missing: () => ({
        path: `/partners/${NOPE()}/external-identifiers?external_source=crm&external_id=ACC-1`,
        status: 404,
        code: 'INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND',
      }),
    },
    {
      operationId: 'getCatalogReference',
      method: 'GET',
      key: 'ecosystem.partner.read',
      setup: async () => {
        const partnerId = await newPartner();
        const i = await newIntegration(partnerId, 'ACTIVE');
        partner.script(
          'fetchCatalogPage',
          answer.success({
            entries: [{ externalId: 'M-1', sourceVersion: 'r1' }],
            nextCursor: null,
          }),
        );
        await tx((t) =>
          app().commands.syncExternalCatalog(t, {
            actor: staffActor(),
            operationId: op(),
            integrationId: i.integrationId,
            externalSource: 'catalog',
          }),
        );
        const [ref] = await sql<{ id: string }>(
          'SELECT id FROM ecosystem.external_catalog_refs WHERE partner_id = $1',
          [partnerId],
        );
        return { partnerId, referenceId: ref?.id ?? '' };
      },
      path: (f) => `/partners/${f.partnerId ?? ''}/catalog-references/${f.referenceId ?? ''}`,
      allowed: 200,
      malformed: (f) => ({ path: `/partners/${f.partnerId ?? ''}/catalog-references/${BAD}` }),
      missing: (f) => ({
        path: `/partners/${f.partnerId ?? ''}/catalog-references/${NOPE()}`,
        status: 404,
        code: 'INTEGRATION_CATALOG_REFERENCE_NOT_FOUND',
      }),
    },
    {
      operationId: 'listIntegrations',
      method: 'GET',
      key: 'ecosystem.integration.read',
      setup: partnerOnly,
      path: (f) => `/integrations?limit=5&partner_id=${f.partnerId ?? ''}`,
      allowed: 200,
      malformed: () => ({ path: `/integrations?partner_id=${BAD}` }),
      missing: () => ({
        path: `/integrations?after=${NOPE()}`,
        status: 400,
        code: 'INTEGRATION_REQUEST_INVALID',
      }),
    },
    {
      operationId: 'createIntegration',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: partnerOnly,
      path: () => '/integrations',
      body: (f) => ({ partner_id: f.partnerId, adapter_key: 'scripted-partner' }),
      allowed: 201,
      malformed: () => ({
        path: '/integrations',
        body: { partner_id: BAD, adapter_key: 'scripted-partner' },
      }),
      missing: () => ({
        path: '/integrations',
        body: { partner_id: NOPE(), adapter_key: 'scripted-partner' },
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'getIntegrationStatus',
      method: 'GET',
      key: 'ecosystem.integration.read',
      setup: integrationAt('DRAFT'),
      path: (f) => `/integrations/${f.integrationId ?? ''}`,
      allowed: 200,
      malformed: integrationMalformed(''),
      missing: integrationMissing(''),
    },
    {
      operationId: 'configureIntegration',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: integrationAt('REFERENCED'),
      path: (f) => `/integrations/${f.integrationId ?? ''}/configure`,
      body: (f) => versioned(f),
      allowed: 200,
      malformed: integrationMalformed('/configure', (f) => versioned(f)),
      missing: integrationMissing('/configure', (f) => versioned(f)),
    },
    {
      operationId: 'testIntegration',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: integrationAt('CONFIGURED'),
      path: (f) => `/integrations/${f.integrationId ?? ''}/test`,
      body: (f) => {
        partner.script('testConnection', answer.success({ healthy: true }));
        return versioned(f);
      },
      allowed: 200,
      malformed: integrationMalformed('/test', (f) => versioned(f)),
      missing: integrationMissing('/test', (f) => versioned(f)),
    },
    {
      operationId: 'activateIntegration',
      method: 'POST',
      key: 'ecosystem.integration.state.change',
      setup: integrationAt('TESTED'),
      path: (f) => `/integrations/${f.integrationId ?? ''}/activate`,
      body: (f) => versioned(f),
      allowed: 200,
      malformed: integrationMalformed('/activate', (f) => versioned(f)),
      missing: integrationMissing('/activate', (f) => versioned(f)),
    },
    reasoned('degradeIntegration', 'degrade', 'ACTIVE'),
    reasoned('recoverIntegration', 'recover', 'DEGRADED'),
    reasoned('disableIntegration', 'disable', 'ACTIVE'),
    {
      operationId: 'registerWebhookEndpoint',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: integrationAt('DRAFT'),
      path: (f) => `/integrations/${f.integrationId ?? ''}/webhook-endpoints`,
      body: (f) => versioned(f, { url: 'https://hooks.acme-partner.com/in' }),
      allowed: 200,
      malformed: integrationMalformed('/webhook-endpoints', (f) =>
        versioned(f, { url: 'https://hooks.acme-partner.com/in' }),
      ),
      missing: integrationMissing('/webhook-endpoints', (f) =>
        versioned(f, { url: 'https://hooks.acme-partner.com/in' }),
      ),
    },
    {
      operationId: 'retireWebhookEndpoint',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: async () => {
        const partnerId = await newPartner();
        const i = await newIntegration(partnerId, 'DRAFT');
        const registered = await tx((t) =>
          app().commands.registerWebhookEndpoint(t, {
            actor: staffActor(),
            operationId: op(),
            integrationId: i.integrationId,
            expectedVersion: i.version,
            url: 'https://hooks.acme-partner.com/in',
          }),
        );
        return {
          partnerId,
          integrationId: i.integrationId,
          version: registered.data.version,
          endpointId: registered.data.endpoints[0]?.id ?? '',
        };
      },
      path: (f) =>
        `/integrations/${f.integrationId ?? ''}/webhook-endpoints/${f.endpointId ?? ''}/retire`,
      body: (f) => versioned(f),
      allowed: 200,
      malformed: (f) => ({
        path: `/integrations/${f.integrationId ?? ''}/webhook-endpoints/${BAD}/retire`,
        body: versioned(f),
      }),
      missing: (f) => ({
        path: `/integrations/${f.integrationId ?? ''}/webhook-endpoints/${NOPE()}/retire`,
        body: versioned(f),
        status: 404,
        code: 'INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND',
      }),
    },
    {
      operationId: 'rotateIntegrationCredential',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: integrationAt('DRAFT'),
      path: (f) => `/integrations/${f.integrationId ?? ''}/credential-rotations`,
      body: (f) =>
        versioned(f, { add: { purpose: 'INBOUND_VERIFICATION', variable_name: take() } }),
      allowed: 200,
      malformed: integrationMalformed('/credential-rotations', (f) =>
        versioned(f, { add: { purpose: 'INBOUND_VERIFICATION', variable_name: take() } }),
      ),
      missing: integrationMissing('/credential-rotations', (f) =>
        versioned(f, { add: { purpose: 'INBOUND_VERIFICATION', variable_name: take() } }),
      ),
    },
    {
      operationId: 'syncExternalCatalog',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: integrationAt('ACTIVE'),
      path: (f) => `/integrations/${f.integrationId ?? ''}/catalog-syncs`,
      body: () => {
        partner.script('fetchCatalogPage', answer.success({ entries: [], nextCursor: null }));
        return { external_source: 'catalog' };
      },
      allowed: 200,
      malformed: integrationMalformed('/catalog-syncs', () => ({ external_source: 'catalog' })),
      missing: integrationMissing('/catalog-syncs', () => ({ external_source: 'catalog' })),
    },
    {
      operationId: 'getWebhookDelivery',
      method: 'GET',
      key: 'ecosystem.integration.read',
      setup: delivery,
      path: (f) =>
        `/integrations/${f.integrationId ?? ''}/webhook-deliveries/${f.deliveryId ?? ''}`,
      allowed: 200,
      malformed: (f) => ({
        path: `/integrations/${f.integrationId ?? ''}/webhook-deliveries/${BAD}`,
      }),
      missing: (f) => ({
        path: `/integrations/${f.integrationId ?? ''}/webhook-deliveries/${NOPE()}`,
        status: 404,
        code: 'ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND',
      }),
    },
    // ---- FIX-MGMT-009 Part 2: the test delivery and the version 2 successors (P2-D2) ---------
    {
      operationId: 'getPartnerEntitlementsV2',
      method: 'GET',
      key: 'ecosystem.partner.read',
      setup: partnerOnly,
      path: (f) => `/partners/${f.partnerId ?? ''}/entitlements/v2`,
      allowed: 200,
      malformed: () => ({ path: `/partners/${BAD}/entitlements/v2` }),
      missing: () => ({
        path: `/partners/${NOPE()}/entitlements/v2`,
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'grantPartnerEntitlementV2',
      method: 'POST',
      key: 'ecosystem.entitlement.change',
      setup: partnerOnly,
      path: (f) => `/partners/${f.partnerId ?? ''}/entitlements/v2`,
      body: () => ({ entitlement_key: 'WEBHOOK_TEST', reason_code: 'SCRIPTED_TEST' }),
      allowed: 201,
      malformed: () => ({
        path: `/partners/${BAD}/entitlements/v2`,
        body: { entitlement_key: 'WEBHOOK_TEST', reason_code: 'SCRIPTED_TEST' },
      }),
      missing: () => ({
        path: `/partners/${NOPE()}/entitlements/v2`,
        body: { entitlement_key: 'WEBHOOK_TEST', reason_code: 'SCRIPTED_TEST' },
        status: 404,
        code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
      }),
    },
    {
      operationId: 'revokePartnerEntitlementV2',
      method: 'POST',
      key: 'ecosystem.entitlement.change',
      setup: async () => {
        const partnerId = await newPartner();
        return { partnerId, entitlementId: await grant(partnerId, 'WEBHOOK_TEST') };
      },
      path: (f) => `/partners/${f.partnerId ?? ''}/entitlements/${f.entitlementId ?? ''}/revoke/v2`,
      body: () => ({ expected_version: 1, reason_code: 'PARTNER_OFFBOARDED' }),
      allowed: 200,
      malformed: (f) => ({
        path: `/partners/${f.partnerId ?? ''}/entitlements/${BAD}/revoke/v2`,
        body: { expected_version: 1, reason_code: 'PARTNER_OFFBOARDED' },
      }),
      missing: (f) => ({
        path: `/partners/${f.partnerId ?? ''}/entitlements/${NOPE()}/revoke/v2`,
        body: { expected_version: 1, reason_code: 'PARTNER_OFFBOARDED' },
        status: 404,
        code: 'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND',
      }),
    },
    {
      operationId: 'sendTestDelivery',
      method: 'POST',
      key: 'ecosystem.integration.configure',
      setup: testable,
      path: (f) => `/integrations/${f.integrationId ?? ''}/test-deliveries`,
      body: (f) => ({ webhook_endpoint_id: f.endpointId }),
      allowed: 201,
      malformed: integrationMalformed('/test-deliveries', (f) => ({
        webhook_endpoint_id: f.endpointId,
      })),
      missing: integrationMissing('/test-deliveries', (f) => ({
        webhook_endpoint_id: f.endpointId,
      })),
    },
    {
      operationId: 'getWebhookDeliveryV2',
      method: 'GET',
      key: 'ecosystem.integration.read',
      setup: delivery,
      path: (f) =>
        `/integrations/${f.integrationId ?? ''}/webhook-deliveries/${f.deliveryId ?? ''}/v2`,
      allowed: 200,
      malformed: (f) => ({
        path: `/integrations/${f.integrationId ?? ''}/webhook-deliveries/${BAD}/v2`,
      }),
      missing: (f) => ({
        path: `/integrations/${f.integrationId ?? ''}/webhook-deliveries/${NOPE()}/v2`,
        status: 404,
        code: 'ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND',
      }),
    },
    {
      operationId: 'listAttentionItems',
      method: 'GET',
      key: 'ecosystem.attention-item.read',
      setup: item,
      path: () => '/integrations/attention-items?limit=5',
      allowed: 200,
      malformed: () => ({ path: `/integrations/attention-items?after=${BAD}` }),
      missing: () => ({
        path: `/integrations/attention-items?after=${NOPE()}`,
        status: 400,
        code: 'INTEGRATION_REQUEST_INVALID',
      }),
    },
    {
      operationId: 'resolveAttentionItem',
      method: 'POST',
      key: 'ecosystem.attention-item.resolve',
      setup: item,
      path: (f) => `/integrations/attention-items/${f.itemId ?? ''}/resolve`,
      body: () => ({ resolution_code: 'PARTNER_CONTACTED' }),
      allowed: 200,
      malformed: () => ({
        path: `/integrations/attention-items/${BAD}/resolve`,
        body: { resolution_code: 'PARTNER_CONTACTED' },
      }),
      missing: () => ({
        path: `/integrations/attention-items/${NOPE()}/resolve`,
        body: { resolution_code: 'PARTNER_CONTACTED' },
        status: 404,
        code: 'ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND',
      }),
    },
  ];

  test('the inventory: the matrix covers exactly the 30 Ecosystem routes, each with its method and key; every POST is a power action and no GET is', () => {
    const routes = ecosystemRoutes(stubEcosystemRoutes());
    expect(ROWS).toHaveLength(30);
    expect(new Set(KEYS)).toEqual(new Set(ROWS.map((row) => row.key)));
    expect(new Map(ROWS.map((r) => [r.operationId, [r.method, r.key]]))).toEqual(
      new Map(routes.map((r) => [r.operationId, [r.method, r.access?.permission.key]])),
    );
    for (const route of routes) {
      expect(route.access?.recentAuthentication === true, route.operationId).toBe(
        route.method === 'POST',
      );
    }
  });

  /** Each refused kind for a row, with the status and code it must answer. */
  function refusals(row: Row): readonly (readonly [string, number, string])[] {
    const cells: (readonly [string, number, string])[] = [
      ['anonymous', 401, 'AUTH_REQUIRED'],
      ['homeowner', 403, 'AUTH_FORBIDDEN'],
      ['technician', 403, 'AUTH_FORBIDDEN'],
      ['contractor administrator', 403, 'AUTH_FORBIDDEN'],
      [`all_but:${row.key}`, 403, 'AUTH_FORBIDDEN'],
      ...KEYS.filter((key) => key !== row.key).map(
        (key) => [`only:${key}`, 403, 'AUTH_FORBIDDEN'] as const,
      ),
      ['staff without the second factor', 401, 'AUTH_MULTI_FACTOR_REQUIRED'],
      ['staff with a session too old', 401, 'AUTH_SESSION_TOO_OLD'],
    ];
    if (row.method === 'POST') {
      cells.push(['staff without a recent sign-in', 401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    }
    return cells;
  }
  const label = (kind: string): string =>
    kind.startsWith('all_but:')
      ? `staff with every Ecosystem key but its own (${kind.slice(8)})`
      : kind.startsWith('only:')
        ? `staff holding only ${kind.slice(5)}`
        : kind;

  for (const row of ROWS) {
    describe(`${row.operationId} (${row.key})`, () => {
      let shared: Partial<Fixture> = {};
      let before = '';

      test('setup', async () => {
        shared = await row.setup();
        before = await fingerprint();
      });

      for (const [kind, status, code] of refusals(row)) {
        test(`${row.operationId}: refused to ${label(kind)}`, async () => {
          const got = await call(
            row.operationId,
            row.method,
            row.path(shared),
            principals.get(kind),
            row.body?.(shared),
          );
          expect([got.status, got.code]).toEqual([status, code]);
          executed.refused += 1;
        });
      }

      test(`${row.operationId}: refused with a malformed resource`, async () => {
        const malformed = row.malformed(shared);
        const got = await call(
          row.operationId,
          row.method,
          malformed.path,
          principals.get('staff'),
          malformed.body,
        );
        expect([got.status, got.code]).toEqual([400, 'INTEGRATION_REQUEST_INVALID']);
        executed.refused += 1;
      });

      if (row.missing !== null) {
        const missingOf = row.missing;
        test(`${row.operationId}: refused with a missing resource`, async () => {
          const missing = missingOf(shared);
          const got = await call(
            row.operationId,
            row.method,
            missing.path,
            principals.get('staff'),
            missing.body,
          );
          expect([got.status, got.code]).toEqual([missing.status, missing.code]);
          executed.refused += 1;
        });
      }

      test(`${row.operationId}: no refusal wrote anything`, async () => {
        expect(await fingerprint()).toBe(before);
      });

      const allowedKinds = [
        'staff',
        `only:${row.key}`,
        ...(row.method === 'GET' ? ['staff without a recent sign-in'] : []),
      ];
      for (const kind of allowedKinds) {
        test(`${row.operationId}: allowed to ${label(kind)}`, async () => {
          const f = row.method === 'GET' ? shared : await row.setup();
          const got = await call(
            row.operationId,
            row.method,
            row.path(f),
            principals.get(kind),
            row.body?.(f),
          );
          expect(got.status, JSON.stringify(got.body)).toBe(row.allowed);
          executed.allowed += 1;
        });
      }
    });
  }

  test('the matrix ran every cell: the counts cannot shrink without this file changing', () => {
    const posts = ROWS.filter((r) => r.method === 'POST').length;
    const gets = ROWS.length - posts;
    const missing = ROWS.filter((r) => r.missing !== null).length;
    // per row: 4 non-staff, 1 all-but, 8 only-other, 2 session rules (+1 recent sign-in on a POST),
    // the malformed resource and (where a resource is named) the missing one
    expect(executed.refused).toBe(ROWS.length * 16 + posts + missing);
    expect(executed.allowed).toBe(posts * 2 + gets * 3);
  });

  test('the secret battery: no planted secret value or credential variable name in any response, log, audit row, outbox row, stored answer or metric', async () => {
    // every lane job runs too, so its log lines, audit rows and events are scanned with the rest
    partner.script(
      'testConnection',
      ...Array.from({ length: 100 }, () => answer.success({ healthy: false })),
    );
    partner.script('deliver', ...Array.from({ length: 100 }, () => answer.success(200)));
    partner.script(
      'fetchCatalogPage',
      ...Array.from({ length: 100 }, () => answer.success({ entries: [], nextCursor: null })),
    );
    for (const job of lane.integrationJobs) {
      await runWithContext({ correlation_id: randomUUID() }, () =>
        job.run({
          signal: new AbortController().signal,
          correlationId: randomUUID(),
          runBoundMs: 60_000,
          boundReached: () => false,
        }),
      );
    }
    const haystacks: Record<string, string> = {
      responses: bodies.join('\n'),
      logs: [...a().sink.records, ...laneSink.records]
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
    expect(bodies.length).toBeGreaterThan(400);
    expect(a().metrics.some((m) => JSON.stringify(m).includes('ecosystem.commands'))).toBe(true);
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.length, where).toBeGreaterThan(0);
      // the prefix covers every planted name (and any other credential variable name)
      for (const needle of [SECRET_VALUE, 'INTEGRATION_SECRET_']) {
        expect(text.includes(needle), `${needle.slice(0, 20)} in ${where}`).toBe(false);
      }
    }
  }, 120_000);
});
