import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { apiSection, apiSettingsFrom } from './config.js';

const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};
const complete = {
  ...runtime,
  PORT: '0',
  API_BODY_LIMIT_BYTES: '1024',
  API_REQUEST_TIMEOUT_MS: '100',
};

describe('the api configuration section', () => {
  test('declares three required integer settings and one defaulted log level, all owned by FIX-API-001, none secret', () => {
    expect(apiSection.name).toBe('api');
    expect(Object.keys(apiSection.fields)).toEqual([
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
      'API_LOG_LEVEL',
    ]);
    for (const key of ['PORT', 'API_BODY_LIMIT_BYTES', 'API_REQUEST_TIMEOUT_MS'] as const) {
      const spec = apiSection.fields[key].spec;
      expect(spec.kind).toBe('integer');
      expect(spec.presence).toBe('required');
      expect(spec.defaultValue).toBeUndefined();
    }
    const level = apiSection.fields.API_LOG_LEVEL.spec;
    expect([level.kind, level.presence, level.defaultValue]).toEqual(['enum', 'default', 'info']);
    for (const field of Object.values(apiSection.fields)) {
      expect(field.spec.secret).toBe(false);
      expect(field.spec.owner).toBe('FIX-API-001');
    }
  });

  test('loads beside the runtime section and maps to the frozen server settings, the log level defaulting to info', () => {
    const { config } = loadServerConfig({ source: complete, sections: [apiSection] });
    const settings = apiSettingsFrom(config.api);
    expect(settings).toEqual({
      port: 0,
      bodyLimitBytes: 1024,
      requestTimeoutMs: 100,
      logLevel: 'info',
    });
    expect(Object.isFrozen(settings)).toBe(true);
    const explicit = loadServerConfig({
      source: {
        ...complete,
        PORT: '65535',
        API_BODY_LIMIT_BYTES: '1048576',
        API_LOG_LEVEL: 'debug',
      },
      sections: [apiSection],
    });
    expect(explicit.config.api.PORT).toBe(65535);
    expect(apiSettingsFrom(explicit.config.api).logLevel).toBe('debug');
  });

  test('refuses a missing, non-integer, out-of-range or unknown-level setting at start-up, naming the key', () => {
    const withoutPort = Object.fromEntries(
      Object.entries(complete).filter(([key]) => key !== 'PORT'),
    );
    const bad: Record<string, Record<string, string>> = {
      PORT: withoutPort,
      'PORT above': { ...complete, PORT: '65536' },
      'PORT negative': { ...complete, PORT: '-1' },
      'PORT fraction': { ...complete, PORT: '80.5' },
      API_BODY_LIMIT_BYTES: { ...complete, API_BODY_LIMIT_BYTES: '1023' },
      API_REQUEST_TIMEOUT_MS: { ...complete, API_REQUEST_TIMEOUT_MS: '99' },
      API_LOG_LEVEL: { ...complete, API_LOG_LEVEL: 'verbose' },
    };
    for (const [label, source] of Object.entries(bad)) {
      const key = label.split(' ')[0] ?? label;
      let thrown: unknown;
      try {
        loadServerConfig({ source, sections: [apiSection] });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, label).toBeInstanceOf(ConfigError);
      expect(JSON.stringify((thrown as ConfigError).findings), label).toContain(key);
    }
  });
});
