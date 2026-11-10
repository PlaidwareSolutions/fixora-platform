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

  test('FIX-RISK-002 D7: the declared policies are the five code policies, and an invalid entry is refused before anything opens', async () => {
    // FIX-DIAG-002 D-8: the submit-time safety check; FIX-RISK-013 D-2: the technician compliance policy
    expect(POLICY_DEFINITIONS.map((entry) => (entry.definition as { name: string }).name)).toEqual([
      'diagnosis.safety-check',
      'trust-risk.technician-compliance',
      // FIX-FUL-002: the offer rules, the booking rules and the eligibility freshness
      'fulfillment.matching',
      'fulfillment.scheduling',
      'fulfillment.eligibility-freshness',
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
    expect(fake.gateOptions).toEqual([{ waitMs: 0 }]);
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
