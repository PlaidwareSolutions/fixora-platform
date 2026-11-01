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
  API_HEALTH_CHECK_TIMEOUT_MS: '50',
};

describe('the api configuration section', () => {
  test('declares three required integer settings and one defaulted log level owned by FIX-API-001, and three optional stream settings owned by FIX-API-006, none secret', () => {
    expect(apiSection.name).toBe('api');
    expect(Object.keys(apiSection.fields)).toEqual([
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
      'API_HEALTH_CHECK_TIMEOUT_MS',
      'API_SSE_HEARTBEAT_MS',
      'API_SSE_MAX_LIFETIME_MS',
      'API_SSE_MAX_STREAMS',
      'API_LOG_LEVEL',
    ]);
    for (const key of [
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
      'API_HEALTH_CHECK_TIMEOUT_MS',
    ] as const) {
      const spec = apiSection.fields[key].spec;
      expect(spec.kind).toBe('integer');
      expect(spec.presence).toBe('required');
      expect(spec.defaultValue).toBeUndefined();
    }
    const level = apiSection.fields.API_LOG_LEVEL.spec;
    expect([level.kind, level.presence, level.defaultValue]).toEqual(['enum', 'default', 'info']);
    for (const key of [
      'API_SSE_HEARTBEAT_MS',
      'API_SSE_MAX_LIFETIME_MS',
      'API_SSE_MAX_STREAMS',
    ] as const) {
      const spec = apiSection.fields[key].spec;
      expect([spec.kind, spec.presence, spec.defaultValue, spec.owner]).toEqual([
        'integer',
        'optional',
        undefined,
        'FIX-API-006',
      ]);
    }
    for (const [key, field] of Object.entries(apiSection.fields)) {
      expect(field.spec.secret).toBe(false);
      if (!key.startsWith('API_SSE_') && key !== 'API_HEALTH_CHECK_TIMEOUT_MS')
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
      healthCheckTimeoutMs: 50,
      stream: undefined,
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

  test('the stream settings are set together or not at all, the heartbeat shorter than the lifetime (FIX-API-006 D9)', () => {
    const load = (extra: Record<string, string>) =>
      apiSettingsFrom(
        loadServerConfig({ source: { ...complete, ...extra }, sections: [apiSection] }).config.api,
      );
    expect(
      load({
        API_SSE_HEARTBEAT_MS: '15000',
        API_SSE_MAX_LIFETIME_MS: '600000',
        API_SSE_MAX_STREAMS: '100',
      }).stream,
    ).toEqual({ heartbeatMs: 15000, maxLifetimeMs: 600000, maxStreams: 100 });
    expect(() => load({ API_SSE_HEARTBEAT_MS: '15000' })).toThrow(/together/);
    expect(() =>
      load({
        API_SSE_HEARTBEAT_MS: '60000',
        API_SSE_MAX_LIFETIME_MS: '30000',
        API_SSE_MAX_STREAMS: '1',
      }),
    ).toThrow(/shorter/);
    expect(() =>
      load({
        API_SSE_HEARTBEAT_MS: '999',
        API_SSE_MAX_LIFETIME_MS: '600000',
        API_SSE_MAX_STREAMS: '1',
      }),
    ).toThrow(ConfigError);
  });

  test('the readiness bound must be shorter than the request deadline (FIX-OBS-001 D4)', () => {
    expect(() =>
      apiSettingsFrom(
        loadServerConfig({
          source: { ...complete, API_HEALTH_CHECK_TIMEOUT_MS: '100' },
          sections: [apiSection],
        }).config.api,
      ),
    ).toThrow(/shorter than API_REQUEST_TIMEOUT_MS/);
  });
});
