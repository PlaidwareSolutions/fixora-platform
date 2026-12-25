import { readFileSync } from 'node:fs';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import { createKeyring } from '@fixora/platform-integrations';
import { createScriptedPartner } from '@fixora/platform-integrations/scripted';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createTestWebhookVerifier } from '@fixora/platform-webhooks/testing';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import { stubApiDomains } from '../test-support/domains.js';
import { apiRoutes } from './index.js';
import { integrationWebhookRoutes, testReceiverComposition } from './integrations-webhook.js';

/**
 * FIX-ECO-006 plan D-13, D-14, D-17: the partner webhook ingress fails closed without a composed
 * partner, and a Production composition naming the scripted partner or the test receiver fails at
 * start. The bootstrap composes no partner in this row.
 */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };
const verifier = createTestWebhookVerifier({ secret: 'integrations-route-secret' });
const recorder = { accepting: () => Promise.resolve(true), record: () => Promise.resolve() };
const acme = { partner: 'acme', adapterKey: 'scripted-partner', verifier, recorder };
const keyring = createKeyring([
  {
    secret: new SecretValue('eco006-test-receiver-secret-0123456789'),
    activeFrom: new Date('2026-11-01T00:00:00Z'),
  },
]);
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

describe('integrationWebhookRoutes', () => {
  test('without a composition there is no route; with partners, one signature route each', () => {
    expect(integrationWebhookRoutes(undefined, 'development')).toEqual([]);
    const routes = integrationWebhookRoutes(
      [acme, { ...acme, partner: 'globex', adapterKey: 'globex-adapter' }],
      'staging',
    );
    expect(
      routes.map((r) => [r.method, r.path, r.auth, r.body, r.operationId, r.webhook?.source]),
    ).toEqual([
      [
        'POST',
        '/webhooks/integrations/acme',
        'signature',
        'raw',
        'receiveIntegrationWebhook.acme',
        'integrations.acme',
      ],
      [
        'POST',
        '/webhooks/integrations/globex',
        'signature',
        'raw',
        'receiveIntegrationWebhook.globex',
        'integrations.globex',
      ],
    ]);
  });

  test('a malformed composition, a bad label or a partner composed twice is refused', () => {
    for (const compositions of [
      [{ ...acme, verifier: {} }],
      [{ ...acme, recorder: { record: recorder.record } }],
      [{ ...acme, partner: 'Acme' }],
      [{ ...acme, adapterKey: undefined }],
      [acme, acme],
      null,
      [null],
    ]) {
      expect(() => integrationWebhookRoutes(compositions as never, 'development')).toThrow(
        TypeError,
      );
    }
  });

  test('a Production composition naming the scripted partner or the test receiver fails at start', () => {
    expect(() => integrationWebhookRoutes([acme], 'production')).toThrow(
      /never composed in production/,
    );
    expect(() =>
      integrationWebhookRoutes(
        [testReceiverComposition({ keyring, now: () => new Date() })],
        'production',
      ),
    ).toThrow(/never composed in production/);
    expect(() =>
      apiRoutes({ ...identity, environment: 'production' }, HEALTH, {
        ...stubApiDomains(),
        integrations: [acme],
      }),
    ).toThrow(/never composed in production/);
    // another adapter under another label may be composed in Production
    expect(
      integrationWebhookRoutes([{ ...acme, adapterKey: 'acme-adapter' }], 'production'),
    ).toHaveLength(1);
  });

  test('the test receiver is a composition at /webhooks/integrations/fixora-test-receiver on Staging', () => {
    const routes = integrationWebhookRoutes(
      [testReceiverComposition({ keyring, now: () => new Date() })],
      'staging',
    );
    expect(routes.map((r) => r.path)).toEqual(['/webhooks/integrations/fixora-test-receiver']);
  });

  test('the composed API (no partner configured) has no integrations webhook route', () => {
    const routes = apiRoutes(identity, HEALTH, stubApiDomains());
    expect(routes.filter((route) => route.path.startsWith('/webhooks/integrations'))).toEqual([]);
  });

  test('the bootstrap composes no partner and no test receiver', () => {
    const bootstrap = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');
    expect(bootstrap).toMatch(/apiRoutes\(/);
    expect(bootstrap).not.toMatch(/\bintegrations\s*:/);
    expect(bootstrap).not.toMatch(
      /integrationWebhookRoutes|testReceiverComposition|createScriptedPartner|platform-integrations\/scripted/,
    );
  });

  test('a delivery under /webhooks/integrations/ is then refused as not found, before any statement', async () => {
    let transactions = 0;
    const database = {
      transaction: () => {
        transactions += 1;
        return Promise.reject(new Error('no statement may run'));
      },
    } as unknown as Database;
    const server = createApiServer({
      router: createRouter(apiRoutes(identity, HEALTH, stubApiDomains())),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      actorResolver: { resolve: () => Promise.reject(new Error('no actor is resolved here')) },
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
      database,
    });
    const address = await server.listen(0, '127.0.0.1');
    open.push(server);
    for (const partner of ['acme', 'scripted-partner', 'fixora-test-receiver', 'any-partner']) {
      const response = await fetch(
        `http://127.0.0.1:${String(address.port)}/webhooks/integrations/${partner}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'integration.test', data: {} }),
        },
      );
      expect(response.status).toBe(404);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('API_ROUTE_NOT_FOUND');
    }
    expect(transactions).toBe(0);
  });

  test('an unsigned, wrongly signed or stale delivery to a composed partner is refused before any statement', async () => {
    let transactions = 0;
    const database = {
      transaction: () => {
        transactions += 1;
        return Promise.reject(new Error('no statement may run'));
      },
    } as unknown as Database;
    const now = new Date('2026-11-28T12:00:00Z');
    const ring = (value: string) =>
      createKeyring([
        { secret: new SecretValue(value), activeFrom: new Date('2026-11-01T00:00:00Z') },
      ]);
    const partner = createScriptedPartner({
      environment: 'development',
      partner: 'acme',
      inboundKeyring: ring('eco006-route-acme-inbound-0123456789ab'),
      now: () => now,
    });
    const other = createScriptedPartner({
      environment: 'development',
      partner: 'acme',
      inboundKeyring: ring('eco006-route-other-inbound-0123456789a'),
      now: () => now,
    });
    let clock = now;
    const late = createScriptedPartner({
      environment: 'development',
      partner: 'acme',
      inboundKeyring: ring('eco006-route-acme-inbound-0123456789ab'),
      now: () => clock,
    });
    const server = createApiServer({
      router: createRouter(
        integrationWebhookRoutes(
          [
            {
              partner: 'acme',
              adapterKey: partner.adapterKey,
              verifier: partner.inboundVerifier,
              recorder,
            },
          ],
          'development',
        ),
      ),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
      database,
    });
    const address = await server.listen(0, '127.0.0.1');
    open.push(server);
    const event = { eventId: 'evt_1', type: 'catalog.updated', data: null };
    const signed = partner.callback(event);
    const unsigned = Object.fromEntries(
      Object.entries(signed.headers).filter(([name]) => name !== 'fixora-webhook-signature'),
    );
    clock = new Date(now.getTime() - 3_600_000);
    const stale = late.callback(event);
    for (const [headers, body] of [
      [unsigned, signed.rawBody],
      [other.callback(event).headers, signed.rawBody],
      [signed.headers, new TextEncoder().encode('{"type":"catalog.updated","data":1}')],
      [stale.headers, stale.rawBody],
    ] as const) {
      const response = await fetch(
        `http://127.0.0.1:${String(address.port)}/webhooks/integrations/acme`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body,
        },
      );
      expect(response.status).toBe(401);
    }
    expect(transactions).toBe(0);
    // the control: a correctly signed delivery does open a transaction (here refused by the stub)
    await fetch(`http://127.0.0.1:${String(address.port)}/webhooks/integrations/acme`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signed.headers },
      body: signed.rawBody,
    });
    expect(transactions).toBe(1);
  });
});
