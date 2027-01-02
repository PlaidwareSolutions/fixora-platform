import { randomUUID } from 'node:crypto';

import { BROWSER_SIGN_IN_ALERTS } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import {
  readOpenJobFailures,
  recordJobFailure,
  renewOpenJobFailure,
} from '@fixora/platform-outbox';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createBrowserSignInClosingJob } from './browser-sign-in-closing.js';

/** G-PROD-006-4 over a real PostgreSQL. */
const HOUR = 60 * 60_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('browser-sign-in-closing', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink,
    level: 'debug',
  });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      lockWaitMs: 'none',
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });
  beforeEach(async () => {
    await admin?.rows('DELETE FROM platform.job_failures');
  });

  const run = (from: Database = db(), signal = new AbortController().signal) =>
    createBrowserSignInClosingJob({ database: from, logger }).run({
      signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => false,
    });
  const opened = (jobType: string, jobId: string, failedAt: Date) =>
    db().transaction((tx) =>
      recordJobFailure(tx, {
        jobType,
        jobId,
        entityType: null,
        entityId: null,
        code: 'BROWSER_SIGN_IN_FAILURES_REPORTED',
        attemptCount: 1,
        failedAt,
        correlationId: randomUUID(),
      }),
    );
  const open = async () =>
    (await db().transaction((tx) => readOpenJobFailures(tx, { limit: 10 })))
      .map((record) => record.job_type)
      .sort();
  const { homeowner, contractor } = BROWSER_SIGN_IN_ALERTS;

  test('a record closes once nothing renewed it for a day, and only a record of this kind', async () => {
    await opened(homeowner.jobType, homeowner.jobId, ago(25));
    await opened(contractor.jobType, contractor.jobId, ago(23));
    await opened('another-job', randomUUID(), ago(100));
    expect(await run()).toEqual({ outcome: 'succeeded', summary: { closed: 1 } });
    expect(await open()).toEqual(['another-job', contractor.jobType]);
    expect(await run()).toEqual({ outcome: 'succeeded', summary: { closed: 0 } });
  });

  test('a renewal keeps an open record, never moves its time back and opens none', async () => {
    const renew = (failedAt: Date) =>
      db().transaction((tx) => renewOpenJobFailure(tx, { ...homeowner, failedAt }));
    expect(await renew(new Date())).toBe(false);
    expect(await open()).toEqual([]);

    await opened(homeowner.jobType, homeowner.jobId, ago(25));
    expect(await renew(ago(1))).toBe(true);
    expect(await renew(ago(30))).toBe(true);
    await run();
    expect(await open()).toEqual([homeowner.jobType]);

    await admin?.rows(
      "UPDATE platform.job_failures SET last_failed_at = now() - interval '25 hours'",
    );
    await run();
    expect(await renew(new Date())).toBe(false);
    expect(await open()).toEqual([]);
  });

  test('a run that cannot read says so and closes nothing; a stopped one does nothing', async () => {
    await opened(homeowner.jobType, homeowner.jobId, ago(25));
    const down = { ...db(), transaction: () => Promise.reject(new Error('needle')) } as Database;
    expect(await run(down)).toEqual({ outcome: 'failed', summary: { error_code: 'INTERNAL' } });
    expect(await run(db(), AbortSignal.abort())).toEqual({ outcome: 'interrupted', summary: {} });
    expect(await open()).toEqual([homeowner.jobType]);
    expect(JSON.stringify(sink.records)).not.toContain('needle');
  });
});
