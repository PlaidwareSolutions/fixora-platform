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
      clientSettingsFrom({ ...BASE, PUBLIC_STORAGE_ORIGIN: 'http://127.0.0.1:4312/upload?x=1' })
        .storageOrigin,
    ).toBe('http://127.0.0.1:4312');
    const deployed: SettingsInput = {
      ...BASE,
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      PUBLIC_AUTH_PROVIDER: 'none',
    };
    expect(
      clientSettingsFrom({ ...deployed, PUBLIC_STORAGE_ORIGIN: 'https://s.example.test/bucket' })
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
});
