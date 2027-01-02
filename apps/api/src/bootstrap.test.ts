import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  DATABASE_MIGRATION_PENDING,
  type Database,
  type createDatabase,
} from '@fixora/platform-database';
import { EventContractsError, findRepositoryRoot } from '@fixora/platform-events';
import { createMemorySink } from '@fixora/platform-observability';
import type { ListableObjectStore } from '@fixora/platform-storage';
import { describe, expect, test } from 'vitest';

import { startApi } from './bootstrap.js';
import { POLICY_DEFINITIONS } from './policy-definitions.js';

/**
 * A fake database handle whose migration gate refuses, as the real one does against a ledger
 * behind the build (FIX-DEP-007 D4): the calls are recorded, nothing connects.
 */
function refusingDatabase() {
  const calls: string[] = [];
  const gateOptions: unknown[] = [];
  const database = {
    assertSchemas: () => {
      calls.push('assertSchemas');
      return Promise.resolve();
    },
    awaitMigrations: (options: unknown) => {
      calls.push('awaitMigrations');
      gateOptions.push(options);
      return Promise.reject(
        new AppError(DATABASE_MIGRATION_PENDING, { details: { pending_versions: ['0005'] } }),
      );
    },
    ping: () => {
      calls.push('ping');
      return Promise.resolve();
    },
    transaction: () => {
      calls.push('transaction');
      return Promise.reject(new Error('the fake database runs no transaction'));
    },
    close: () => {
      calls.push('close');
      return Promise.resolve();
    },
  } as unknown as Database;
  return { database, calls, gateOptions, create: (() => database) as typeof createDatabase };
}

