import { describe, expect, expectTypeOf, test } from 'vitest';

import { ConfigError } from './error.js';
import { field } from './fields.js';
import { SecretValue } from './secret.js';
import { defineSection } from './section.js';
import { type ServerConfig, loadServerConfig } from './server.js';

const runtime = {
  APP_ENV: 'staging',
  NODE_ENV: 'production',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: '2026.09.29-abc1234',
};

describe('loadServerConfig', () => {
  test('always loads the runtime section', () => {
    const { config, summary } = loadServerConfig({ source: runtime });
    expect(config).toEqual({ runtime });
    expect(Object.isFrozen(config)).toBe(true);
    expect(summary.keys.map((key) => key.key)).toEqual([
      'APP_ENV',
      'NODE_ENV',
      'SERVICE_NAME',
      'SERVICE_VERSION',
    ]);
    expectTypeOf(config.runtime.APP_ENV).toEqualTypeOf<'development' | 'staging' | 'production'>();
    expectTypeOf(config.runtime.NODE_ENV).toEqualTypeOf<'development' | 'test' | 'production'>();
    expectTypeOf(config.runtime.SERVICE_NAME).toEqualTypeOf<string>();
    expectTypeOf(config.runtime.SERVICE_VERSION).toEqualTypeOf<string>();
  });

  test('a process that does not know what it is does not start (AC-01)', () => {
    const error = (() => {
      try {
        loadServerConfig({ source: {} });
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect(
      (error as ConfigError).findings.map((finding) => `${finding.code}:${finding.key}`),
    ).toEqual([
      'CONFIG_MISSING:APP_ENV',
      'CONFIG_MISSING:NODE_ENV',
      'CONFIG_MISSING:SERVICE_NAME',
      'CONFIG_MISSING:SERVICE_VERSION',
    ]);
  });

  test('rejects an unknown environment and a whitespace service name', () => {
    expect(() =>
      loadServerConfig({
        source: { ...runtime, APP_ENV: 'prod', SERVICE_NAME: '   ' },
      }),
    ).toThrow(
      /CONFIG_INVALID \[runtime\.APP_ENV\]: is not an allowed value; expected one of development, staging, production \(owner FIX-PLAT-001\)\n {2}CONFIG_INVALID \[runtime\.SERVICE_NAME\]: is empty or whitespace only; expected non-empty text \(owner FIX-PLAT-001\)/,
    );
  });

  test('composes sections from later requirements and types them', () => {
    const database = defineSection('database', {
      DATABASE_URL: field.string().secret(),
      DATABASE_POOL_SIZE: field.integer({ min: 1 }).withDefault(10),
    });
    const { config } = loadServerConfig({
      source: { ...runtime, DATABASE_URL: 'postgres://example' },
      sections: [database],
    });
    expect(config.runtime.SERVICE_NAME).toBe('fixora-api');
    expect(config.database.DATABASE_URL).toBeInstanceOf(SecretValue);
    expect(config.database.DATABASE_URL.reveal()).toBe('postgres://example');
    expect(config.database.DATABASE_POOL_SIZE).toBe(10);
    expectTypeOf(config.database.DATABASE_URL).toEqualTypeOf<SecretValue>();
    expectTypeOf(config.database.DATABASE_POOL_SIZE).toEqualTypeOf<number>();
    expectTypeOf(config).toExtend<ServerConfig<[typeof database]>>();
    expect(JSON.stringify(config)).not.toContain('postgres://example');
  });

  test('a composed section may not be called runtime', () => {
    const twin = defineSection('runtime', { OTHER: field.string() });
    expect(() => loadServerConfig({ source: runtime, sections: [twin] })).toThrow(
      'CONFIG_DUPLICATE_SECTION [runtime.*]',
    );
  });

  test('a composed section may not redeclare a runtime key', () => {
    const clash = defineSection('identity', { SERVICE_NAME: field.string() });
    expect(() => loadServerConfig({ source: runtime, sections: [clash] })).toThrow(
      'CONFIG_DUPLICATE_KEY [identity.SERVICE_NAME]: key is already declared by section runtime',
    );
  });
});
