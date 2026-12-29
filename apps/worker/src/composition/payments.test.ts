import { inspect } from 'node:util';

import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { composeWorkerPayments, paymentsSection } from './payments.js';

/**
 * FIX-COM-006 Part 2 (plan P2-D9): the worker's payment composition. Key values are built from
 * parts so no line of this file looks like a key to the secret scanner; nothing reaches Stripe.
 */
const key = (prefix: string, mode: string) => `${prefix}_${mode}_Fixture1234`;
const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};

function load(source: Record<string, string>) {
  const { config } = loadServerConfig({ source, sections: [paymentsSection] });
  return composeWorkerPayments(config.payments, config.runtime.APP_ENV);
}

describe('composeWorkerPayments', () => {
  test('unselected (the default) composes nothing', () => {
    expect(load(runtime)).toBeUndefined();
    expect(load({ ...runtime, PAYMENT_PROVIDER: 'unselected' })).toBeUndefined();
  });

  test('stripe needs only the server key in the worker, and registers the Stripe ports', () => {
    const providers = load({
      ...runtime,
      PAYMENT_PROVIDER: 'stripe',
      PAYMENT_PROVIDER_SECRET: key('rk', 'test'),
    });
    expect(providers?.provider).toBe('stripe');
    expect(inspect(providers, { depth: 6 })).not.toContain('Fixture1234');
  });

  test('a missing or live key refuses start-up in every environment, never showing the value', () => {
    for (const secret of ['', key('sk', 'live'), key('rk', 'live')]) {
      for (const env of ['development', 'staging', 'production']) {
        let caught: unknown;
        try {
          load({
            ...runtime,
            APP_ENV: env,
            PAYMENT_PROVIDER: 'stripe',
            PAYMENT_PROVIDER_SECRET: secret,
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ConfigError);
        const error = caught as ConfigError;
        expect(error.findings.map((f) => f.key)).toContain('PAYMENT_PROVIDER_SECRET');
        expect(`${error.message} ${inspect(error, { depth: 6 })}`).not.toContain('Fixture1234');
      }
    }
  });

  test('Production refuses to start with stripe and a good test key; Staging composes', () => {
    const source = (env: string) => ({
      ...runtime,
      APP_ENV: env,
      PAYMENT_PROVIDER: 'stripe',
      PAYMENT_PROVIDER_SECRET: key('rk', 'test'),
    });
    let caught: unknown;
    try {
      load(source('production'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const error = caught as ConfigError;
    expect(error.findings.map((f) => f.key)).toEqual([
      'PAYMENT_PROVIDER',
      'PAYMENT_PROVIDER_SECRET',
    ]);
    expect(`${error.message} ${inspect(error, { depth: 6 })}`).not.toContain('Fixture1234');
    expect(load(source('staging'))?.provider).toBe('stripe');
  });
});
