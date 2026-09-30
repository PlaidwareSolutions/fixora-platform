import { ConfigError, SecretValue, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, expectTypeOf, test } from 'vitest';

import { type DatabaseConfig, databaseSection } from './config.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password-7f3a';
const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};

function load(url: string | undefined) {
  return loadServerConfig({
    source: url === undefined ? runtime : { ...runtime, DATABASE_URL: url },
    sections: [databaseSection],
  });
}

function findings(url: string | undefined): string[] {
  try {
    load(url);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.findings.map((f) => `${f.code} [${f.section}.${f.key}]: ${f.message}`);
    }
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('the database configuration section', () => {
  test('declares exactly DATABASE_URL: required, secret, no default, owned by FIX-DATA-001', () => {
    expect(databaseSection.name).toBe('database');
    expect(databaseSection.kind).toBe('server');
    expect(Object.keys(databaseSection.fields)).toEqual(['DATABASE_URL']);
    const { spec } = databaseSection.fields.DATABASE_URL;
    expect(spec.presence).toBe('required');
    expect(spec.secret).toBe(true);
    expect(spec.defaultValue).toBeUndefined();
    expect(spec.owner).toBe('FIX-DATA-001');
    expect(spec.expected).toBe('a postgres:// or postgresql:// connection URL');
  });

  test.each([
    `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`,
    `postgresql://fixora:${NOT_A_REAL_PASSWORD}@db.railway.internal:5432/railway`,
    'postgresql://fixora@127.0.0.1/fixora?sslmode=require&application_name=fixora-api',
    'POSTGRES://host/db',
    'postgresql:///fixora',
  ])('accepts a PostgreSQL URL verbatim as a secret: %s', (url) => {
    const { config } = load(url);
    expect(config.database.DATABASE_URL).toBeInstanceOf(SecretValue);
    expect(config.database.DATABASE_URL.reveal()).toBe(url);
    expectTypeOf(config.database).toEqualTypeOf<DatabaseConfig>();
    expectTypeOf(config.database.DATABASE_URL).toEqualTypeOf<SecretValue>();
  });

  test.each([
    ['http://fixora:x@localhost:5432/fixora', 'does not start with postgres:// or postgresql://'],
    ['mysql://localhost/fixora', 'does not start with postgres:// or postgresql://'],
    ['postgres:fixora', 'does not start with postgres:// or postgresql://'],
    ['localhost:5432/fixora', 'does not start with postgres:// or postgresql://'],
    ['postgresql://exa mple.com/db', 'is not a structurally valid URL'],
    ['   ', 'is empty or whitespace only'],
  ])('rejects %s through CONFIG_INVALID without echoing the value', (url, reason) => {
    expect(findings(url)).toEqual([
      `CONFIG_INVALID [database.DATABASE_URL]: ${reason}; expected a postgres:// or postgresql:// connection URL`,
    ]);
  });

  test('a missing DATABASE_URL is CONFIG_MISSING, reported with the other findings of the run', () => {
    expect(findings(undefined)).toEqual([
      'CONFIG_MISSING [database.DATABASE_URL]: required; expected a postgres:// or postgresql:// connection URL',
    ]);
    expect(findings('')).toEqual([
      'CONFIG_MISSING [database.DATABASE_URL]: required; expected a postgres:// or postgresql:// connection URL',
    ]);
  });

  test('neither a finding nor the loaded configuration ever exposes the URL or its credential', () => {
    const secretLike = `postgres://fixora:${NOT_A_REAL_PASSWORD}@localhost:5432/fixora`;
    for (const bad of [
      `http://fixora:${NOT_A_REAL_PASSWORD}@localhost/x`,
      `postgres://fixora:${NOT_A_REAL_PASSWORD}@exa mple.com/db`,
    ]) {
      const text = findings(bad).join('\n');
      expect(text).not.toContain(NOT_A_REAL_PASSWORD);
      expect(text).not.toContain('localhost');
    }
    const { config, summary } = load(secretLike);
    expect(JSON.stringify(config)).not.toContain(NOT_A_REAL_PASSWORD);
    expect(JSON.stringify(config)).toContain('[REDACTED]');
    expect(String(config.database.DATABASE_URL)).toBe('[REDACTED]');
    expect(JSON.stringify(summary)).not.toContain(NOT_A_REAL_PASSWORD);
    expect(summary.keys.find((key) => key.key === 'DATABASE_URL')).toMatchObject({
      section: 'database',
      status: 'set',
      secret: true,
      owner: 'FIX-DATA-001',
    });
  });
});
