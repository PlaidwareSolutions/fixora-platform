import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './migrations/files.js';
import { formatVersion } from './migrations/findings.js';
import { type DatabaseTestAdmin, createDatabaseTestAdmin } from './testing.js';

/**
 * Real PostgreSQL proof of the FIX-DEP-007 migration gate (decision D4, AC-03) against the
 * dedicated test database named by `DATABASE_URL`, under the shared marker guard: the harness
 * applies the bundled set through the package's own runner; removing the newest ledger row makes
 * the gate refuse with `DATABASE_MIGRATION_PENDING` naming that version only; putting it back
 * while the gate waits lets it pass; no ledger at all leaves every version pending. Fails closed
 * without the variable; nothing is skipped.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the integration suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
  }
  throw new Error('expected a rejection');
}

/** The tables and functions the bundled migration set creates, for `tearDown`. */
const BUNDLED_TABLES = [
  'platform.job_failures',
  'platform.idempotency_records',
  'platform.outbox_events',
  'platform.audit_events',
];
const BUNDLED_FUNCTIONS = [
  'platform.outbox_events_event_immutable()',
  'platform.audit_events_append_only()',
];

describe('FIX-DEP-007 migration gate against a real PostgreSQL', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let newest = 0;
  const db = (): Database => {
    if (database === undefined) throw new Error('the suite did not start');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('the suite did not start');
    return admin;
  };

  beforeAll(async () => {
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    newest = bundled.files.at(-1)?.version ?? 0;
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink,
      }),
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_TABLES,
      functions: BUNDLED_FUNCTIONS,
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

  test('the harness leaves the ledger holding the bundled set, and the gate passes at once', async () => {
    const rows = await ta().rows<{ version: number }>(
      'SELECT version FROM platform.schema_versions ORDER BY version',
    );
    expect(rows.map((row) => row.version).at(-1)).toBe(newest);
    await db().awaitMigrations({ waitMs: 0 });
    expect(
      sink.records.filter((r) => r.message === 'database migrations current').at(-1),
    ).toMatchObject({
      ledger_version: formatVersion(newest),
      bundled_version: formatVersion(newest),
    });
  });

  test('violation: the newest ledger row removed, no wait: DATABASE_MIGRATION_PENDING naming that version only', async () => {
    const [saved] = await ta().rows<{ version: number; name: string; checksum: string }>(
      'SELECT version, name, checksum FROM platform.schema_versions WHERE version = $1',
      [newest],
    );
    expect(saved).toBeDefined();
    await ta().rows('DELETE FROM platform.schema_versions WHERE version = $1', [newest]);
    const failure = await rejection(db().awaitMigrations({ waitMs: 0 }));
    expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
    expect(failure.details).toEqual({ pending_versions: [formatVersion(newest)] });

    // with a wait, the release step writing the row midway lets the gate pass
    const waiting = db().awaitMigrations({ waitMs: 10_000, intervalMs: 100 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await ta().rows(
      'INSERT INTO platform.schema_versions (version, name, checksum) VALUES ($1, $2, $3)',
      [saved?.version ?? newest, saved?.name ?? '', saved?.checksum ?? ''],
    );
    await expect(waiting).resolves.toBeUndefined();
  });

  test('violation: no ledger table at all leaves every bundled version pending', async () => {
    await ta().rows('ALTER TABLE platform.schema_versions RENAME TO schema_versions_gate_probe');
    try {
      const failure = await rejection(db().awaitMigrations({ waitMs: 0 }));
      expect(failure.code).toBe('DATABASE_MIGRATION_PENDING');
      const pending = (failure.details as { pending_versions: string[] }).pending_versions;
      expect(pending[0]).toBe('0001');
      expect(pending.at(-1)).toBe(formatVersion(newest));
    } finally {
      await ta().rows('ALTER TABLE platform.schema_versions_gate_probe RENAME TO schema_versions');
    }
    await db().awaitMigrations({ waitMs: 0 });
  });
});
