import { describe, expect, it } from 'vitest';

import { clientSettingsFrom } from './settings';

const BASE = { PUBLIC_APP_ENV: 'staging', SERVICE_VERSION: 'abc123' } as const;

describe('clientSettingsFrom (AC-09)', () => {
  it('without any provider setting the app is not configured and names no API origin', () => {
    const settings = clientSettingsFrom(BASE);
    expect(settings).toMatchObject({ configured: false, authProvider: 'none' });
    expect(settings.apiBaseUrl).toBeUndefined();
    expect(settings.client).toEqual({
      app: 'management-web',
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
        STAFF_APP_ORIGIN: 'https://manage.example.test',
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

  it("the identity provider needs this application's origin and gets no token (FIX-SEC-005 D12)", () => {
    expect(() =>
      clientSettingsFrom({
        ...BASE,
        PUBLIC_AUTH_PROVIDER: 'stytch',
        PUBLIC_API_BASE_URL: 'https://api.example.test',
      }),
    ).toThrow(/STAFF_APP_ORIGIN is required/);
    const settings = clientSettingsFrom({
      ...BASE,
      PUBLIC_AUTH_PROVIDER: 'stytch',
      PUBLIC_API_BASE_URL: 'https://api.example.test/ignored/path',
      STAFF_APP_ORIGIN: 'https://manage.example.test',
    });
    expect(settings).toEqual({
      appEnv: 'staging',
      configured: true,
      apiBaseUrl: 'https://manage.example.test',
      sameOriginApi: true,
      authProvider: 'stytch',
      client: { app: 'management-web', version: 'abc123', buildId: 'abc123' },
    });
    expect(JSON.stringify(settings)).not.toContain('api.example.test');
  });

  it('STAFF_APP_ORIGIN must be a plain https origin (loopback http in development only)', () => {
    const input = {
      ...BASE,
      PUBLIC_AUTH_PROVIDER: 'stytch',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
    } as const;
    for (const value of [
      'http://manage.example.test',
      'https://manage.example.test/ops',
      'http://127.0.0.1:5600',
      'not a url',
    ]) {
      expect(() => clientSettingsFrom({ ...input, STAFF_APP_ORIGIN: value }), value).toThrow(
        /STAFF_APP_ORIGIN/,
      );
    }
    expect(
      clientSettingsFrom({
        ...input,
        PUBLIC_APP_ENV: 'development',
        STAFF_APP_ORIGIN: 'http://127.0.0.1:5600',
      }).apiBaseUrl,
    ).toBe('http://127.0.0.1:5600');
  });

  it('the development fixture calls the API directly, without cookies', () => {
    expect(
      clientSettingsFrom({
        PUBLIC_APP_ENV: 'development',
        SERVICE_VERSION: 'v',
        PUBLIC_AUTH_PROVIDER: 'fixture',
        PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
        STAFF_APP_ORIGIN: 'http://127.0.0.1:5600',
      }),
    ).toMatchObject({ apiBaseUrl: 'http://127.0.0.1:4310', sameOriginApi: false });
  });

  it('requires https for the API origin, except loopback http in development', () => {
    const input = {
      ...BASE,
      PUBLIC_AUTH_PROVIDER: 'stytch',
      STAFF_APP_ORIGIN: 'https://manage.example.test',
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
