import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { accountErasureDecisionsFrom, accountErasureSection } from './account-erasure-config.js';

/** FIX-PROD-005: Trust & Risk's half of an account erasure, off unless set, refused in production. */
const BASE = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};
const load = (source: Record<string, string> = {}) =>
  loadServerConfig({ source: { ...BASE, ...source }, sections: [accountErasureSection] }).config
    .account_erasure;

describe('ACCOUNT_ERASURE_DECISIONS_ENABLED', () => {
  test('absent and false are off in every environment', () => {
    for (const environment of ['development', 'staging', 'production'] as const) {
      expect(accountErasureDecisionsFrom(load(), environment)).toBe(false);
      expect(
        accountErasureDecisionsFrom(
          load({ ACCOUNT_ERASURE_DECISIONS_ENABLED: 'false' }),
          environment,
        ),
      ).toBe(false);
    }
  });

  test('true turns it on in development and staging', () => {
    const on = load({ ACCOUNT_ERASURE_DECISIONS_ENABLED: 'true' });
    expect(accountErasureDecisionsFrom(on, 'development')).toBe(true);
    expect(accountErasureDecisionsFrom(on, 'staging')).toBe(true);
  });

  test('true in production is a configuration error naming the key, never a silent start', () => {
    let error: unknown;
    try {
      accountErasureDecisionsFrom({ ACCOUNT_ERASURE_DECISIONS_ENABLED: true }, 'production');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((f) => [f.section, f.key, f.code])).toEqual([
      ['account_erasure', 'ACCOUNT_ERASURE_DECISIONS_ENABLED', 'CONFIG_INVALID'],
    ]);
  });

  test('anything but true or false is refused', () => {
    expect(() => load({ ACCOUNT_ERASURE_DECISIONS_ENABLED: 'yes' })).toThrow(ConfigError);
  });
});
