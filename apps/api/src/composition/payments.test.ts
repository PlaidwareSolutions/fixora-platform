import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { STRIPE_WEBHOOK_API_VERSION } from '@fixora/platform-payments-stripe';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import { apiRoutes } from '../routes/index.js';
import { paymentWebhookRoutes } from '../routes/payments-webhook.js';
import { stubApiDomains } from '../test-support/domains.js';
import { composePayments, paymentsSection } from './payments.js';

/**
 * FIX-COM-006 Part 2 (plan P2-D9, P2-D10, P2-D11): the API's payment composition. Key values are
 * built from parts so no line of this file looks like a key to the secret scanner; nothing here
 * reaches Stripe (the composed ports are never called).
 */
const key = (prefix: string, mode: string) => `${prefix}_${mode}_Fixture1234`;
const WEBHOOK_SECRET = 'whsec_Fixture1234abcd';
const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};
const stripe = {
  ...runtime,
  PAYMENT_PROVIDER: 'stripe',
  PAYMENT_PROVIDER_SECRET: key('rk', 'test'),
  PAYMENT_WEBHOOK_SECRET: WEBHOOK_SECRET,
  PAYMENT_PUBLISHABLE_KEY: key('pk', 'test'),
};

function load(source: Record<string, string>) {
  const { config } = loadServerConfig({ source, sections: [paymentsSection] });
  return composePayments(config.payments, config.runtime.APP_ENV);
}

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

describe('composePayments', () => {
  test('unselected (the default) composes nothing: no provider, no webhook route', () => {
    expect(load(runtime)).toBeUndefined();
    expect(load({ ...runtime, PAYMENT_PROVIDER: 'unselected' })).toBeUndefined();
  });

  test("PAYMENT_PROVIDER unset with sk_test_ and pk_test_ present and no webhook secret boots and composes nothing (the owner's Railway state, 2026-12-02)", () => {
    const keys = {
      ...runtime,
      PAYMENT_PROVIDER_SECRET: key('sk', 'test'),
      PAYMENT_PUBLISHABLE_KEY: key('pk', 'test'),
    };
    expect(load(keys)).toBeUndefined();
    // and with stripe before the endpoint exists, start-up is refused naming the webhook secret
    expect(() => load({ ...keys, PAYMENT_PROVIDER: 'stripe' })).toThrow(/PAYMENT_WEBHOOK_SECRET/);
  });

  test('stripe composes the registered ports, the publishable key and /webhooks/payments/stripe', () => {
    const payments = load(stripe);
    expect(payments).toBeDefined();
    expect(payments?.providers.provider).toBe('stripe');
    expect(payments?.publishableKey).toBe(key('pk', 'test'));
    const payeeChanged = () => Promise.resolve();
    const recorder = {
      record: () => Promise.resolve('RECORDED' as const),
      recordUnreadable: () => Promise.resolve('TOLD'),
    };
    const database = {
      transaction: () => Promise.reject(new Error('unused')),
    } as unknown as Database;
    const routes = paymentWebhookRoutes(payments?.webhook(recorder, database, payeeChanged));
    expect(routes.map((r) => [r.method, r.path, r.auth, r.body, r.operationId])).toEqual([
      ['POST', '/webhooks/payments/stripe', 'signature', 'raw', 'receivePaymentWebhook'],
    ]);
    // the composition never shows a secret
    expect(inspect(payments, { depth: 6 })).not.toContain('Fixture1234abcd');
    expect(inspect(payments, { depth: 6 })).not.toContain(key('rk', 'test'));
  });

  test('a missing or live key refuses start-up, naming the key and never its value', () => {
    const cases: [Record<string, string>, string][] = [
      [{ ...stripe, PAYMENT_PROVIDER_SECRET: '' }, 'PAYMENT_PROVIDER_SECRET'],
      [{ ...stripe, PAYMENT_PROVIDER_SECRET: key('sk', 'live') }, 'PAYMENT_PROVIDER_SECRET'],
      [{ ...stripe, PAYMENT_PUBLISHABLE_KEY: key('pk', 'live') }, 'PAYMENT_PUBLISHABLE_KEY'],
      [{ ...stripe, PAYMENT_WEBHOOK_SECRET: '' }, 'PAYMENT_WEBHOOK_SECRET'],
    ];
    for (const [source, named] of cases) {
      for (const env of ['development', 'staging', 'production']) {
        let caught: unknown;
        try {
          load({ ...source, APP_ENV: env });
        } catch (error) {
          caught = error;
        }
        expect(caught, `${named} in ${env}`).toBeInstanceOf(ConfigError);
        const error = caught as ConfigError;
        expect(error.findings.map((f) => f.key)).toContain(named);
        expect(`${error.message} ${inspect(error, { depth: 6 })}`).not.toContain('Fixture1234');
      }
    }
  });
});

