import { describe, expect, it } from 'vitest';

import {
  REDIS_DATABASES,
  isolatedDatabaseUrl,
  isolatedIntegrationEnv,
  isolatedRedisUrl,
  packageNameAt,
  packageSlot,
} from './integration.js';

describe('per-package integration isolation', () => {
  it('derives a slot from the workspace package name', () => {
    expect(packageSlot('@fixora/domain-marketplace-fulfillment')).toBe(
      'domain_marketplace_fulfillment',
    );
    expect(packageSlot('@fixora/api')).toBe('api');
    expect(() => packageSlot('@fixora/')).toThrow(/no database slot/);
  });

  it('names the package database after the base database, keeping server, user and options', () => {
    expect(
      isolatedDatabaseUrl(
        'postgres://fixora@localhost:5432/fixora_test',
        '@fixora/domain-commerce',
      ),
    ).toBe('postgres://fixora@localhost:5432/fixora_test__domain_commerce');
    expect(
      isolatedDatabaseUrl(
        'postgresql://u:p@db:6543/fixora_test_lane?sslmode=disable',
        '@fixora/api',
      ),
    ).toBe('postgresql://u:p@db:6543/fixora_test_lane__api?sslmode=disable');
  });

  it('refuses a base name it cannot quote safely, a per-package name and an overlong name', () => {
    expect(() => isolatedDatabaseUrl('postgres://u@h/Fixora-Test', '@fixora/api')).toThrow(
      /lower-case/,
    );
    expect(() => isolatedDatabaseUrl('postgres://u@h/fixora_test__api', '@fixora/api')).toThrow(
      /already names a per-package database/,
    );
    expect(() => isolatedDatabaseUrl(`postgres://u@h/${'a'.repeat(60)}`, '@fixora/api-x')).toThrow(
      /longer than 63/,
    );
    expect(() => isolatedDatabaseUrl('not a url', '@fixora/api')).toThrow(/not a structurally/);
  });

  it('gives each Redis-using package a distinct, non-zero logical database', () => {
    const numbers = Object.values(REDIS_DATABASES);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(numbers.every((n) => Number.isInteger(n) && n > 0 && n < 16)).toBe(true);
    expect(isolatedRedisUrl('redis://localhost:6379/0', '@fixora/worker')).toBe(
      'redis://localhost:6379/4',
    );
    expect(() => isolatedRedisUrl('redis://localhost:6379/0', '@fixora/domain-commerce')).toThrow(
      /no logical Redis database/,
    );
  });

  it('isolates Redis only when asked, and leaves an unset variable unset', () => {
    const env = {
      DATABASE_URL: 'postgres://fixora@localhost:5432/fixora_test',
      REDIS_URL: 'redis://localhost:6379/0',
    };
    expect(isolatedIntegrationEnv('@fixora/api', { database: true, redis: true }, env)).toEqual({
      DATABASE_URL: 'postgres://fixora@localhost:5432/fixora_test__api',
    });
    expect(
      isolatedIntegrationEnv(
        '@fixora/api',
        { database: true, redis: true },
        { ...env, FIXORA_INTEGRATION_REDIS_ISOLATION: '1' },
      ),
    ).toEqual({
      DATABASE_URL: 'postgres://fixora@localhost:5432/fixora_test__api',
      REDIS_URL: 'redis://localhost:6379/3',
    });
    expect(
      isolatedIntegrationEnv('@fixora/platform-queues', { database: false, redis: true }, {}),
    ).toEqual({});
  });

  it('reads the package name beside the config file', () => {
    expect(packageNameAt(new URL('../vitest.config.ts', import.meta.url).href)).toBe(
      '@fixora/test-utils',
    );
  });
});
