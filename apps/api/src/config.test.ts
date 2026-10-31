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
  test('declares exactly three required integer settings owned by FIX-API-001, none defaulted, none secret', () => {
    expect(apiSection.name).toBe('api');
    expect(Object.keys(apiSection.fields)).toEqual([
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
    ]);
    for (const field of Object.values(apiSection.fields)) {
      expect(field.spec.kind).toBe('integer');
      expect(field.spec.presence).toBe('required');
      expect(field.spec.secret).toBe(false);
      expect(field.spec.defaultValue).toBeUndefined();
      expect(field.spec.owner).toBe('FIX-API-001');
    }
  });

  test('loads beside the runtime section and maps to the frozen server settings', () => {
    const { config } = loadServerConfig({ source: complete, sections: [apiSection] });
    const settings = apiSettingsFrom(config.api);
    expect(settings).toEqual({ port: 0, bodyLimitBytes: 1024, requestTimeoutMs: 100 });
    expect(Object.isFrozen(settings)).toBe(true);
    const bounds = loadServerConfig({
      source: { ...complete, PORT: '65535', API_BODY_LIMIT_BYTES: '1048576' },
      sections: [apiSection],
    });
    expect(bounds.config.api.PORT).toBe(65535);
  });

  test('refuses a missing, non-integer or out-of-range setting at start-up, naming the key', () => {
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
