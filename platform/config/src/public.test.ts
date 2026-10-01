import { describe, expect, expectTypeOf, test } from 'vitest';

import * as serverEntry from './index.js';
import { ConfigError } from './error.js';
import { field } from './fields.js';
import * as publicEntry from './public.js';
import { type PublicConfig, loadPublicConfig } from './public-loader.js';
import { definePublicSection } from './section.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const SERVER_ONLY_EXPORTS = [
  'defineSection',
  'loadServerConfig',
  'runtimeSection',
  'SecretValue',
  'NODE_ENVIRONMENTS',
] as const;

describe('the public entry point', () => {
  test('exposes exactly the public contract and no server API (guardrail 1)', () => {
    expect(Object.keys(publicEntry).sort()).toEqual([
      'APP_ENVIRONMENTS',
      'CONFIG_CODES',
      'ConfigError',
      'ConfigField',
      'PUBLIC_PREFIX',
      'definePublicSection',
      'field',
      'formatFinding',
      'loadPublicConfig',
      'publicRuntimeSection',
    ]);
    for (const name of SERVER_ONLY_EXPORTS) {
      expect(publicEntry).not.toHaveProperty(name);
      expect(serverEntry).toHaveProperty(name);
    }
  });

  test('the server entry exposes the server contract', () => {
    expect(Object.keys(serverEntry).sort()).toEqual([
      'APP_ENVIRONMENTS',
      'CONFIG_CODES',
      'ConfigError',
      'ConfigField',
      'NODE_ENVIRONMENTS',
      'PUBLIC_PREFIX',
      'SecretValue',
      'defineSection',
      'field',
      'formatFinding',
      'loadServerConfig',
      'runtimeSection',
    ]);
  });
});

describe('loadPublicConfig', () => {
  const source = {
    PUBLIC_APP_ENV: 'development',
    APP_ENV: 'development',
    NODE_ENV: 'development',
    SERVICE_NAME: 'homeowner-web',
    SERVICE_VERSION: 'local',
    DATABASE_URL: `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`,
    AUTH_PROVIDER_SECRET: 'not-a-real-secret-7f6e5d',
  };

  test('always loads the public runtime section and nothing that is not public (AC-01)', () => {
    const { config, summary } = loadPublicConfig({ source });
    expect(config).toEqual({ runtime: { PUBLIC_APP_ENV: 'development' } });
    expect(Object.isFrozen(config)).toBe(true);
    expect(summary.keys).toEqual([
      {
        section: 'runtime',
        key: 'PUBLIC_APP_ENV',
        status: 'set',
        secret: false,
        owner: 'FIX-PLAT-001',
      },
    ]);
    const serialised = JSON.stringify(config);
    for (const serverKey of [
      'DATABASE_URL',
      'AUTH_PROVIDER_SECRET',
      '"SERVICE_NAME"',
      '"APP_ENV"',
    ]) {
      expect(serialised).not.toContain(serverKey);
    }
    expect(serialised).not.toContain('password');
    expect(serialised).not.toContain('7f6e5d');
    expectTypeOf(config.runtime.PUBLIC_APP_ENV).toEqualTypeOf<
      'development' | 'staging' | 'production'
    >();
  });

  test('fails fast when the public environment label is missing or unknown', () => {
    expect(() => loadPublicConfig({ source: {} })).toThrow(
      'CONFIG_MISSING [runtime.PUBLIC_APP_ENV]: required; expected one of development, staging, production (owner FIX-PLAT-001)',
    );
    expect(() => loadPublicConfig({ source: { PUBLIC_APP_ENV: 'local' } })).toThrow(ConfigError);
  });

  test('composes further public sections and types them', () => {
    const client = definePublicSection('client', {
      PUBLIC_API_BASE_URL: field.string(),
      PUBLIC_FEATURE_PREVIEW: field.boolean().withDefault(false),
    });
    const { config } = loadPublicConfig({
      source: { ...source, PUBLIC_API_BASE_URL: 'https://api.example.test' },
      sections: [client],
    });
    expect(config.client).toEqual({
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      PUBLIC_FEATURE_PREVIEW: false,
    });
    expectTypeOf(config.client.PUBLIC_FEATURE_PREVIEW).toEqualTypeOf<boolean>();
    expectTypeOf(config).toExtend<PublicConfig<[typeof client]>>();
  });
});
