import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-ECO-002 through the real pipeline, PostgreSQL and the composed Customer & Identity
 * `Authorizer` (plan sections 6 and 8): every Ecosystem route is staff-only, deny by default (a
 * person without the seeded `platform_admin` keys is refused before any transaction); every
 * mutation needs a recent sign-in; an Idempotency-Key replay answers the stored result; the
 * connection test goes through the scripted partner and an ambiguous answer is recorded, never
 * passed; no response body or request log line carries a secret or a credential variable name.
 */
const SECRET_VALUE = 'eco002-api-secret-0123456789abcdef-0123456789ab';
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  // a sign-in an hour old: fine for a read, refused for a power action (ADR-0014 decision 2)
  stale: {
    authenticatedAt: minutes(60),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(60),
  },
} as const;

const hex = (): string => randomUUID().replaceAll('-', '').toUpperCase();

describe('FIX-ECO-002: the Ecosystem staff routes with the real Authorizer', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: { principal: Principal; userId: string };
  let homeowner: { principal: Principal; userId: string };
  let partner: ScriptedPartner;
  // the composition reads its secret environment once, so the suite names its variables up front
  const variables = Array.from({ length: 10 }, () => `INTEGRATION_SECRET_${hex()}`);
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('no variable left');
    return name;
  };

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
    key: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1/manage${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'POST' ? { key, body: body ?? {} } : {}),
    });

  beforeAll(async () => {
    partner = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        { secret: new SecretValue(SECRET_VALUE), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]),
      now: () => new Date(),
    });
    api = await startIdentityApi({
      sessions: SESSIONS,
      ecosystem: {
        adapters: [partner],
        secrets: Object.fromEntries(variables.map((name) => [name, SECRET_VALUE])),
        resolveDestination: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        partnerCallTimeoutMs: 200,
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    homeowner = await activeUser(a());
  });

  afterAll(async () => {
    await api?.close();
  });

  /** A partner and a CONFIGURED integration with one inbound reference, through the routes. */
  async function configured(): Promise<{
    partnerId: string;
    integrationId: string;
    variable: string;
    version: number;
  }> {
    const created = await call('createPartner', 'POST', '/partners', staff.principal, {
      partner_key: `p-${hex().toLowerCase().slice(0, 16)}`,
      display_name: 'Scripted Partner',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const partnerId = created.data.id as string;
    const integration = await call('createIntegration', 'POST', '/integrations', staff.principal, {
      partner_id: partnerId,
      adapter_key: 'scripted-partner',
    });
    expect(integration.status, JSON.stringify(integration.body)).toBe(201);
    const integrationId = integration.data.id as string;
    const variable = take();
    const rotated = await call(
      'rotateIntegrationCredential',
      'POST',
      `/integrations/${integrationId}/credential-rotations`,
      staff.principal,
      {
        expected_version: integration.data.version,
        add: { purpose: 'INBOUND_VERIFICATION', variable_name: variable },
      },
    );
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    expect(JSON.stringify(rotated.body)).not.toContain(variable);
    const configuredResponse = await call(
      'configureIntegration',
      'POST',
      `/integrations/${integrationId}/configure`,
      staff.principal,
      { expected_version: rotated.data.version },
    );
    expect(configuredResponse.data.state).toBe('CONFIGURED');
    return {
      partnerId,
      integrationId,
      variable,
      version: configuredResponse.data.version as number,
    };
  }

  test('deny by default: no credential is 401; a person without the keys is 403 on every route kind; staff reads', async () => {
    expect((await call('listPartners', 'GET', '/partners', undefined)).status).toBe(401);
    for (const [operationId, method, path] of [
      ['listPartners', 'GET', '/partners'],
      ['listIntegrations', 'GET', '/integrations'],
      ['createPartner', 'POST', '/partners'],
      ['createIntegration', 'POST', '/integrations'],
    ] as const) {
      const refused = await call(operationId, method, path, homeowner.principal, {});
      expect([refused.status, refused.code], operationId).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    const listed = await call('listIntegrations', 'GET', '/integrations?limit=5', staff.principal);
    expect(listed.status).toBe(200);
    expect(listed.data).toHaveProperty('next_after');
  });

  test('D-3: every mutation needs a recent sign-in; a read does not', async () => {
    const stale = sessionAs(staff.principal, 'stale');
    const refused = await call('createPartner', 'POST', '/partners', stale, {
      partner_key: 'p-stale',
      display_name: 'Stale',
    });
    expect([refused.status, refused.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect((await call('listPartners', 'GET', '/partners', stale)).status).toBe(200);
  });

  test('AC-3 over HTTP: a pass activates; the status never shows a variable name', async () => {
    const c = await configured();
    partner.script('testConnection', answer.success({ healthy: true }));
    const tested = await call(
      'testIntegration',
      'POST',
      `/integrations/${c.integrationId}/test`,
      staff.principal,
      { expected_version: c.version },
    );
    expect(tested.status, JSON.stringify(tested.body)).toBe(200);
    expect(tested.data.outcome).toBe('PASSED');
    const integration = tested.data.integration as { version: number; state: string };
    const activated = await call(
      'activateIntegration',
      'POST',
      `/integrations/${c.integrationId}/activate`,
      staff.principal,
      { expected_version: integration.version },
    );
    expect(activated.data.state).toBe('ACTIVE');
    const status = await call(
      'getIntegrationStatus',
      'GET',
      `/integrations/${c.integrationId}`,
      staff.principal,
    );
    expect(status.data.state).toBe('ACTIVE');
    expect(status.data.last_test).toMatchObject({ outcome: 'PASSED' });
    expect(JSON.stringify(status.body)).not.toContain('INTEGRATION_SECRET_');
    expect(JSON.stringify(status.body)).not.toContain(SECRET_VALUE);
  });

  test('AC-3 over HTTP: a lost answer is recorded AMBIGUOUS, the integration is FAILED and activation is refused', async () => {
    const c = await configured();
    partner.script('testConnection', answer.lostAnswer());
    const tested = await call(
      'testIntegration',
      'POST',
      `/integrations/${c.integrationId}/test`,
      staff.principal,
      { expected_version: c.version },
    );
    expect(tested.status).toBe(200);
    expect(tested.data.outcome).toBe('AMBIGUOUS');
    const integration = tested.data.integration as { version: number; state: string };
    expect(integration.state).toBe('FAILED');
    const refused = await call(
      'activateIntegration',
      'POST',
      `/integrations/${c.integrationId}/activate`,
      staff.principal,
      { expected_version: integration.version },
    );
    expect(refused.code).toBe('ECOSYSTEM_INVALID_STATE_TRANSITION');
  });

  test('FIX-API-003/004: a replayed key answers the stored result once; expected_version is required and checked', async () => {
    const key = randomUUID();
    const body = { partner_key: `p-${hex().toLowerCase().slice(0, 16)}`, display_name: 'Replay' };
    const first = await call('createPartner', 'POST', '/partners', staff.principal, body, key);
    const again = await call('createPartner', 'POST', '/partners', staff.principal, body, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.data.id).toBe(first.data.id);
    const rows = await a().admin.rows('SELECT id FROM ecosystem.partners WHERE partner_key = $1', [
      body.partner_key,
    ]);
    expect(rows).toHaveLength(1);
    const c = await configured();
    const missing = await call(
      'disableIntegration',
      'POST',
      `/integrations/${c.integrationId}/disable`,
      staff.principal,
      { reason_code: 'STAFF_PAUSE' },
    );
    expect(missing.code).toBe('EXPECTED_VERSION_REQUIRED');
    const stale = await call(
      'configureIntegration',
      'POST',
      `/integrations/${c.integrationId}/configure`,
      staff.principal,
      { expected_version: c.version - 1 },
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const unknownField = await call(
      'configureIntegration',
      'POST',
      `/integrations/${c.integrationId}/configure`,
      staff.principal,
      { expected_version: c.version, variable_name: c.variable },
    );
    expect(unknownField.code).toBe('INTEGRATION_REQUEST_INVALID');
    expect(JSON.stringify(unknownField.body)).not.toContain(c.variable);
  });

  test('D-10: an endpoint address is answered redacted, and neither the stored replay nor a log line holds its path', async () => {
    const c = await configured();
    const token = `tok${hex()}`;
    const key = randomUUID();
    const body = { expected_version: c.version, url: `https://hooks.acme-partner.com/in/${token}` };
    const path = `/integrations/${c.integrationId}/webhook-endpoints`;
    const registered = await call(
      'registerWebhookEndpoint',
      'POST',
      path,
      staff.principal,
      body,
      key,
    );
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const endpoints = registered.data.endpoints as { url: string }[];
    expect(endpoints.map((e) => e.url)).toEqual(['https://hooks.acme-partner.com/…']);
    const replayed = await call(
      'registerWebhookEndpoint',
      'POST',
      path,
      staff.principal,
      body,
      key,
    );
    expect(replayed.data).toEqual(registered.data);
    const stored = await a().admin.rows(
      'SELECT row_to_json(r)::text AS t FROM platform.idempotency_records r',
    );
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(JSON.stringify(registered.body)).not.toContain(token);
    expect(
      a()
        .sink.records.map((record) => JSON.stringify(record))
        .join('\n'),
    ).not.toContain(token);
  });

  test('invariant 5 (D-9): no request log line carries a credential variable name or a secret', async () => {
    const c = await configured();
    const lines = a()
      .sink.records.map((record) => JSON.stringify(record))
      .join('\n');
    expect(lines).not.toContain(c.variable);
    expect(lines).not.toContain(SECRET_VALUE);
  });
});
