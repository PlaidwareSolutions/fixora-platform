import { describe, expect, it } from 'vitest';

import { clientSettingsFrom } from './settings';

const BASE = { PUBLIC_APP_ENV: 'staging', SERVICE_VERSION: 'abc123' } as const;

describe('clientSettingsFrom (AC-09)', () => {
  it('without any provider setting the app is not configured and names no API origin', () => {
    const settings = clientSettingsFrom(BASE);
    expect(settings).toMatchObject({ configured: false, authProvider: 'none' });
    expect(settings.apiBaseUrl).toBeUndefined();
    expect(settings.client).toEqual({
      app: 'operations-web',
      version: 'abc123',
      buildId: 'abc123',
    });
  });

  it('provider none stays unconfigured even with an API origin', () => {
    expect(
      clientSettingsFrom({
        ...BASE,
        PUBLIC_AUTH_PROVIDER: 'none',
        PUBLIC_API_BASE_URL: 'https://api.example.test',
      }).configured,
    ).toBe(false);
  });

  it('a provider needs an API origin', () => {
    expect(() =>
      clientSettingsFrom({
        ...BASE,
        PUBLIC_AUTH_PROVIDER: 'stytch',
        PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: 't',
      }),
    ).toThrow(/PUBLIC_API_BASE_URL is required/);
  });

  it('refuses the test provider outside development', () => {
    for (const appEnv of ['staging', 'production'] as const) {
      expect(() =>
        clientSettingsFrom({
          PUBLIC_APP_ENV: appEnv,
          SERVICE_VERSION: 'v',
          PUBLIC_AUTH_PROVIDER: 'fixture',
          PUBLIC_API_BASE_URL: 'https://api.example.test',
        }),
      ).toThrow(/fixture is refused outside/);
    }
    expect(
      clientSettingsFrom({
        PUBLIC_APP_ENV: 'development',
        SERVICE_VERSION: 'v',
        PUBLIC_AUTH_PROVIDER: 'fixture',
        PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
      }),
    ).toMatchObject({ configured: true, authProvider: 'fixture' });
  });

  it('the identity provider needs its public token', () => {
    expect(() =>
      clientSettingsFrom({
        ...BASE,
        PUBLIC_AUTH_PROVIDER: 'stytch',
        PUBLIC_API_BASE_URL: 'https://api.example.test',
      }),
    ).toThrow(/PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN is required/);
    expect(
      clientSettingsFrom({
        ...BASE,
        PUBLIC_AUTH_PROVIDER: 'stytch',
        PUBLIC_API_BASE_URL: 'https://api.example.test/ignored/path',
        PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: 'public-token-test',
      }),
    ).toMatchObject({
      configured: true,
      apiBaseUrl: 'https://api.example.test',
      providerPublicToken: 'public-token-test',
    });
  });

  it('requires https for the API origin, except loopback http in development', () => {
    const input = {
      ...BASE,
      PUBLIC_AUTH_PROVIDER: 'stytch',
      PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: 't',
    } as const;
    expect(() =>
      clientSettingsFrom({ ...input, PUBLIC_API_BASE_URL: 'http://api.example.test' }),
    ).toThrow(/must be https/);
    expect(() =>
      clientSettingsFrom({ ...input, PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310' }),
    ).toThrow(/must be https/); // staging: loopback http is development only
    expect(() => clientSettingsFrom({ ...input, PUBLIC_API_BASE_URL: 'not a url' })).toThrow(
      /absolute URL/,
    );
  });

  it('replaces an unsafe release identifier', () => {
    expect(clientSettingsFrom({ ...BASE, SERVICE_VERSION: 'bad value\n' }).client.version).toBe(
      'unknown',
    );
  });
});

describe('PUBLIC_EVIDENCE_ORIGIN (FIX-OPSW-005 D10)', () => {
  const configured = {
    ...BASE,
    PUBLIC_AUTH_PROVIDER: 'stytch',
    PUBLIC_API_BASE_URL: 'https://api.example.test',
    PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: 't',
  } as const;

  it('is absent unless set, and an origin when set', () => {
    expect(clientSettingsFrom(configured).evidenceOrigin).toBeUndefined();
    expect(
      clientSettingsFrom({ ...configured, PUBLIC_EVIDENCE_ORIGIN: 'https://bucket.example.test' })
        .evidenceOrigin,
    ).toBe('https://bucket.example.test');
    expect(
      clientSettingsFrom({ ...configured, PUBLIC_EVIDENCE_ORIGIN: 'https://bucket.example.test/' })
        .evidenceOrigin,
    ).toBe('https://bucket.example.test');
  });

  it('refuses a value that is not an https origin, and http outside loopback in development', () => {
    for (const value of [
      'not a url',
      'http://bucket.example.test',
      'https://user:pw@bucket.example.test',
      'https://bucket.example.test/?q=1',
      'https://bucket.example.test/#x',
      // a path is refused, not stripped (minor 5)
      'https://bucket.example.test/x',
      'https://bucket.example.test/prefix/',
      // a host with a wildcard or an unusual character
      'https://*.example.test',
      'https://buc_ket.example.test',
      'https://bucket.example.test:8443/x',
    ]) {
      expect(
        () => clientSettingsFrom({ ...configured, PUBLIC_EVIDENCE_ORIGIN: value }),
        value,
      ).toThrow(/PUBLIC_EVIDENCE_ORIGIN/);
    }
    for (const loopback of [
      'http://127.0.0.1:9000',
      'http://[::1]:9000',
      'http://localhost:9000',
    ]) {
      expect(
        clientSettingsFrom({
          ...configured,
          PUBLIC_APP_ENV: 'development',
          PUBLIC_AUTH_PROVIDER: 'fixture',
          PUBLIC_EVIDENCE_ORIGIN: loopback,
        }).evidenceOrigin,
        loopback,
      ).toBe(loopback);
    }
  });
});
