import { describe, expect, it } from 'vitest';

import { clientSettingsFrom } from './settings';

const BASE = {
  PUBLIC_APP_ENV: 'development' as const,
  PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
  PUBLIC_AUTH_PROVIDER: 'fixture' as const,
  SERVICE_VERSION: '1.0.0',
};

describe('clientSettingsFrom (AC-13)', () => {
  it('accepts the fixture adapter and a loopback http API in development only', () => {
    expect(clientSettingsFrom(BASE)).toMatchObject({
      authProvider: 'fixture',
      apiBaseUrl: 'http://127.0.0.1:4310',
    });
    expect(() =>
      clientSettingsFrom({
        ...BASE,
        PUBLIC_APP_ENV: 'staging',
        PUBLIC_API_BASE_URL: 'https://api.example.test',
      }),
    ).toThrow(/fixture/);
    expect(() =>
      clientSettingsFrom({ ...BASE, PUBLIC_APP_ENV: 'production', PUBLIC_AUTH_PROVIDER: 'none' }),
    ).toThrow(/https/);
  });

  it('requires the public token for the identity provider and passes it on', () => {
    const provider = {
      ...BASE,
      PUBLIC_APP_ENV: 'staging' as const,
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      PUBLIC_AUTH_PROVIDER: 'stytch' as const,
    };
    expect(() => clientSettingsFrom(provider)).toThrow(/PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN/);
    expect(
      clientSettingsFrom({
        ...provider,
        PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: 'public-token-test-abc',
      }).providerPublicToken,
    ).toBe('public-token-test-abc');
  });

  it('names the client for the API headers and never passes an unsafe version through', () => {
    expect(clientSettingsFrom(BASE).client).toEqual({
      app: 'contractor-web',
      version: '1.0.0',
      buildId: '1.0.0',
    });
    expect(clientSettingsFrom({ ...BASE, SERVICE_VERSION: 'bad value\n' }).client.version).toBe(
      'unknown',
    );
  });

  it('passes the session length on only when one is set, and never invents one (OD-CON-001-01)', () => {
    expect(clientSettingsFrom(BASE).sessionMinutes).toBeUndefined();
    expect(clientSettingsFrom({ ...BASE, PUBLIC_SESSION_MINUTES: 90 }).sessionMinutes).toBe(90);
  });

  it('passes the technician app origin on only when valid (Invitation acceptance D7)', () => {
    expect(clientSettingsFrom(BASE).technicianAppOrigin).toBeUndefined();
    expect(
      clientSettingsFrom({ ...BASE, PUBLIC_TECHNICIAN_APP_ORIGIN: 'http://127.0.0.1:3103/x' })
        .technicianAppOrigin,
    ).toBe('http://127.0.0.1:3103');
    expect(() =>
      clientSettingsFrom({ ...BASE, PUBLIC_TECHNICIAN_APP_ORIGIN: 'not a url' }),
    ).toThrow(/absolute URL/);
    expect(() =>
      clientSettingsFrom({
        ...BASE,
        PUBLIC_APP_ENV: 'staging',
        PUBLIC_AUTH_PROVIDER: 'none',
        PUBLIC_API_BASE_URL: 'https://api.example.test',
        PUBLIC_TECHNICIAN_APP_ORIGIN: 'http://technician.example.test',
      }),
    ).toThrow(/https/);
  });

  it('takes an optional storage origin as an origin only, https outside loopback development (FIX-CON-005)', () => {
    expect(clientSettingsFrom(BASE).storageOrigin).toBeUndefined();
    expect(
      clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: 'http://127.0.0.1:4312/upload?x=1' })
        .storageOrigin,
    ).toBe('http://127.0.0.1:4312');
    const deployed = {
      ...BASE,
      PUBLIC_APP_ENV: 'staging' as const,
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      PUBLIC_AUTH_PROVIDER: 'none' as const,
    };
    expect(
      clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: 'https://s.example.test/bucket' })
        .storageOrigin,
    ).toBe('https://s.example.test');
    expect(() =>
      clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: 'http://s.example.test' }),
    ).toThrow(/PUBLIC_STORAGE_ORIGIN/);
    expect(() => clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: 'not a url' })).toThrow(
      /PUBLIC_STORAGE_ORIGIN/,
    );
  });
});
