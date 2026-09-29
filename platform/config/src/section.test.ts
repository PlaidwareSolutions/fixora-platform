import { describe, expect, test } from 'vitest';

import { ConfigError } from './error.js';
import { field } from './fields.js';
import { PUBLIC_PREFIX, definePublicSection, defineSection, isPublicKey } from './section.js';

function findings(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigError)
      return error.findings.map((finding) => `${finding.code}:${finding.key}`);
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('defineSection', () => {
  test('keeps the declared fields under the environment key and is frozen', () => {
    const database = defineSection('database', {
      DATABASE_URL: field.string().secret(),
      DATABASE_POOL_SIZE: field.integer({ min: 1 }).withDefault(10),
    });
    expect(database.kind).toBe('server');
    expect(database.name).toBe('database');
    expect(Object.keys(database.fields)).toEqual(['DATABASE_URL', 'DATABASE_POOL_SIZE']);
    expect(database.fields.DATABASE_URL.spec.secret).toBe(true);
    expect(Object.isFrozen(database)).toBe(true);
  });

  test('rejects a public-prefixed key at definition time', () => {
    expect(
      findings(() =>
        defineSection('mixed', {
          SERVER_ONLY: field.string(),
          // @ts-expect-error a server section never declares a PUBLIC_ key (compile-time guard)
          PUBLIC_LEAK: field.string(),
        }),
      ),
    ).toEqual(['CONFIG_SERVER_KEY_PUBLIC:PUBLIC_LEAK']);
  });
});

describe('definePublicSection', () => {
  test('accepts PUBLIC_ keys that are not secrets', () => {
    const client = definePublicSection('client', {
      PUBLIC_API_BASE_URL: field.string(),
      PUBLIC_FEATURE_PREVIEW: field.boolean().withDefault(false),
    });
    expect(client.kind).toBe('public');
    expect(Object.keys(client.fields)).toEqual(['PUBLIC_API_BASE_URL', 'PUBLIC_FEATURE_PREVIEW']);
    expect(Object.isFrozen(client)).toBe(true);
  });

  test('a server key cannot be declared public (AC-01)', () => {
    expect(
      findings(() =>
        definePublicSection('leak', {
          // @ts-expect-error a public section key must carry the PUBLIC_ prefix (compile-time guard)
          DATABASE_URL: field.string(),
          PUBLIC_OK: field.string(),
        }),
      ),
    ).toEqual(['CONFIG_PUBLIC_KEY_PREFIX:DATABASE_URL']);
  });

  test('a secret cannot be declared public even with the prefix (AC-01)', () => {
    expect(
      findings(() =>
        definePublicSection('leak', {
          // @ts-expect-error a public section never holds a secret field (compile-time guard)
          PUBLIC_SIGNING_KEY: field.string().secret(),
        }),
      ),
    ).toEqual(['CONFIG_PUBLIC_SECRET:PUBLIC_SIGNING_KEY']);
  });

  test('reports every problem of a definition at once', () => {
    expect(
      findings(() =>
        definePublicSection('leak', {
          // @ts-expect-error neither prefixed nor allowed to be secret (compile-time guard)
          PAYMENT_WEBHOOK_SECRET: field.string().secret(),
          // @ts-expect-error missing prefix (compile-time guard)
          API_KEY: field.string(),
        }),
      ),
    ).toEqual([
      'CONFIG_PUBLIC_KEY_PREFIX:PAYMENT_WEBHOOK_SECRET',
      'CONFIG_PUBLIC_SECRET:PAYMENT_WEBHOOK_SECRET',
      'CONFIG_PUBLIC_KEY_PREFIX:API_KEY',
    ]);
  });
});

describe('public prefix', () => {
  test('is PUBLIC_ and is matched exactly at the start of the key', () => {
    expect(PUBLIC_PREFIX).toBe('PUBLIC_');
    expect(isPublicKey('PUBLIC_APP_ENV')).toBe(true);
    expect(isPublicKey('NEXT_PUBLIC_APP_ENV')).toBe(false);
    expect(isPublicKey('PUBLICATION_KEY')).toBe(false);
    expect(isPublicKey('public_app_env')).toBe(false);
  });
});
