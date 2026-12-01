import { randomBytes } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './migrations/files.js';
import { formatVersion } from './migrations/findings.js';
import { runMigrations } from './migrations/runner.js';
import { createPgDriver } from './pg-driver.js';
import { leastPrivilegeStatements } from './roles.js';
import { APPROVED_SCHEMAS } from './schemas.js';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  TEST_MARKER,
  createDatabaseTestAdmin,
} from './testing.js';

/**
 * Real PostgreSQL proof of FIX-DEP-008 decision D-2 (AC-2): the statements `db:roles` prints, run by
 * the test server's administrator login against this package's dedicated test database, give two
 * fresh logins; the migration login applies the whole bundled set (it owns every schema, table and
 * function it creates); the application login then passes the schema check and the Production
 * migration gate, reads and writes, holds SELECT, INSERT, UPDATE and DELETE on every table of every
 * approved schema and nothing more, and is refused (`42501`, insufficient privilege) every kind of
 * DDL, `TRUNCATE`, a temporary table, disabling an append-only trigger and `SET ROLE` to the
 * migration login. The roles carry a random suffix (roles are global to the server) and are
 * removed, with what they own, after the suite. Fails closed without `DATABASE_URL`.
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

/** The same server and database as `base`, as another login (CI and local runs use `trust`). */
function asLogin(base: string, role: string): string {
  const url = new URL(base);
  url.username = role;
  url.password = '';
  return url.toString();
}

const INSUFFICIENT_PRIVILEGE = '42501';

