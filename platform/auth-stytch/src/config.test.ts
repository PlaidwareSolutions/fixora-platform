import { ConfigError, SecretValue, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { stytchSection } from './config.js';
import * as entry from './index.js';

const RUNTIME = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};

const load = (extra: Record<string, string>) =>
  loadServerConfig({ source: { ...RUNTIME, ...extra }, sections: [stytchSection] }).config.stytch;

describe('stytchSection (FIX-HO-001, decisions D5 and D7)', () => {
  test('defaults AUTH_PROVIDER to unselected and leaves the Stytch keys optional', () => {
    expect(load({})).toEqual({
      AUTH_PROVIDER: 'unselected',
      STYTCH_PROJECT_ID: undefined,
      STYTCH_SECRET: undefined,
      STYTCH_ENV: undefined,
    });
  });

  test('reads the Stytch keys, the secret as a SecretValue', () => {
    const config = load({
      AUTH_PROVIDER: 'stytch',
      STYTCH_PROJECT_ID: 'fixture-project-0000',
      STYTCH_SECRET: 'fixture-stytch-secret-0000',
      STYTCH_ENV: 'live',
    });
    expect(config.AUTH_PROVIDER).toBe('stytch');
    expect(config.STYTCH_ENV).toBe('live');
    expect(config.STYTCH_SECRET).toBeInstanceOf(SecretValue);
  });

  test.each([
    ['AUTH_PROVIDER', 'auth0'],
    ['STYTCH_ENV', 'production'],
  ])('refuses %s outside its closed set', (key, value) => {
    expect(() => load({ [key]: value })).toThrow(ConfigError);
  });

  test('the entry exports the section, the settings reader and the two adapters only', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'AUTH_PROVIDERS',
      'STYTCH_API_ORIGINS',
      'STYTCH_DEFAULT_TIMEOUT_MS',
      'STYTCH_ENVIRONMENTS',
      'STYTCH_PROVIDER_NAME',
      'STYTCH_SESSIONS_AUTHENTICATE_URLS',
      'createStytchAuthenticationProvider',
      'createStytchServerSignInProvider',
      'stytchSection',
      'stytchSettingsFrom',
    ]);
  });
});
