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
        STAFF_APP_ORIGIN: 'https://ops.example.test',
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
      STAFF_APP_ORIGIN: 'https://ops.example.test',
    });
    expect(settings).toEqual({
      appEnv: 'staging',
      configured: true,
      apiBaseUrl: 'https://ops.example.test',
      sameOriginApi: true,
      authProvider: 'stytch',
      client: { app: 'operations-web', version: 'abc123', buildId: 'abc123' },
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
      'http://ops.example.test',
      'https://ops.example.test/ops',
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
      STAFF_APP_ORIGIN: 'https://ops.example.test',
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
    STAFF_APP_ORIGIN: 'https://ops.example.test',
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

describe('the contractor app origin (FIX-OPSW-007 Part 2)', () => {
  const withOrigin = (value: string | undefined, appEnv: 'staging' | 'development' = 'staging') =>
    clientSettingsFrom({
      PUBLIC_APP_ENV: appEnv,
      SERVICE_VERSION: 'v',
      PUBLIC_AUTH_PROVIDER: 'stytch',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      STAFF_APP_ORIGIN: 'https://ops.example.test',
      PUBLIC_CONTRACTOR_APP_ORIGIN: value,
    }).contractorAppOrigin;

  it('is an https origin, or http on this machine in development', () => {
    expect(withOrigin('https://contractor.example.test')).toBe('https://contractor.example.test');
    expect(withOrigin('http://localhost:3002', 'development')).toBe('http://localhost:3002');
  });

  it('anything else is as if it were not set: the app starts and names no address', () => {
    for (const value of [
      undefined,
      '',
      'contractor.example.test',
      'http://contractor.example.test',
      'http://localhost:3002',
      'https://contractor.example.test/',
      'https://contractor.example.test/path',
      'https://contractor.example.test?x=1',
      'https://contractor.example.test#x',
      'https://user:pw@contractor.example.test',
      'https://*.example.test',
      'javascript:alert(1)',
    ]) {
      expect(withOrigin(value), String(value)).toBeUndefined();
    }
  });
});
