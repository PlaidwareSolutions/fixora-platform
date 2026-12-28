import { BearerCredential } from '@fixora/platform-auth';
import type { StytchConfig } from '@fixora/platform-auth-stytch';
import { ConfigError, SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER, selectAuthenticationProvider } from './authentication.js';

const UNSELECTED: StytchConfig = Object.freeze({
  AUTH_PROVIDER: 'unselected',
  STYTCH_PROJECT_ID: undefined,
  STYTCH_SECRET: undefined,
  STYTCH_ENV: undefined,
});

const STYTCH: StytchConfig = Object.freeze({
  AUTH_PROVIDER: 'stytch',
  STYTCH_PROJECT_ID: 'fixture-project-0000',
  STYTCH_SECRET: new SecretValue('fixture-stytch-secret-0000'),
  STYTCH_ENV: 'test',
});

const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development' as const,
};
const sink = createMemorySink();
const exporter = createMemoryExporter();
const OBSERVERS = {
  logger: createLogger({ identity, sink }),
  telemetry: createTelemetry({ identity, exporter }),
};

describe('selectAuthenticationProvider (FIX-HO-001, decision D5)', () => {
  test('the closed set: exactly UNSELECTED_PROVIDER, or the Stytch adapter', () => {
    const names = new Set<string>();
    for (const config of [UNSELECTED, { ...UNSELECTED, STYTCH_ENV: 'live' as const }, STYTCH]) {
      const provider = selectAuthenticationProvider(config, OBSERVERS);
      if (config.AUTH_PROVIDER === 'unselected') expect(provider).toBe(UNSELECTED_PROVIDER);
      else expect(provider).not.toBe(UNSELECTED_PROVIDER);
      names.add(provider.name);
    }
    expect([...names].sort()).toEqual(['stytch', 'unselected']);
  });

  test('the Stytch adapter verifies through the injected fetch', async () => {
    const fetcher = () =>
      Promise.resolve(
        new Response(JSON.stringify({ session: { user_id: 'user-test-1' } }), { status: 200 }),
      );
    const provider = selectAuthenticationProvider(STYTCH, {
      ...OBSERVERS,
      fetch: fetcher,
    });
    expect(await provider.verify(new BearerCredential('fixture-session-token'))).toEqual({
      kind: 'authenticated',
      subject: 'user-test-1',
    });
  });

  test('stytch with a missing key throws a ConfigError at start-up, naming keys only', () => {
    for (const key of ['STYTCH_PROJECT_ID', 'STYTCH_SECRET', 'STYTCH_ENV'] as const) {
      let error: unknown;
      try {
        selectAuthenticationProvider({ ...STYTCH, [key]: undefined }, OBSERVERS);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([key]);
      expect((error as ConfigError).message).not.toContain('fixture-stytch-secret-0000');
    }
  });

  test('stytch test environment with APP_ENV production is a ConfigError at start-up (review 21)', () => {
    expect(() =>
      selectAuthenticationProvider(STYTCH, {
        ...OBSERVERS,
        appEnv: 'production',
      }),
    ).toThrow(ConfigError);
    expect(
      selectAuthenticationProvider(STYTCH, {
        ...OBSERVERS,
        appEnv: 'staging',
      }).name,
    ).toBe('stytch');
  });

  test('a failing provider reaches the log and the metric the API composed (G-PROD-006-4)', async () => {
    const provider = selectAuthenticationProvider(STYTCH, {
      ...OBSERVERS,
      fetch: () => Promise.resolve(new Response('', { status: 503 })),
    });
    await expect(provider.verify(new BearerCredential('fixture-session-token'))).rejects.toThrow();
    expect(sink.records.at(-1)).toMatchObject({
      level: 'warn',
      message: 'authentication provider call failed',
      operation: 'session_check',
      outcome: 'provider_error',
    });
    expect(exporter.records.at(-1)).toMatchObject({
      name: 'auth.provider.calls',
      labels: { operation: 'session_check', outcome: 'provider_error' },
    });
  });
});
