import { describe, expect, it } from 'vitest';

import { type SettingsInput, clientSettingsFrom } from './settings';

const BASE: SettingsInput = {
  PUBLIC_APP_ENV: 'development',
  PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
  PUBLIC_AUTH_PROVIDER: 'fixture',
  SERVICE_VERSION: 'e2e',
};

describe('clientSettingsFrom', () => {
  it('FIX-TECH-010 D-6: takes an optional storage origin as an origin only, https outside loopback development', () => {
    expect(clientSettingsFrom(BASE).storageOrigin).toBeUndefined();
    expect(
      clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: '' }).storageOrigin,
    ).toBeUndefined();
    expect(
      clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: 'http://127.0.0.1:4312' }).storageOrigin,
    ).toBe('http://127.0.0.1:4312');
    expect(
      clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: 'http://localhost:4312/' })
        .storageOrigin,
    ).toBe('http://localhost:4312');
    const deployed: SettingsInput = {
      ...BASE,
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      PUBLIC_AUTH_PROVIDER: 'none',
    };
    expect(
      clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: 'https://s.example.test' })
        .storageOrigin,
    ).toBe('https://s.example.test');
    expect(() =>
      clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: 'http://s.example.test' }),
    ).toThrow(/PUBLIC_STORAGE_ORIGIN/);
    expect(() =>
      clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: 'http://127.0.0.1:4312' }),
    ).toThrow(/PUBLIC_STORAGE_ORIGIN/);
    expect(() => clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: 'not a url' })).toThrow(
      /PUBLIC_STORAGE_ORIGIN/,
    );
  });

  it('offers the label photo only when told to, and never outside development (FIX-TECH-023 D-1)', () => {
    expect(clientSettingsFrom(BASE).labelPhoto).toBe(false);
    expect(clientSettingsFrom({ ...BASE, PUBLIC_LABEL_PHOTO: 'off' }).labelPhoto).toBe(false);
    expect(clientSettingsFrom({ ...BASE, PUBLIC_LABEL_PHOTO: 'on' }).labelPhoto).toBe(true);
    for (const environment of ['staging', 'production'] as const) {
      const deployed: SettingsInput = {
        ...BASE,
        PUBLIC_APP_ENV: environment,
        PUBLIC_API_BASE_URL: 'https://api.example.test',
        PUBLIC_AUTH_PROVIDER: 'none',
      };
      expect(clientSettingsFrom(deployed).labelPhoto).toBe(false);
      expect(() => clientSettingsFrom({ ...deployed, PUBLIC_LABEL_PHOTO: 'on' })).toThrow(
        /PUBLIC_LABEL_PHOTO/,
      );
    }
  });

  it.each([
    ['a wildcard host', 'https://*.r2.dev'],
    ['CSP punctuation in the host', 'https://a;b.example.test'],
    ['a space-separated second source', 'https://a.example.test%20https://b.example.test'],
    ['an underscore', 'https://a_b.example.test'],
    ['a path', 'https://s.example.test/bucket'],
    ['a query', 'https://s.example.test?x=1'],
    ['an empty query', 'https://s.example.test?'],
    ['a fragment', 'https://s.example.test#x'],
    ['credentials', 'https://user:pass@s.example.test'],
    ['a loopback path in development', 'http://127.0.0.1:4312/upload'],
  ])('FIX-TECH-010 review m5: refuses %s (%s)', (_name, value) => {
    const deployed: SettingsInput = {
      ...BASE,
      PUBLIC_APP_ENV: value.startsWith('http://') ? 'development' : 'staging',
      PUBLIC_API_BASE_URL: value.startsWith('http://')
        ? BASE.PUBLIC_API_BASE_URL
        : 'https://api.example.test',
      PUBLIC_AUTH_PROVIDER: value.startsWith('http://') ? 'fixture' : 'none',
    };
    expect(() => clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: value })).toThrow(
      /PUBLIC_STORAGE_ORIGIN/,
    );
  });
});