describe('FIX-DEP-008 D-2: the migration and application logins against a real PostgreSQL', () => {
  const suffix = randomBytes(4).toString('hex');
  const migrator = `fixora_dep008_mig_${suffix}`;
  const app = `fixora_dep008_app_${suffix}`;
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'production' },
    sink,
  });
  const base = testDatabaseUrl();
  const databaseName = decodeURIComponent(new URL(base).pathname.slice(1));
  let superuser: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let appDatabase: Database | undefined;
  let appClient: Client | undefined;
  let rolesCreated = false;

  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('the suite did not start');
    return admin;
  };
  const appSql = async (sql: string): Promise<string | undefined> => {
    if (appClient === undefined) throw new Error('the suite did not start');
    await appClient.query('BEGIN');
    try {
      await appClient.query(sql);
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await appClient.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    superuser = createDatabase({ config: { DATABASE_URL: new SecretValue(base) }, logger });
    admin = createDatabaseTestAdmin(superuser, {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();

    rolesCreated = true;
    for (const statement of leastPrivilegeStatements({ database: databaseName, migrator, app })) {
      await admin.rows(statement);
    }

    // the release pre-deploy step, as the migration login
    const driver = createPgDriver(asLogin(base, migrator), () => undefined);
    try {
      await runMigrations({ driver, log: logger.child({ component: 'test' }), mode: 'apply' });
    } finally {
      await driver.end();
    }
    for (const { name } of APPROVED_SCHEMAS) {
      await admin.rows(`COMMENT ON SCHEMA "${name}" IS '${TEST_MARKER}'`);
    }

    appDatabase = createDatabase({
      config: { DATABASE_URL: new SecretValue(asLogin(base, app)) },
      logger,
    });
    appClient = new Client({ connectionString: asLogin(base, app) });
    await appClient.connect();
  }, 120_000);

  afterAll(async () => {
    try {
      await appClient?.end();
      await appDatabase?.close();
      if (admin !== undefined) {
        await admin.tearDown();
        if (rolesCreated) {
          // what the migration login still owns after the tear-down (the extension of 0047) goes with
          // it: this is the package's own test database. One role per DROP OWNED, the application
          // login first: on PostgreSQL 16 a two-role DROP OWNED (or a REASSIGN before it) fails on the
          // default-privilege entry one role holds for the other ("could not find tuple for default ACL").
          await admin.rows(`DROP OWNED BY "${app}"`);
          await admin.rows(`DROP OWNED BY "${migrator}"`);
          await admin.rows(`DROP ROLE IF EXISTS "${app}"`);
          await admin.rows(`DROP ROLE IF EXISTS "${migrator}"`);
          // the database's default PUBLIC privileges, as before the suite
          await admin.rows(`GRANT CONNECT, TEMPORARY ON DATABASE "${databaseName}" TO PUBLIC`);
        }
      }
    } finally {
      await superuser?.close();
    }
  }, 120_000);

  test('the migration login owns every approved schema and every table the bundled set created', async () => {
    const schemas = await ta().rows<{ owner: string }>(
      `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = ANY($1::text[])`,
      [APPROVED_SCHEMAS.map((schema) => schema.name)],
    );
    expect(schemas).toHaveLength(APPROVED_SCHEMAS.length);
    expect(new Set(schemas.map((row) => row.owner))).toEqual(new Set([migrator]));
    const owners = await ta().rows<{ owner: string }>(
      `SELECT DISTINCT tableowner AS owner FROM pg_tables WHERE schemaname = ANY($1::text[])`,
      [APPROVED_SCHEMAS.map((schema) => schema.name)],
    );
    expect(owners.map((row) => row.owner)).toEqual([migrator]);
  });

  test('the application login passes the schema check and the Production gate, and reads and writes', async () => {
    if (appDatabase === undefined) throw new Error('the suite did not start');
    await appDatabase.assertSchemas();
    await appDatabase.awaitMigrations({ waitMs: 0, refuseAhead: true });
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    expect(
      sink.records.filter((r) => r.message === 'database migrations current').at(-1),
    ).toMatchObject({
      bundled_version: formatVersion(bundled.files.at(-1)?.version ?? 0),
    });
    expect(
      await appSql(
        `INSERT INTO platform.idempotency_records (idempotency_key, operation, status) VALUES ('k', 'dep008.probe', 'in_progress')`,
      ),
    ).toBeUndefined();
    expect(await appSql(`SELECT count(*) FROM platform.audit_events`)).toBeUndefined();
  });

  test('on every table of every approved schema: SELECT, INSERT, UPDATE, DELETE and nothing more', async () => {
    const rows = await ta().rows<{ name: string; dml: boolean; extra: boolean }>(
      `SELECT format('%I.%I', schemaname, tablename) AS name,
              has_table_privilege($1, format('%I.%I', schemaname, tablename), 'SELECT, INSERT, UPDATE, DELETE')
                AND has_table_privilege($1, format('%I.%I', schemaname, tablename), 'SELECT')
                AND has_table_privilege($1, format('%I.%I', schemaname, tablename), 'INSERT')
                AND has_table_privilege($1, format('%I.%I', schemaname, tablename), 'UPDATE')
                AND has_table_privilege($1, format('%I.%I', schemaname, tablename), 'DELETE') AS dml,
              has_table_privilege($1, format('%I.%I', schemaname, tablename), 'TRUNCATE, REFERENCES, TRIGGER') AS extra
         FROM pg_tables WHERE schemaname = ANY($2::text[])`,
      [app, APPROVED_SCHEMAS.map((schema) => schema.name)],
    );
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.filter((row) => !row.dml).map((row) => row.name)).toEqual([]);
    expect(rows.filter((row) => row.extra).map((row) => row.name)).toEqual([]);
    const create = await ta().rows<{ name: string }>(
      `SELECT nspname AS name FROM pg_namespace
        WHERE nspname = ANY($2::text[]) AND (has_schema_privilege($1, nspname, 'CREATE') OR NOT has_schema_privilege($1, nspname, 'USAGE'))`,
      [app, APPROVED_SCHEMAS.map((schema) => schema.name)],
    );
    expect(create).toEqual([]);
  });

  test('the application login is refused DDL, TRUNCATE, temporary tables, trigger changes and the migration role', async () => {
    const refused = {
      'CREATE TABLE in an approved schema': 'CREATE TABLE platform.dep008_probe (id integer)',
      'CREATE TABLE in public': 'CREATE TABLE public.dep008_probe (id integer)',
      'CREATE SCHEMA': 'CREATE SCHEMA dep008_probe',
      'CREATE TEMP TABLE': 'CREATE TEMP TABLE dep008_probe (id integer)',
      'ALTER TABLE ... ADD COLUMN': 'ALTER TABLE platform.audit_events ADD COLUMN dep008 integer',
      'ALTER TABLE ... DISABLE TRIGGER (append-only)':
        'ALTER TABLE platform.audit_events DISABLE TRIGGER ALL',
      'DROP TABLE': 'DROP TABLE platform.idempotency_records',
      TRUNCATE: 'TRUNCATE platform.idempotency_records',
      'CREATE FUNCTION in an approved schema':
        'CREATE FUNCTION platform.dep008_probe() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$',
      'SET ROLE to the migration login': `SET ROLE "${migrator}"`,
      'DROP the migration ledger': 'DROP TABLE platform.schema_versions',
    };
    const outcomes: Record<string, string | undefined> = {};
    for (const [label, sql] of Object.entries(refused)) outcomes[label] = await appSql(sql);
    expect(outcomes).toEqual(
      Object.fromEntries(Object.keys(refused).map((label) => [label, INSUFFICIENT_PRIVILEGE])),
    );
  });
});