describe('startApi', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-api',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
      PORT: '0',
      API_CORS_ALLOWED_ORIGINS: 'none',
      // API_BODY_LIMIT_BYTES and API_REQUEST_TIMEOUT_MS are missing
    };
    const error = await startApi({ source, signal: controller.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('API_BODY_LIMIT_BYTES');
    expect(text).toContain('API_REQUEST_TIMEOUT_MS');
    expect(text).not.toContain('fixture-secret');
  });

  test.each([
    ['answering', 'production', true, 'INTEGRATION_SCRIPTED_PARTNER'],
    ['down', 'production', true, 'INTEGRATION_SCRIPTED_PARTNER'],
    ['on', 'staging', true, 'INTEGRATION_SCRIPTED_PARTNER'],
    ['answering', 'staging', false, 'INTEGRATION_SECRET_TEST_RECEIVER'],
  ])(
    'FIX-VS-012 Part 2b: the scripted partner %s in %s (secret set: %s) is refused before anything opens',
    async (mode, environment, secret, key) => {
      let created = 0;
      const base = {
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'test',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
          ':',
        ), // assembled so no credential URL is in the source
        PORT: '0',
        API_BODY_LIMIT_BYTES: '65536',
        API_REQUEST_TIMEOUT_MS: '5000',
        API_HEALTH_CHECK_TIMEOUT_MS: '2000',
        API_CORS_ALLOWED_ORIGINS: 'none',
      };
      const error = await startApi({
        source: {
          ...base,
          APP_ENV: environment,
          INTEGRATION_SCRIPTED_PARTNER: mode,
          ...(secret
            ? { INTEGRATION_SECRET_TEST_RECEIVER: 'vs012-receiver-secret-0123456789abcdef-0123' }
            : {}),
        },
        signal: new AbortController().signal,
        createDatabase: () => {
          created += 1;
          throw new Error('not reached');
        },
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([key]);
      expect(JSON.stringify((error as ConfigError).findings)).not.toContain('vs012-receiver');
      expect(created).toBe(0);
    },
  );

  test.each([
    ['production', '00000000-0000-4000-8000-00000000d211'],
    ['production', 'off'],
    ['staging', 'everybody'],
  ])(
    'FIX-VS-010 plan section 12: in %s the delivery drill for "%s" is refused before anything opens, naming the key and never the value',
    async (environment, recipient) => {
      let created = 0;
      const error = await startApi({
        source: {
          APP_ENV: environment,
          NODE_ENV: 'test',
          SERVICE_NAME: 'fixora-api',
          SERVICE_VERSION: 'test',
          DATABASE_URL: [
            'postgres://fixture-user',
            'fixture-secret@localhost:5432/fixture_db',
          ].join(':'), // assembled so no credential URL is in the source
          PORT: '0',
          API_BODY_LIMIT_BYTES: '65536',
          API_REQUEST_TIMEOUT_MS: '5000',
          API_HEALTH_CHECK_TIMEOUT_MS: '2000',
          API_CORS_ALLOWED_ORIGINS: 'none',
          ENGAGEMENT_DELIVERY_DRILL_RECIPIENT: recipient,
        },
        signal: new AbortController().signal,
        createDatabase: () => {
          created += 1;
          throw new Error('not reached');
        },
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings).toEqual([
        {
          code: 'CONFIG_INVALID',
          section: 'api',
          key: 'ENGAGEMENT_DELIVERY_DRILL_RECIPIENT',
          message: 'must be empty, or in Development or Staging one user id (a uuid)',
          owner: 'FIX-VS-010',
        },
      ]);
      expect(created).toBe(0);
    },
  );

  test('FIX-HO-001 D5: an AUTH_PROVIDER outside the closed set is refused before opening anything', async () => {
    let created = 0;
    const error = await startApi({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'test',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        PORT: '0',
        API_BODY_LIMIT_BYTES: '65536',
        API_REQUEST_TIMEOUT_MS: '5000',
        API_HEALTH_CHECK_TIMEOUT_MS: '2000',
        API_CORS_ALLOWED_ORIGINS: 'none',
        AUTH_PROVIDER: 'fixture-vendor',
      },
      signal: new AbortController().signal,
      createDatabase: () => {
        created += 1;
        throw new Error('not reached');
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([
      'AUTH_PROVIDER',
    ]);
    expect(created).toBe(0);
  });

  describe('FIX-VS-002 Part 2: the Diagnosis object store is composed only from a full storage section', () => {
    const baseSource = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-api',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
      PORT: '0',
      API_BODY_LIMIT_BYTES: '65536',
      API_REQUEST_TIMEOUT_MS: '5000',
      API_HEALTH_CHECK_TIMEOUT_MS: '2000',
      API_CORS_ALLOWED_ORIGINS: 'none',
    };
    const storage = {
      R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      R2_BUCKET: 'fixora-development-private',
      R2_ACCESS_KEY: 'fixture-access-key-value',
      R2_SECRET_KEY: 'fixture-secret-key-value',
      STORAGE_SIGNED_URL_TTL_SECONDS: '900',
    };
    const run = async (extra: Record<string, string>) => {
      const fake = refusingDatabase();
      const created: { bucket: string; ttl: number; account: string }[] = [];
      const error = await startApi({
        source: { ...baseSource, ...extra },
        signal: new AbortController().signal,
        createDatabase: fake.create,
        createObjectStore: (options) => {
          created.push({
            bucket: options.settings.bucket,
            ttl: options.settings.signedUrlTtlSeconds,
            account: options.settings.accountId,
          });
          return { bucket: options.settings.bucket } as ListableObjectStore;
        },
      }).catch((e: unknown) => e);
      return { error, created, fake };
    };

    test('present: all five keys create the store from the settings, before the database gate', async () => {
      const { error, created, fake } = await run(storage);
      expect(created).toEqual([
        { bucket: storage.R2_BUCKET, ttl: 900, account: storage.R2_ACCOUNT_ID },
      ]);
      // the process went on to the migration gate (this fake refuses it): the store is not a start-up failure
      expect(error).toBeInstanceOf(AppError);
      expect(fake.calls).toContain('awaitMigrations');
    });

    test('absent: no storage key creates no store and nothing else changes (the refusal stays)', async () => {
      const { error, created, fake } = await run({});
      expect(created).toEqual([]);
      expect(error).toBeInstanceOf(AppError);
      expect(fake.calls).toContain('awaitMigrations');
    });

    test('malformed or partial: refused before anything opens, naming keys and never values', async () => {
      const partial = Object.fromEntries(
        Object.entries(storage).filter(([key]) => key !== 'R2_SECRET_KEY'),
      );
      for (const [extra, keys] of [
        [{ ...storage, R2_BUCKET: 'Bad_Bucket' }, ['R2_BUCKET']],
        [
          { ...storage, STORAGE_SIGNED_URL_TTL_SECONDS: 'fifteen' },
          ['STORAGE_SIGNED_URL_TTL_SECONDS'],
        ],
        [partial, ['R2_SECRET_KEY']],
      ] as const) {
        const { error, created, fake } = await run(extra);
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).findings.map((f) => f.key)).toEqual(keys);
        const text = JSON.stringify((error as ConfigError).findings) + (error as Error).message;
        for (const value of ['Bad_Bucket', 'fifteen', 'fixture-access-key-value']) {
          expect(text).not.toContain(value);
        }
        expect(created).toEqual([]);
        expect(fake.calls).toEqual([]);
      }
    });
  });

  test('FIX-DIAG-013: label reading is off by default; with a provider named, half a configuration stops the start', async () => {
    const key = 'test-key-not-real-0000';
    const on = {
      LABEL_READING_PROVIDER: 'anthropic',
      LABEL_READING_PROVIDER_API_KEY: key,
      LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: '20000000',
      LABEL_READING_RATE_LIMIT: '7',
      LABEL_READING_RATE_WINDOW_MS: '60000',
      REDIS_URL: 'redis://127.0.0.1:1/0',
    };
    const run = async (extra: Record<string, string>) => {
      const fake = refusingDatabase();
      const error = await startApi({
        source: {
          APP_ENV: 'development',
          NODE_ENV: 'test',
          SERVICE_NAME: 'fixora-api',
          SERVICE_VERSION: 'test',
          DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
            ':',
          ),
          PORT: '0',
          API_BODY_LIMIT_BYTES: '65536',
          API_REQUEST_TIMEOUT_MS: '10000',
          API_HEALTH_CHECK_TIMEOUT_MS: '2000',
          API_CORS_ALLOWED_ORIGINS: 'none',
          ...extra,
        },
        signal: new AbortController().signal,
        sink: createMemorySink(),
        createDatabase: fake.create,
        labelReaderFetch: () => Promise.reject(new Error('no call is expected')),
      }).catch((e: unknown) => e);
      const keys = error instanceof ConfigError ? error.findings.map((f) => f.key).sort() : [];
      if (error instanceof ConfigError) expect(JSON.stringify(error.findings)).not.toContain(key);
      return { keys, opened: fake.calls.length > 0 };
    };
    // off, and whole: both go on to the migration gate, which this fake refuses
    expect(await run({})).toEqual({ keys: [], opened: true });
    expect(await run(on)).toEqual({ keys: [], opened: true });
    for (const missing of Object.keys(on).filter((name) => name !== 'LABEL_READING_PROVIDER')) {
      expect(await run({ ...on, [missing]: '' }), missing).toEqual({
        keys: [missing],
        opened: false,
      });
    }
    // no customer photo reaches a provider in production before its signed terms (OD-W2-09)
    // and none is read there on a day's limit nobody decided
    expect(await run({ ...on, APP_ENV: 'production' })).toEqual({
      keys: [
        'LABEL_READING_DAILY_LIMIT',
        'LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD',
        'LABEL_READING_HOME_DAILY_LIMIT',
        'LABEL_READING_PERSON_DAILY_LIMIT',
        'LABEL_READING_PROVIDER',
      ],
      opened: false,
    });
  });

  test('FIX-RISK-002 D7: the declared policies are the two code policies, and an invalid entry is refused before anything opens', async () => {
    // FIX-DIAG-002 D-8: the submit-time safety check; FIX-RISK-013 D-2: the technician compliance policy
    expect(POLICY_DEFINITIONS.map((entry) => (entry.definition as { name: string }).name)).toEqual([
      'diagnosis.safety-check',
      // FIX-DIAG-008: the veto window of the deletion protocol (structure only; no version)
      'trust-risk.deletion-veto-window',
      'trust-risk.technician-compliance',
      // FIX-RISK-007 D-2: the incident reason list (structure only; no version)
      'trust-risk.incident-reasons',
      // FIX-RISK-008 D-3: the complaint category list (structure only; no version)
      'trust-risk.complaint-categories',
      // FIX-RISK-009 D-3: the claim outcome list (structure only; no version)
      'trust-risk.claim-outcomes',
    ]);
    expect(Object.isFrozen(POLICY_DEFINITIONS)).toBe(true);
    const fake = refusingDatabase();
    let created = 0;
    const error = await startApi({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'test',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        PORT: '0',
        API_BODY_LIMIT_BYTES: '65536',
        API_REQUEST_TIMEOUT_MS: '5000',
        API_HEALTH_CHECK_TIMEOUT_MS: '2000',
        API_CORS_ALLOWED_ORIGINS: 'none',
      },
      signal: new AbortController().signal,
      createDatabase: (...args) => {
        created += 1;
        return fake.create(...args);
      },
      policyDefinitions: [{ definition: { name: 'fixture.not-declared' }, contextSchema: {} }],
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toBe(
      'createDeclaredPolicies: entry 1 definition must be declared with definePolicy',
    );
    expect(created).toBe(0);
    expect(fake.calls).toEqual([]);
  });

  test('FIX-HOME-004 D6: a checkout without valid event contracts is refused before anything opens (fail closed)', async () => {
    // a root with no contracts at all, and a root whose registry breaks its schema
    const empty = mkdtempSync(join(tmpdir(), 'fixora-api-no-contracts-'));
    const broken = mkdtempSync(join(tmpdir(), 'fixora-api-broken-contracts-'));
    const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
    if (root === undefined) throw new Error('the repository root was not found');
    cpSync(join(root, 'contracts/events'), join(broken, 'contracts/events'), { recursive: true });
    writeFileSync(join(broken, 'contracts/events/registry.json'), '{ "events": "none" }');
    try {
      for (const repositoryRoot of [empty, broken]) {
        const fake = refusingDatabase();
        const sink = createMemorySink();
        let created = 0;
        let listening = false;
        const error = await startApi({
          source: {
            APP_ENV: 'development',
            NODE_ENV: 'test',
            SERVICE_NAME: 'fixora-api',
            SERVICE_VERSION: 'test',
            DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
              ':',
            ),
            PORT: '0',
            API_BODY_LIMIT_BYTES: '65536',
            API_REQUEST_TIMEOUT_MS: '5000',
            API_HEALTH_CHECK_TIMEOUT_MS: '2000',
            API_CORS_ALLOWED_ORIGINS: 'none',
          },
          signal: new AbortController().signal,
          sink,
          repositoryRoot,
          createDatabase: (...args) => {
            created += 1;
            return fake.create(...args);
          },
          onListening: () => {
            listening = true;
          },
        }).catch((e: unknown) => e);
        expect(error, repositoryRoot).toBeInstanceOf(Error);
        if (repositoryRoot === broken) expect(error).toBeInstanceOf(EventContractsError);
        expect(created).toBe(0);
        expect(fake.calls).toEqual([]);
        expect(listening).toBe(false);
        expect(sink.records.map((r) => r.message)).not.toContain('fixora-api started: listening');
      }
    } finally {
      rmSync(empty, { recursive: true, force: true });
      rmSync(broken, { recursive: true, force: true });
    }
  });

  test('violation (FIX-DEP-007 D4): a refusing migration gate, with no wait, fails the start before listening, logged with the identity', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const fake = refusingDatabase();
    let listening = false;
    const error = await startApi({
      source: {
        APP_ENV: 'staging',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'abc1234',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        PORT: '0',
        API_BODY_LIMIT_BYTES: '65536',
        API_REQUEST_TIMEOUT_MS: '5000',
        API_HEALTH_CHECK_TIMEOUT_MS: '2000',
        API_CORS_ALLOWED_ORIGINS: 'none',
      },
      signal: controller.signal,
      sink,
      createDatabase: fake.create,
      onListening: () => {
        listening = true;
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('DATABASE_MIGRATION_PENDING');
    expect(listening).toBe(false);
    expect(fake.calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
    expect(fake.gateOptions).toEqual([{ waitMs: 0, refuseAhead: false }]);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-api started: listening');
    expect(messages).not.toContain('fixora-api stopped');
    expect(sink.records.find((r) => r.message === 'fixora-api failed to start')).toMatchObject({
      level: 'error',
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-api',
      environment: 'staging',
      service_version: 'abc1234',
    });
    expect(JSON.stringify(sink.records)).not.toContain('fixture-secret');
  });
});

describe('FIX-ID-006 Part C activation: the privacy export is composed only with the store and its four keys', () => {
  const baseSource = {
    APP_ENV: 'development',
    NODE_ENV: 'test',
    SERVICE_NAME: 'fixora-api',
    SERVICE_VERSION: 'test',
    DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
    PORT: '0',
    API_BODY_LIMIT_BYTES: '65536',
    API_REQUEST_TIMEOUT_MS: '5000',
    API_HEALTH_CHECK_TIMEOUT_MS: '2000',
    API_CORS_ALLOWED_ORIGINS: 'none',
  };
  const storage = {
    R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    R2_BUCKET: 'fixora-development-private',
    R2_ACCESS_KEY: 'fixture-access-key-value',
    R2_SECRET_KEY: 'fixture-secret-key-value',
    STORAGE_SIGNED_URL_TTL_SECONDS: '900',
  };
  const exportKeys = {
    PRIVACY_EXPORT_FAIL_AFTER_MS: '2592000000',
    PRIVACY_EXPORT_READY_WINDOW_MS: '604800000',
    PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS: '300',
    PRIVACY_EXPORT_STORAGE_TIMEOUT_MS: '10000',
  };
  const run = async (extra: Record<string, string>) => {
    const fake = refusingDatabase();
    const error = await startApi({
      source: { ...baseSource, ...extra },
      signal: new AbortController().signal,
      createDatabase: fake.create,
      createObjectStore: (options) => {
        const unused = () => Promise.reject(new Error('the stand-in store is never called'));
        return {
          bucket: options.settings.bucket,
          signUpload: unused,
          signRead: unused,
          inspect: unused,
          delete: unused,
          list: unused,
        } as unknown as ListableObjectStore;
      },
    }).catch((e: unknown) => e);
    return { error, fake };
  };

  test('the store and the four keys: the start goes on to the migration gate', async () => {
    const { error, fake } = await run({ ...storage, ...exportKeys });
    expect(error).toBeInstanceOf(AppError);
    expect(fake.calls).toContain('awaitMigrations');
  });

  test('the four keys without the store are refused before anything opens, naming the storage section', async () => {
    const { error, fake } = await run(exportKeys);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((f) => [f.section, f.key])).toEqual([
      ['storage', 'R2_BUCKET'],
    ]);
    expect(fake.calls).toEqual([]);
  });

  test('a partial export set is refused by key; the store alone still starts (the export stays off)', async () => {
    const partial = Object.fromEntries(
      Object.entries(exportKeys).filter(([key]) => key !== 'PRIVACY_EXPORT_READY_WINDOW_MS'),
    );
    const refused = await run({ ...storage, ...partial });
    expect(refused.error).toBeInstanceOf(ConfigError);
    expect((refused.error as ConfigError).findings.map((f) => f.key)).toEqual([
      'PRIVACY_EXPORT_READY_WINDOW_MS',
    ]);
    expect(refused.fake.calls).toEqual([]);
    const storeOnly = await run(storage);
    expect(storeOnly.error).toBeInstanceOf(AppError);
    expect(storeOnly.fake.calls).toContain('awaitMigrations');
  });
});
