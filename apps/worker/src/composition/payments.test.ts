import { inspect } from 'node:util';

import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import type * as StripePayments from '@fixora/platform-payments-stripe';
import {
  composeStripePaymentPorts,
  paymentWorkerSettingsFrom,
} from '@fixora/platform-payments-stripe';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { composeWorkerPayments, paymentsSection } from './payments.js';

// the real functions, watched: which environment the composition hands them
vi.mock(import('@fixora/platform-payments-stripe'), async (original) => {
  const real: typeof StripePayments = await original();
  return {
    ...real,
    paymentWorkerSettingsFrom: vi.fn(real.paymentWorkerSettingsFrom),
    composeStripePaymentPorts: vi.fn(real.composeStripePaymentPorts),
  };
});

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
  afterEach(() => {
    vi.clearAllMocks();
  });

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

  test.each(['development', 'staging', 'production'] as const)(
    'in %s both the settings and the ports go by that environment, never a fixed one',
    (env) => {
      // settings that would pass, so that Production reaches the second lock
      const settings = paymentWorkerSettingsFrom(
        loadServerConfig({
          source: {
            ...runtime,
            PAYMENT_PROVIDER: 'stripe',
            PAYMENT_PROVIDER_SECRET: key('rk', 'test'),
          },
          sections: [paymentsSection],
        }).config.payments,
        'development',
      );
      vi.mocked(paymentWorkerSettingsFrom).mockClear();
      vi.mocked(paymentWorkerSettingsFrom).mockReturnValueOnce(settings);
      const compose = () => composeWorkerPayments({} as never, env);
      if (env === 'production') expect(compose).toThrow(TypeError);
      else expect(compose()?.provider).toBe('stripe');
      expect(vi.mocked(paymentWorkerSettingsFrom).mock.calls.map((call) => call[1])).toEqual([env]);
      expect(vi.mocked(composeStripePaymentPorts).mock.calls.map((call) => call[1])).toEqual([env]);
    },
  );
});
