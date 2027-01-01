import { ConfigError } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  DATABASE_MIGRATION_PENDING,
  DECISION_POOL_SETTINGS,
  type Database,
  type createDatabase,
} from '@fixora/platform-database';
import { createMemorySink } from '@fixora/platform-observability';
import {
  RETENTION_CLASSES,
  type RetentionBindings,
  type RetentionClass,
  RetentionRegistryError,
} from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import { MIGRATION_GATE, RETENTION_BINDINGS, startWorker } from './bootstrap.js';
import { POLICY_DEFINITIONS } from './policy-definitions.js';

/** The retention expiry settings of Development and Staging (FIX-DATA-007 D10). */
const RETENTION_SOURCE = {
  RETENTION_EXPIRY_INTERVAL_MS: '3600000',
  RETENTION_EXPIRY_BATCH_SIZE: '500',
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
  RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
};

/** The policy effective-date job's settings of Development and Staging (FIX-RISK-004 D9). */
const POLICY_SOURCE = {
  POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
  POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '60000',
  EVENT_CONSUMER_CONCURRENCY: '2',
  EVENT_CONSUMER_MAX_ATTEMPTS: '3',
  EVENT_CONSUMER_BACKOFF_BASE_MS: '100',
  EVENT_CONSUMER_BACKOFF_MAX_MS: '200',
  EVENT_CONSUMER_JOB_TIMEOUT_MS: '5000',
  EVENT_CONSUMER_JOB_RETENTION_MS: '60000',
  ACCOUNT_DELETION_INTERVAL_MS: '86400000',
  ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
};

/** A complete configuration with unreachable services: a test that passes it must refuse first. */
const COMPLETE_SOURCE = (): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
  DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
  REDIS_URL: 'redis://127.0.0.1:1/0',
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
  OUTBOX_DISPATCH_BATCH_SIZE: '10',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
  ...RETENTION_SOURCE,
  ...POLICY_SOURCE,
});

/** A `createDatabase` that records whether the bootstrap got as far as opening the database. */
function countingCreate() {
  const fake = refusingDatabase();
  let created = 0;
  const create = ((...args: Parameters<typeof createDatabase>) => {
    created += 1;
    return fake.create(...args);
  }) as typeof createDatabase;
  return { create, created: () => created, calls: fake.calls };
}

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

