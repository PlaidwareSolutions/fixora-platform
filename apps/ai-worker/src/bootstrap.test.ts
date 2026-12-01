import { ConfigError } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  DATABASE_MIGRATION_PENDING,
  type Database,
  type createDatabase,
} from '@fixora/platform-database';
import { createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { SecretValue } from '@fixora/platform-config';
import { createStaticMediaConsent } from '@fixora/domain-diagnosis-ai/application';
import { createMemoryRedisStore } from '@fixora/platform-queues/testing';

import { MIGRATION_GATE, resolveAnalysis, startAiWorker } from './bootstrap.js';
import type { AiProviderSelection } from './analysis/real-provider/index.js';
import { createFakeProvider } from './test-support/analysis-fakes.js';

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

describe('startAiWorker', () => {
  test('refuses an incomplete configuration before opening anything, naming the keys and never a value', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      // SERVICE_VERSION and REDIS_URL are missing
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ), // assembled so no credential URL is in the source
    };
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('SERVICE_VERSION');
    expect(text).toContain('REDIS_URL');
    expect(text).not.toContain('fixture-secret');
    expect(sink.records).toEqual([]); // no logger, database or Redis was created
  });

  test('refuses a malformed secret without echoing it', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['mysql://fixture-user', 'fixture-secret@localhost:3306/fixture_db'].join(':'),
      REDIS_URL: 'redis://localhost:6379/0',
    };
    const error = await startAiWorker({ source, signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('DATABASE_URL');
    expect(text).not.toContain('fixture-secret');
  });

  test('a start-up failure logs no stop line and keeps its own error', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      // nothing listens on port 1, so the schema assertion fails at once with a refused connection
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
      REDIS_URL: 'redis://127.0.0.1:1/0',
    };
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConfigError);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain(
      'fixora-ai-worker started (placeholder: no AI or media processing)',
    );
    expect(messages).not.toContain('fixora-ai-worker stopped');
    expect(JSON.stringify(sink.records)).not.toContain('fixture-secret');
  });

  test('violation (FIX-DEP-007 D4): a refusing migration gate fails the start before Redis is opened, logged with the identity', async () => {
    const controller = new AbortController();
    const sink = createMemorySink();
    const fake = refusingDatabase();
    let stores = 0;
    const error = await startAiWorker({
      source: {
        APP_ENV: 'staging',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-ai-worker',
        SERVICE_VERSION: 'abc1234',
        DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(
          ':',
        ),
        REDIS_URL: 'redis://127.0.0.1:1/0',
      },
      signal: controller.signal,
      sink,
      createDatabase: fake.create,
      createStore: () => {
        stores += 1;
        throw new Error('the gate must refuse before the store is created');
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('DATABASE_MIGRATION_PENDING');
    expect(stores).toBe(0);
    expect(fake.calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
    expect(fake.gateOptions).toEqual([
      { ...MIGRATION_GATE, signal: controller.signal, refuseAhead: false },
    ]);
    const messages = sink.records.map((r) => r.message);
    expect(messages).not.toContain(
      'fixora-ai-worker started (placeholder: no AI or media processing)',
    );
    expect(messages).not.toContain('fixora-ai-worker stopped');
    expect(
      sink.records.find((r) => r.message === 'fixora-ai-worker failed to start'),
    ).toMatchObject({
      level: 'error',
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-ai-worker',
      environment: 'staging',
      service_version: 'abc1234',
    });
  });
});

describe('FIX-DIAG-007 Part 2: the provider is chosen by configuration (plan P2-1)', () => {
  const settings = { callTimeoutMs: 100, providerAttempts: 1, backoffMs: 0, readLinkSeconds: 60 };
  const context = {
    redis: createMemoryRedisStore(),
    environment: 'development' as const,
    jobTimeoutMs: 5_000,
  };
  const real: AiProviderSelection = {
    provider: 'anthropic',
    apiKey: new SecretValue('test-key-not-real-0000'),
    versions: {
      modelVersionId: '11111111-1111-4111-8111-111111111111',
      promptVersionId: '22222222-2222-4222-8222-222222222222',
      ruleVersionId: '33333333-3333-4333-8333-333333333333',
    },
  };
  const none: AiProviderSelection = { provider: 'none' };
  const fake = createFakeProvider({ kind: 'throw' });

  test('no analysis requested: nothing composed, whatever the selection', () => {
    expect(resolveAnalysis(undefined, none, context)).toBeUndefined();
    expect(resolveAnalysis(undefined, real, context)).toBeUndefined();
  });

  test('analysis requested while the provider is none: refused, no provider appears from nowhere', () => {
    expect(() => resolveAnalysis({ settings }, none, context)).toThrow(
      /DIAGNOSIS_AI_PROVIDER is none/,
    );
  });

  test('the explicit fake is allowed only while the provider is none, and gets no lease', () => {
    const composed = resolveAnalysis({ settings, provider: fake }, none, context);
    expect(composed?.provider).toBe(fake);
    expect(composed?.lease).toBeUndefined();
    expect(() => resolveAnalysis({ settings, provider: fake }, real, context)).toThrow(/ambiguous/);
  });

  test('an injected provider is refused in production (review N-3)', () => {
    expect(() =>
      resolveAnalysis({ settings, provider: fake }, none, {
        ...context,
        environment: 'production',
      }),
    ).toThrow(/refused in production/);
  });

  test('a real provider without the consent port is refused: nothing is sent unguarded', () => {
    expect(() => resolveAnalysis({ settings }, real, context)).toThrow(/consent port/);
  });

  test('a real provider is composed with its consent and a per-case lease no longer than the job bound', async () => {
    const consent = createStaticMediaConsent();
    const refusing: typeof fetch = () => Promise.reject(new Error('no network in a test'));
    const composed = resolveAnalysis({ settings, consent, providerFetch: refusing }, real, context);
    expect(composed?.consent).toBe(consent);
    expect(composed?.lease).toBeDefined();
    const key = composed?.lease?.keyFor('case-1') ?? '';
    const taken = await composed?.lease?.acquire('case-1');
    expect(taken?.acquired).toBe(true);
    expect(context.redis.ttlOf(key)).toBeLessThanOrEqual(5_000);
    expect(context.redis.ttlOf(key)).toBeGreaterThan(4_000);
    if (taken?.acquired) await taken.release();
  });

  test('start-up fails closed on an incomplete real selection, naming keys and never values', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ),
      REDIS_URL: 'redis://localhost:6379/0',
      DIAGNOSIS_AI_PROVIDER: 'anthropic',
    };
    const sink = createMemorySink();
    const error = await startAiWorker({ source, signal: controller.signal, sink }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    const text = JSON.stringify((error as ConfigError).findings);
    expect(text).toContain('DIAGNOSIS_ANTHROPIC_API_KEY');
    expect(text).not.toContain('fixture-secret');
    expect(sink.records).toEqual([]); // before any logger, database or Redis was created
  });

  test('start-up refuses the real provider in production until the terms are recorded (OD-W2-09)', async () => {
    const controller = new AbortController();
    const source = {
      APP_ENV: 'production',
      NODE_ENV: 'production',
      SERVICE_NAME: 'fixora-ai-worker',
      SERVICE_VERSION: 'test',
      DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@localhost:5432/fixture_db'].join(
        ':',
      ),
      REDIS_URL: 'redis://localhost:6379/0',
      DIAGNOSIS_AI_PROVIDER: 'anthropic',
      DIAGNOSIS_ANTHROPIC_API_KEY: 'test-key-not-real-0000',
      DIAGNOSIS_AI_MODEL_VERSION_ID: '11111111-1111-4111-8111-111111111111',
      DIAGNOSIS_AI_PROMPT_VERSION_ID: '22222222-2222-4222-8222-222222222222',
      DIAGNOSIS_AI_RULE_VERSION_ID: '33333333-3333-4333-8333-333333333333',
    };
    const error = await startAiWorker({ source, signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    expect(JSON.stringify((error as ConfigError).findings)).toContain('OD-W2-09');
    expect(JSON.stringify((error as ConfigError).findings)).not.toContain('test-key-not-real');
  });
});

describe('FIX-DIAG-009: processing is switched on by configuration only, and composes no provider', () => {
  const BASE = {
    APP_ENV: 'staging',
    NODE_ENV: 'test',
    SERVICE_NAME: 'fixora-ai-worker',
    SERVICE_VERSION: 'test',
    DATABASE_URL: ['postgres://fixture-user', 'fixture-secret@127.0.0.1:1/fixture_db'].join(':'),
    REDIS_URL: 'redis://127.0.0.1:1/0',
  };
  const LIMITS = {
    DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'video/mp4',
    DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '524288000',
    DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '13',
    DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
  };
  const STORAGE = {
    R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    R2_BUCKET: 'fixora-staging-private',
    R2_ACCESS_KEY: 'fixture-access-value',
    R2_SECRET_KEY: 'fixture-secret-value',
    STORAGE_SIGNED_URL_TTL_SECONDS: '900',
  };
  const SETTINGS = {
    DIAGNOSIS_PROCESSING_CONCURRENCY: '1',
    DIAGNOSIS_PROCESSING_MAX_ATTEMPTS: '10',
    DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS: '5000',
    DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS: '120000',
    DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS: '900000',
    DIAGNOSIS_PROCESSING_JOB_RETENTION_MS: '86400000',
    DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS: '180000',
    DIAGNOSIS_PROCESSING_READ_LINK_SECONDS: '600',
    DIAGNOSIS_PROCESSING_FRAME_COUNT: '8',
    DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS: '1280',
    DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE: '1920',
    DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE: '1080',
    DIAGNOSIS_PROCESSING_VIDEO_CODECS: 'h264,hevc',
    DIAGNOSIS_PROCESSING_AUDIO_CODECS: 'aac,opus',
    DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS: '100000000',
    DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES: '8388608',
  };

  /** A database that opens, passes the gate and closes: nothing connects. */
  function openingDatabase() {
    const calls: string[] = [];
    const database = {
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
    return { calls, create: (() => database) as typeof createDatabase };
  }

  /** Runs a start-up to its start line, then stops it; the composer is a spy. */
  async function startAndStop(source: Record<string, string>) {
    const controller = new AbortController();
    const sink = createMemorySink();
    const db = openingDatabase();
    let composed = 0;
    const running = startAiWorker({
      source,
      signal: controller.signal,
      sink,
      createDatabase: db.create,
      createStore: () => createMemoryRedisStore(),
      composeMedia: () => {
        composed += 1;
        return Promise.reject(new Error('the composer must not be called with the switch off'));
      },
      onStarted: () => {
        controller.abort();
      },
    });
    await running;
    return { sink, composed, calls: db.calls };
  }

  test.each([
    ['unset', {}],
    ['off', { DIAGNOSIS_PROCESSING: 'off' }],
    [
      'off, with storage, settings and limits applied',
      { DIAGNOSIS_PROCESSING: 'off', ...STORAGE, ...SETTINGS, ...LIMITS },
    ],
    // review M5: off ignores every storage and processing key, partial or malformed
    [
      'off, the sealed names present but the plain storage values not yet applied',
      { DIAGNOSIS_PROCESSING: 'off', R2_ACCESS_KEY: 'x', R2_SECRET_KEY: 'y' },
    ],
    [
      'unset, with malformed processing and storage values',
      {
        R2_ACCOUNT_ID: 'NOT-A-HEX-ACCOUNT',
        R2_BUCKET: 'Bad Bucket',
        DIAGNOSIS_PROCESSING_CONCURRENCY: 'many',
        DIAGNOSIS_PROCESSING_TOOL_DIR: 'relative',
      },
    ],
  ])(
    'switch %s: the composer is never called and the process is the placeholder, line for line',
    async (_label, extra) => {
      const baseline = await startAndStop(BASE);
      const run = await startAndStop({ ...BASE, ...extra });
      expect(run.composed).toBe(0);
      const lines = (records: typeof run.sink.records) => records.map((r) => [r.level, r.message]);
      expect(lines(run.sink.records)).toEqual(lines(baseline.sink.records));
      expect(lines(run.sink.records)).toEqual([
        ['info', 'fixora-ai-worker started (placeholder: no AI or media processing)'],
        ['info', 'fixora-ai-worker stopped'],
      ]);
      expect(run.calls).toEqual(['assertSchemas', 'awaitMigrations', 'close']);
    },
  );

  test('switch on: a composer refusal (FFmpeg absent) stops the start before the database or Redis opens', async () => {
    const controller = new AbortController();
    const db = openingDatabase();
    let stores = 0;
    const refusal = new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: 'diagnosisProcessing',
        key: 'DIAGNOSIS_PROCESSING',
        message: 'is on, but the media tool of the image cannot run it: missing ffmpeg',
        owner: 'FIX-DIAG-009',
      },
    ]);
    const error = await startAiWorker({
      source: { ...BASE, DIAGNOSIS_PROCESSING: 'on', ...STORAGE, ...SETTINGS, ...LIMITS },
      signal: controller.signal,
      sink: createMemorySink(),
      createDatabase: db.create,
      createStore: () => {
        stores += 1;
        return createMemoryRedisStore();
      },
      composeMedia: () => Promise.reject(refusal),
    }).catch((e: unknown) => e);
    expect(error).toBe(refusal);
    expect(db.calls).toEqual([]);
    expect(stores).toBe(0);
  });

  test('switch on with a provider selected: refused by key before anything opens (D-5)', async () => {
    const sink = createMemorySink();
    const error = await startAiWorker({
      source: {
        ...BASE,
        DIAGNOSIS_PROCESSING: 'on',
        ...STORAGE,
        ...SETTINGS,
        ...LIMITS,
        APP_ENV: 'development',
        DIAGNOSIS_AI_PROVIDER: 'anthropic',
        DIAGNOSIS_ANTHROPIC_API_KEY: 'test-key-not-real-0000',
        DIAGNOSIS_AI_MODEL_VERSION_ID: '11111111-1111-4111-8111-111111111111',
        DIAGNOSIS_AI_PROMPT_VERSION_ID: '22222222-2222-4222-8222-222222222222',
        DIAGNOSIS_AI_RULE_VERSION_ID: '33333333-3333-4333-8333-333333333333',
      },
      signal: new AbortController().signal,
      sink,
      composeMedia: () => Promise.reject(new Error('never composed')),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((f) => f.key)).toEqual(['DIAGNOSIS_AI_PROVIDER']);
    expect(JSON.stringify((error as ConfigError).findings)).not.toContain('test-key-not-real');
    expect(sink.records).toEqual([]);
  });

  test('review m7: switch on in production is refused by key before anything opens', async () => {
    const sink = createMemorySink();
    const error = await startAiWorker({
      source: {
        ...BASE,
        APP_ENV: 'production',
        NODE_ENV: 'production',
        DIAGNOSIS_PROCESSING: 'on',
        ...STORAGE,
        ...SETTINGS,
        ...LIMITS,
      },
      signal: new AbortController().signal,
      sink,
      composeMedia: () => Promise.reject(new Error('never composed')),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((f) => f.key)).toContain('DIAGNOSIS_PROCESSING');
    expect(sink.records).toEqual([]);
  });

  test('switch on without a composer, or with a test composition as well, is refused as ambiguous', async () => {
    const source = { ...BASE, DIAGNOSIS_PROCESSING: 'on', ...STORAGE, ...SETTINGS, ...LIMITS };
    await expect(
      startAiWorker({ source, signal: new AbortController().signal, sink: createMemorySink() }),
    ).rejects.toThrow(/no media composer/);
    await expect(
      startAiWorker({
        source,
        signal: new AbortController().signal,
        sink: createMemorySink(),
        composeMedia: () => Promise.reject(new Error('never')),
        media: {} as never,
      }),
    ).rejects.toThrow(/ambiguous/);
  });

  test('resolveAnalysis: route-only only while the provider is none, in any environment; never with a provider', () => {
    const context = {
      redis: createMemoryRedisStore(),
      environment: 'production' as const,
      jobTimeoutMs: 5_000,
    };
    expect(resolveAnalysis({ mode: 'route-only' }, { provider: 'none' }, context)).toEqual({
      mode: 'route-only',
    });
    expect(() =>
      resolveAnalysis(
        { mode: 'route-only' },
        {
          provider: 'anthropic',
          apiKey: new SecretValue('test-key-not-real-0000'),
          versions: {
            modelVersionId: '11111111-1111-4111-8111-111111111111',
            promptVersionId: '22222222-2222-4222-8222-222222222222',
            ruleVersionId: '33333333-3333-4333-8333-333333333333',
          },
        },
        context,
      ),
    ).toThrow(/route-only orchestration composes no provider/);
  });
});
