import { defineSection, field, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { configSummaryFields } from './config-summary.js';
import { normalizeFields } from './normalize.js';

const NOT_A_REAL_SECRET = 'not-a-real-secret-value';

describe('configSummaryFields (the startup line of FIX-PLAT-001)', () => {
  test('reports where each key came from and never a value', () => {
    const database = defineSection('database', {
      DATABASE_URL: field.string({ owner: 'FIX-DATA-001' }).secret(),
      DATABASE_POOL_SIZE: field.integer({ min: 1 }).withDefault(10),
      DATABASE_SCHEMA_PREFIX: field.string().optional(),
    });
    const { summary } = loadServerConfig({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-worker',
        SERVICE_VERSION: 'v-test',
        DATABASE_URL: `postgres://app:${NOT_A_REAL_SECRET}@db/fixora`,
      },
      sections: [database],
    });
    const fields = configSummaryFields(summary);
    expect(fields.config_keys).toEqual([
      { section: 'runtime', key: 'APP_ENV', status: 'set', secret: false, owner: 'FIX-PLAT-001' },
      { section: 'runtime', key: 'NODE_ENV', status: 'set', secret: false, owner: 'FIX-PLAT-001' },
      {
        section: 'runtime',
        key: 'SERVICE_NAME',
        status: 'set',
        secret: false,
        owner: 'FIX-PLAT-001',
      },
      {
        section: 'runtime',
        key: 'SERVICE_VERSION',
        status: 'set',
        secret: false,
        owner: 'FIX-PLAT-001',
      },
      {
        section: 'database',
        key: 'DATABASE_URL',
        status: 'set',
        secret: true,
        owner: 'FIX-DATA-001',
      },
      { section: 'database', key: 'DATABASE_POOL_SIZE', status: 'default', secret: false },
      { section: 'database', key: 'DATABASE_SCHEMA_PREFIX', status: 'absent', secret: false },
    ]);
    const serialised = JSON.stringify(fields);
    for (const value of [NOT_A_REAL_SECRET, 'fixora-worker', 'v-test', 'development', '10']) {
      expect(serialised).not.toContain(value);
    }
    expect(Object.isFrozen(fields)).toBe(true);
    expect(Object.isFrozen(fields.config_keys)).toBe(true);
    expect(Object.isFrozen(fields.config_keys[0])).toBe(true);
  });

  test('survives the logger unchanged: the boolean secret flag is not a credential', () => {
    const { summary } = loadServerConfig({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'v-test',
      },
    });
    const fields = configSummaryFields(summary);
    expect(normalizeFields(fields)).toEqual(fields);
    expect(normalizeFields(fields).config_keys).toContainEqual({
      section: 'runtime',
      key: 'SERVICE_NAME',
      status: 'set',
      secret: false,
      owner: 'FIX-PLAT-001',
    });
  });
});