describe('Production (ADR-0021 SC-10, amendment of 2026-12-29)', () => {
  test('with stripe and good test keys start-up is refused, naming the setting and the keys', () => {
    let caught: unknown;
    try {
      load({ ...stripe, APP_ENV: 'production', NODE_ENV: 'production' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const error = caught as ConfigError;
    expect(error.findings.map((f) => f.key)).toEqual([
      'PAYMENT_PROVIDER',
      'PAYMENT_PROVIDER_SECRET',
      'PAYMENT_PUBLISHABLE_KEY',
    ]);
    expect(`${error.message} ${inspect(error, { depth: 6 })}`).not.toContain('Fixture1234');
    expect(load({ ...runtime, APP_ENV: 'production', NODE_ENV: 'production' })).toBeUndefined();
  });

  test('Staging composes with the same keys', () => {
    expect(load({ ...stripe, APP_ENV: 'staging' })?.providers.provider).toBe('stripe');
  });
});

describe('the composed /webhooks/payments/stripe route (ADR-0019 PC-8)', () => {
  async function serve(transactions: { count: number }): Promise<string> {
    const payments = load(stripe);
    const database = {
      transaction: () => {
        transactions.count += 1;
        return Promise.reject(new Error('stop after the signature'));
      },
    } as unknown as Database;
    const payeeChanged = () => Promise.resolve();
    const recorder = {
      record: () => Promise.resolve('RECORDED' as const),
      recordUnreadable: () => Promise.resolve('TOLD'),
    };
    const server = createApiServer({
      router: createRouter(
        apiRoutes(identity, HEALTH, {
          ...stubApiDomains(),
          ...(payments === undefined
            ? {}
            : { payments: payments.webhook(recorder, database, payeeChanged) }),
        }),
      ),
      logger: createLogger({ identity, sink: createMemorySink() }),
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      actorResolver: { resolve: () => Promise.reject(new Error('no actor is resolved here')) },
      settings: { bodyLimitBytes: 65536, requestTimeoutMs: 2000 },
      database,
    });
    const address = await server.listen(0, '127.0.0.1');
    open.push(server);
    return `http://127.0.0.1:${String(address.port)}/webhooks/payments/stripe`;
  }

  const event = JSON.stringify({
    id: 'evt_Fixture1',
    object: 'event',
    type: 'payment_intent.payment_failed',
    livemode: false,
    api_version: STRIPE_WEBHOOK_API_VERSION,
    created: Math.floor(Date.now() / 1000),
    account: 'acct_Fixture1',
    request: { id: null, idempotency_key: null },
    data: { object: { id: 'pi_Fixture1', object: 'payment_intent' } },
  });
  const sign = (body: string, secret = WEBHOOK_SECRET): string => {
    const t = String(Math.floor(Date.now() / 1000));
    const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    return `t=${t},v1=${v1}`;
  };

  test('an unsigned or wrongly signed delivery is refused before any statement', async () => {
    const transactions = { count: 0 };
    const url = await serve(transactions);
    for (const header of [undefined, sign(event, 'whsec_SomeOtherSecret1'), 'garbage']) {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(header === undefined ? {} : { 'stripe-signature': header }),
        },
        body: event,
      });
      expect(response.status).toBe(401);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    }
    expect(transactions.count).toBe(0);
  });

  test('a correctly signed delivery reaches the database only after the signature', async () => {
    const transactions = { count: 0 };
    const url = await serve(transactions);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': sign(event) },
      body: event,
    });
    // the fake database refuses, so the delivery is not acknowledged and Stripe would retry
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(transactions.count).toBeGreaterThan(0);
  });
});
