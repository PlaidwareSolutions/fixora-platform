import { readFileSync } from 'node:fs';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createTestWebhookVerifier } from '@fixora/platform-webhooks/testing';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import { stubApiDomains } from '../test-support/domains.js';
import { apiRoutes } from './index.js';
import { paymentWebhookRoutes } from './payments-webhook.js';

/**
 * FIX-COM-006 plan D-9: the payments webhook ingress fails closed when no provider is configured.
 * Unless PAYMENT_PROVIDER=stripe (FIX-COM-006 Part 2) the bootstrap composes no payments composition,
 * so the composed router has no route under `/webhooks/payments/`, and a delivery there is refused
 * before the database is touched.
 */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };
const verifier = createTestWebhookVerifier({ secret: 'payments-route-secret' });
const recorder = {
  record: () => Promise.resolve('RECORDED' as const),
  recordUnreadable: () => Promise.resolve('TOLD'),
};
const payeeChanged = () => Promise.resolve();
const joinDatabase = {
  transaction: () => Promise.reject(new Error('not reached')),
} as unknown as Database;
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

describe('paymentWebhookRoutes', () => {
  test('without a composition there is no route; with one, exactly the provider path as a signature route', () => {
    expect(paymentWebhookRoutes(undefined)).toEqual([]);
    const routes = paymentWebhookRoutes({
      provider: 'acme',
      verifier,
      recorder,
      database: joinDatabase,
      payeeChanged,
    });
    expect(routes.map((r) => [r.method, r.path, r.auth, r.body, r.operationId])).toEqual([
      ['POST', '/webhooks/payments/acme', 'signature', 'raw', 'receivePaymentWebhook'],
    ]);
    expect(routes[0]?.webhook?.source).toBe('payments.acme');
  });

  test('a composition without a verifier or a recorder, or with a bad provider label, is refused', () => {
    for (const composition of [
      { provider: 'acme', verifier, recorder: undefined, database: joinDatabase, payeeChanged },
      // a recorder that could not tell a person of an unreadable event (G-COM-006-3)
      {
        provider: 'acme',
        verifier,
        recorder: { record: recorder.record },
        database: joinDatabase,
        payeeChanged,
      },
      { provider: 'acme', verifier, recorder: {}, database: joinDatabase, payeeChanged },
      { provider: 'acme', verifier: {}, recorder, database: joinDatabase, payeeChanged },
      { provider: 'acme', verifier, recorder, payeeChanged },
      { provider: 'acme', verifier, recorder, database: joinDatabase },
      null,
    ]) {
      expect(() => paymentWebhookRoutes(composition as never)).toThrow(TypeError);
    }
    expect(() =>
      paymentWebhookRoutes({
        provider: 'Acme',
        verifier,
        recorder,
        database: joinDatabase,
        payeeChanged,
      }),
    ).toThrow(TypeError);
  });

  test('the composed API (no provider configured) has no payments webhook route', () => {
    const routes = apiRoutes(identity, HEALTH, stubApiDomains());
    expect(routes.filter((route) => route.path.startsWith('/webhooks/'))).toEqual([]);
  });

  test('the bootstrap composes the payments route only through composePayments (review minor: the fail-closed ingress)', () => {
    const bootstrap = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');
    expect(bootstrap).toMatch(/apiRoutes\(/);
    // FIX-COM-006 Part 2: one `payments:` entry, guarded by the composition being defined (it is
    // undefined with PAYMENT_PROVIDER=unselected, the default on every manifest)
    expect(bootstrap.match(/\bpayments\s*:/g)).toHaveLength(1);
    expect(bootstrap).toMatch(
      /payments === undefined\s*\?\s*\{\}\s*:\s*\{\s*payments: watchRefusedReports\(\s*payments\.webhook\(/,
    );
    expect(bootstrap).toMatch(/const payments = composePayments\(config\.payments, /);
    expect(bootstrap).not.toMatch(/paymentWebhookRoutes|registerPaymentProviders/);
  });

  test('a delivery under /webhooks/payments/ is then refused as not found, before any statement', async () => {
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
      // the composed API has authenticated routes; no request of this test reaches the resolver
      actorResolver: { resolve: () => Promise.reject(new Error('no actor is resolved here')) },
      settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
      database,
    });
    const address = await server.listen(0, '127.0.0.1');
    open.push(server);
    for (const provider of ['acme', 'scripted', 'any-provider']) {
      const response = await fetch(
        `http://127.0.0.1:${String(address.port)}/webhooks/payments/${provider}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'evt_1', type: 'charge.captured', data: {} }),
        },
      );
      expect(response.status).toBe(404);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('API_ROUTE_NOT_FOUND');
    }
    expect(transactions).toBe(0);
  });
});