describe('startWorker', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
      REDIS_URL: 'redis://localhost:6379/0',
      OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
      // the other four dispatch settings are missing
    };
    const error = await startWorker({ source, signal: controller.signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('OUTBOX_DISPATCH_BATCH_SIZE');
    expect(text).not.toContain('fixture-secret');
  });

  test('violation (FIX-DEP-007 D4): a refusing migration gate fails the start before any queue connection or listener, logged with the identity', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const fake = refusingDatabase();
    let ticks = 0;
    let listening = false;
    const error = await startWorker({
      source: {
        APP_ENV: 'staging',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-worker',
        SERVICE_VERSION: 'abc1234',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        REDIS_URL: 'redis://127.0.0.1:1/0',
        OUTBOX_DISPATCH_POLL_INTERVAL_MS: '1000',
        OUTBOX_DISPATCH_BATCH_SIZE: '10',
        OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
        OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
        OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
        OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
        ...RETENTION_SOURCE,
        ...POLICY_SOURCE,
        WORKER_HEALTH_PORT: '8090', // never opened: the gate refuses first
        WORKER_HEALTH_CHECK_TIMEOUT_MS: '2000',
      },
      signal: controller.signal,
      sink,
      createDatabase: fake.create,
      onTick: () => {
        ticks += 1;
      },
      onHealthListening: () => {
        listening = true;
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('DATABASE_MIGRATION_PENDING');
    expect(fake.calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
    expect(fake.gateOptions).toEqual([
      { ...MIGRATION_GATE, signal: controller.signal, refuseAhead: false },
    ]);
    expect(MIGRATION_GATE).toEqual({ waitMs: 240_000, intervalMs: 5_000 });
    expect(ticks).toBe(0);
    expect(listening).toBe(false);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-worker started: outbox dispatcher running');
    expect(messages).not.toContain('fixora-worker health listener started');
    expect(sink.records.find((r) => r.message === 'fixora-worker failed to start')).toMatchObject({
      level: 'error',
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-worker',
      environment: 'staging',
      service_version: 'abc1234',
    });
    expect(JSON.stringify(sink.records)).not.toContain('fixture-secret');
  });

  test('FIX-RISK-010 M-1 (ADR-0011 P1): once the gate passes, a second pool opens with the decision settings for the block reader', async () => {
    const pools: unknown[] = [];
    const calls: string[] = [];
    const passing = {
      assertSchemas: () => {
        calls.push('assertSchemas');
        return Promise.resolve();
      },
      awaitMigrations: () => {
        calls.push('awaitMigrations');
        return Promise.resolve();
      },
      close: () => {
        calls.push('close');
        return Promise.resolve();
      },
    } as unknown as Database;
    const sentinel = new Error('fixture: stop once the decision pool is requested');
    const create = ((options: { pool?: unknown }) => {
      pools.push(options.pool);
      if (pools.length > 1) throw sentinel;
      return passing;
    }) as typeof createDatabase;
    const error = await startWorker({
      source: COMPLETE_SOURCE(),
      signal: new AbortController().signal,
      createDatabase: create,
    }).catch((e: unknown) => e);
    expect(error).toBe(sentinel);
    expect(pools).toEqual([undefined, DECISION_POOL_SETTINGS]);
    expect(calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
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
    const database = countingCreate();
    const error = await startWorker({
      source: COMPLETE_SOURCE(),
      signal: new AbortController().signal,
      createDatabase: database.create,
      policyDefinitions: [{ definition: { name: 'fixture.not-declared' }, contextSchema: {} }],
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toBe(
      'createDeclaredPolicies: entry 1 definition must be declared with definePolicy',
    );
    expect(database.created()).toBe(0);
  });

  test('AC-03 (FIX-DATA-007 D10): the four retention expiry variables are required, named in the findings, before anything opens', async () => {
    const database = countingCreate();
    const source: Record<string, string> = COMPLETE_SOURCE();
    for (const key of Object.keys(RETENTION_SOURCE)) Reflect.deleteProperty(source, key);
    const error = await startWorker({
      source,
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const keys = (error as ConfigError).findings.map((finding) => finding.key).sort();
    expect(keys).toEqual(Object.keys(RETENTION_SOURCE).sort());
    expect(database.created()).toBe(0);
    expect(JSON.stringify((error as ConfigError).findings)).not.toContain('fixture-secret');
  });

  test('FIX-RISK-004 D9: the two policy effective-date variables are required, named in the findings, before anything opens', async () => {
    const database = countingCreate();
    const source: Record<string, string> = COMPLETE_SOURCE();
    for (const key of Object.keys(POLICY_SOURCE)) Reflect.deleteProperty(source, key);
    const error = await startWorker({
      source,
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    const keys = (error as ConfigError).findings.map((finding) => finding.key).sort();
    expect(keys).toEqual(Object.keys(POLICY_SOURCE).sort());
    expect(database.created()).toBe(0);
  });

  test.each([
    [
      'an interval below one minute',
      { POLICY_EFFECTIVE_DATE_INTERVAL_MS: '59999' },
      'POLICY_EFFECTIVE_DATE_INTERVAL_MS',
    ],
    [
      'a run bound equal to the interval',
      { POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000', POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '300000' },
      'POLICY_EFFECTIVE_DATE_RUN_BOUND_MS',
    ],
    [
      'a malformed run bound',
      { POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: 'one minute' },
      'POLICY_EFFECTIVE_DATE_RUN_BOUND_MS',
    ],
  ])(
    'FIX-RISK-004 D9: %s is refused as a configuration finding naming the key, before anything opens',
    async (_case, override, key) => {
      const database = countingCreate();
      const error = await startWorker({
        source: { ...COMPLETE_SOURCE(), ...override },
        signal: new AbortController().signal,
        createDatabase: database.create,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([key]);
      expect(database.created()).toBe(0);
    },
  );

  test('FIX-FUL-009 D-2: automatic matching switched on in production is refused before anything opens', async () => {
    const database = countingCreate();
    const error = await startWorker({
      source: { ...COMPLETE_SOURCE(), APP_ENV: 'production', FULFILLMENT_MATCHING_ENABLED: 'true' },
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([
      'FULFILLMENT_MATCHING_ENABLED',
    ]);
    expect(database.created()).toBe(0);
  });

  test('FIX-PROD-005: account erasure decisions switched on in production are refused before anything opens', async () => {
    const database = countingCreate();
    const error = await startWorker({
      source: {
        ...COMPLETE_SOURCE(),
        APP_ENV: 'production',
        ACCOUNT_ERASURE_DECISIONS_ENABLED: 'true',
      },
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([
      'ACCOUNT_ERASURE_DECISIONS_ENABLED',
    ]);
    expect(database.created()).toBe(0);
  });

  test.each([
    ['answering', 'production', true, 'INTEGRATION_SCRIPTED_PARTNER'],
    ['down', 'production', true, 'INTEGRATION_SCRIPTED_PARTNER'],
    ['on', 'staging', true, 'INTEGRATION_SCRIPTED_PARTNER'],
    ['answering', 'staging', false, 'INTEGRATION_SECRET_TEST_RECEIVER'],
  ])(
    'FIX-VS-012 Part 2b: the scripted partner %s in %s (secret set: %s) is refused before anything opens',
    async (mode, environment, secret, key) => {
      const database = countingCreate();
      const base = COMPLETE_SOURCE();
      const error = await startWorker({
        source: {
          ...base,
          APP_ENV: environment,
          INTEGRATION_SCRIPTED_PARTNER: mode,
          ...(secret
            ? { INTEGRATION_SECRET_TEST_RECEIVER: 'vs012-receiver-secret-0123456789abcdef-0123' }
            : {}),
        },
        signal: new AbortController().signal,
        createDatabase: database.create,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([key]);
      expect(JSON.stringify((error as ConfigError).findings)).not.toContain('vs012-receiver');
      expect(database.created()).toBe(0);
    },
  );

  test('FIX-PLAT-011: the fixture composition switched on in production is refused before anything opens', async () => {
    // delivery `off` is also refused for its own reason; the production refusal itself is pinned by
    // fixture-config.test.ts (production with delivery TEST names WORKER_FIXTURE_COMPOSITION)
    const database = countingCreate();
    const error = await startWorker({
      source: {
        ...COMPLETE_SOURCE(),
        APP_ENV: 'production',
        WORKER_FIXTURE_COMPOSITION: 'true',
        WORKER_FIXTURE_AUDIENCE: '{}',
        WORKER_FIXTURE_WATERMARK: '2026-12-03T09:00:00.000Z',
      },
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect(database.created()).toBe(0);
  });

  test('FIX-PLAT-011: the fixture composition outside production without promotional delivery test is refused before anything opens', async () => {
    const database = countingCreate();
    const error = await startWorker({
      source: {
        ...COMPLETE_SOURCE(),
        APP_ENV: 'staging',
        WORKER_FIXTURE_COMPOSITION: 'true',
        WORKER_FIXTURE_AUDIENCE: '{}',
        WORKER_FIXTURE_WATERMARK: '2026-12-03T09:00:00.000Z',
      },
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((f) => f.key)).toEqual([
      'WORKER_FIXTURE_COMPOSITION',
    ]);
    expect(database.created()).toBe(0);
  });

  test('FIX-FUL-009 D-2: a switch that is not true or false is refused before anything opens', async () => {
    const database = countingCreate();
    const error = await startWorker({
      source: { ...COMPLETE_SOURCE(), FULFILLMENT_MATCHING_ENABLED: 'on' },
      signal: new AbortController().signal,
      createDatabase: database.create,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([
      'FULFILLMENT_MATCHING_ENABLED',
    ]);
    expect(database.created()).toBe(0);
  });

  test('FIX-RISK-004 D10: a repository root without event contracts is refused before anything opens', async () => {
    const database = countingCreate();
    const error = await startWorker({
      source: COMPLETE_SOURCE(),
      signal: new AbortController().signal,
      createDatabase: database.create,
      repositoryRoot: '/nonexistent/fixora-root',
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(database.created()).toBe(0);
  });

  test.each([
    [
      'above its one-day bound',
      { RETENTION_EXPIRY_INTERVAL_MS: '86400001' },
      'RETENTION_EXPIRY_INTERVAL_MS',
    ],
    ['malformed', { RETENTION_EXPIRY_BATCH_SIZE: 'five hundred' }, 'RETENTION_EXPIRY_BATCH_SIZE'],
    [
      'above the operation limit',
      { RETENTION_EXPIRY_BATCH_SIZE: '10001' },
      'RETENTION_EXPIRY_BATCH_SIZE',
    ],
    [
      'negative',
      { RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '-7' },
      'RETENTION_EXPIRY_MAX_BATCHES_PER_RUN',
    ],
    [
      'a run bound equal to the interval',
      { RETENTION_EXPIRY_INTERVAL_MS: '600000', RETENTION_EXPIRY_RUN_BOUND_MS: '600000' },
      'RETENTION_EXPIRY_RUN_BOUND_MS',
    ],
    [
      'a run bound longer than the interval',
      { RETENTION_EXPIRY_INTERVAL_MS: '600000', RETENTION_EXPIRY_RUN_BOUND_MS: '900000' },
      'RETENTION_EXPIRY_RUN_BOUND_MS',
    ],
  ])(
    'AC-03 (FIX-DATA-007 D10): %s is refused as a configuration finding naming the key, never the value, before anything opens',
    async (_case, override, key) => {
      const database = countingCreate();
      const error = await startWorker({
        source: { ...COMPLETE_SOURCE(), ...override },
        signal: new AbortController().signal,
        createDatabase: database.create,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([key]);
      const text = JSON.stringify((error as ConfigError).findings);
      for (const value of Object.values(override)) expect(text).not.toContain(value);
      expect(database.created()).toBe(0);
    },
  );

  const deferred = RETENTION_CLASSES.find((entry) => entry.status === 'deferred');
  const [first, ...rest] = RETENTION_CLASSES;
  if (deferred === undefined || first === undefined) throw new Error('the registry is empty');
  const withoutSource = { ...first, source: '' } as unknown as RetentionClass;
  test.each([
    [
      'an active class without its source and a duplicate id',
      [withoutSource, ...rest, first],
      RETENTION_BINDINGS,
      '100',
      [
        { code: 'RETENTION_SOURCE_MISSING', classId: first.id, index: 0 },
        { code: 'RETENTION_CLASS_DUPLICATE', classId: first.id, index: RETENTION_CLASSES.length },
      ],
    ],
    [
      'an active class with no binding and a binding for a deferred class',
      RETENTION_CLASSES,
      {
        ...Object.fromEntries(Object.entries(RETENTION_BINDINGS).filter(([id]) => id !== first.id)),
        [deferred.id]: RETENTION_BINDINGS[first.id],
      },
      '100',
      [
        { code: 'RETENTION_OPERATION_UNBOUND', classId: first.id, index: 0 },
        {
          code: 'RETENTION_BINDING_UNKNOWN',
          classId: deferred.id,
          index: RETENTION_CLASSES.indexOf(deferred),
        },
      ],
    ],
    [
      'a per-run batch limit below the number of active classes',
      RETENTION_CLASSES,
      RETENTION_BINDINGS,
      '2',
      [{ code: 'RETENTION_BATCH_LIMIT_BELOW_CLASSES' }],
    ],
  ] as const)(
    'AC-02 (FIX-DATA-007 D2): %s refuses to start with registry findings, codes and class ids only, before anything opens',
    async (_case, registry, bindings, maxBatches, findings) => {
      const database = countingCreate();
      const sink = createMemorySink();
      const error = await startWorker({
        source: { ...COMPLETE_SOURCE(), RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: maxBatches },
        signal: new AbortController().signal,
        sink,
        createDatabase: database.create,
        retention: { registry, bindings: bindings as RetentionBindings },
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RetentionRegistryError);
      expect((error as RetentionRegistryError).findings).toEqual(findings);
      expect(database.created()).toBe(0);
      expect(sink.records).toEqual([]);
      expect((error as Error).message).not.toContain('fixture-secret');
    },
  );
});

describe('FIX-ID-006 Part C activation: the privacy export is composed only from its whole configuration', () => {
  const STORAGE = {
    R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    R2_BUCKET: 'fixora-development-private',
    R2_ACCESS_KEY: 'fixture-access-key-value',
    R2_SECRET_KEY: 'fixture-secret-key-value',
    STORAGE_SIGNED_URL_TTL_SECONDS: '900',
  };
  const EXPORT = {
    PRIVACY_EXPORT_FAIL_AFTER_MS: '2592000000',
    PRIVACY_EXPORT_READY_WINDOW_MS: '604800000',
    PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS: '300',
    PRIVACY_EXPORT_STORAGE_TIMEOUT_MS: '10000',
  };
  const JOB = {
    PRIVACY_EXPORT_JOB_INTERVAL_MS: '300000',
    PRIVACY_EXPORT_JOB_RUN_BOUND_MS: '60000',
  };
  const run = async (extra: Record<string, string>) => {
    const fake = countingCreate();
    const stores: string[] = [];
    const error = await startWorker({
      source: { ...COMPLETE_SOURCE(), ...extra },
      signal: new AbortController().signal,
      createDatabase: fake.create,
      createObjectStore: (options) => {
        stores.push(options.settings.bucket);
        const unused = () => Promise.reject(new Error('the stand-in store is never called'));
        return {
          bucket: options.settings.bucket,
          signUpload: unused,
          signRead: unused,
          inspect: unused,
          delete: unused,
          list: unused,
        } as unknown as ReturnType<
          NonNullable<Parameters<typeof startWorker>[0]['createObjectStore']>
        >;
      },
    }).catch((e: unknown) => e);
    return { error, stores, opened: fake.created() };
  };

  test('all three parts: the store is created from the settings and the start goes on to the migration gate', async () => {
    const { error, stores, opened } = await run({ ...STORAGE, ...EXPORT, ...JOB });
    expect(stores).toEqual([STORAGE.R2_BUCKET]);
    expect(error).toBeInstanceOf(AppError);
    expect(opened).toBeGreaterThan(0);
  });

  test('none of them: no store, and the start is the same as before', async () => {
    const { error, stores, opened } = await run({});
    expect(stores).toEqual([]);
    expect(error).toBeInstanceOf(AppError);
    expect(opened).toBeGreaterThan(0);
  });

  test('any one or two parts alone are refused before anything opens, naming a key of each missing part', async () => {
    for (const [extra, keys] of [
      [{ ...STORAGE }, ['PRIVACY_EXPORT_FAIL_AFTER_MS', 'PRIVACY_EXPORT_JOB_INTERVAL_MS']],
      [{ ...EXPORT }, ['PRIVACY_EXPORT_JOB_INTERVAL_MS', 'R2_BUCKET']],
      [{ ...JOB }, ['PRIVACY_EXPORT_FAIL_AFTER_MS', 'R2_BUCKET']],
      [{ ...STORAGE, ...EXPORT }, ['PRIVACY_EXPORT_JOB_INTERVAL_MS']],
      [{ ...STORAGE, ...JOB }, ['PRIVACY_EXPORT_FAIL_AFTER_MS']],
      [{ ...EXPORT, ...JOB }, ['R2_BUCKET']],
    ] as const) {
      const { error, stores, opened } = await run(extra);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((f) => f.key)).toEqual(keys);
      expect(JSON.stringify((error as ConfigError).findings)).not.toContain(
        'fixture-secret-key-value',
      );
      expect(stores).toEqual([]);
      expect(opened).toBe(0);
    }
  });
});
