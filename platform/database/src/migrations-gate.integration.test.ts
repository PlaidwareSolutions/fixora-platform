import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase, handleInternals } from './database.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './migrations/files.js';
import { formatVersion } from './migrations/findings.js';
import { declaredOwners } from './migrations/ownership.js';
import { runMigrations } from './migrations/runner.js';
import { APPROVED_SCHEMAS } from './schemas.js';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  dropOrder,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from './testing.js';

/**
 * Real PostgreSQL proof of the FIX-DEP-007 migration gate (decision D4, AC-03) against the
 * dedicated test database named by `DATABASE_URL`, under the shared marker guard: the harness
 * applies the bundled set through the package's own runner; removing the newest ledger row makes
 * the gate refuse with `DATABASE_MIGRATION_PENDING` naming that version only; putting it back
 * while the gate waits lets it pass; no ledger at all leaves every version pending. Since FIX-ID-001
 * (D14) it also proves, on the same freshly applied database, that `migrate --plan` then finds
 * nothing pending and no drift, and that the shared drop lists of `./testing` name exactly the
 * tables and functions the bundled set creates, each referencing table before the one it
 * references. Since FIX-HOME-001 (D12) it also proves the schema at `main` upgrades: on empty
 * schemas, every bundled file below the first `home-intelligence` file (found by its owner tag, so a
 * renumbering at merge does not break the case) is applied from a scratch directory, then the full
 * set, and the plan finds nothing pending and no drift. Since FIX-HOME-003 (D12) it also proves the
 * fact lifecycle migration upgrades a schema holding data: every file below the
 * `home-fact-lifecycle` file (found by its slug, so a renumbering at merge does not break the case)
 * is applied, a FIX-HOME-001 aggregate is written by raw SQL with (source, status) pairs legal on
 * both schemas, the rest is applied, and the plan finds nothing pending and no drift while every
 * row reads back unchanged. Since FIX-SVC-001 (D-26) it proves the same for the service foundation:
 * a Wave 4 Fulfillment aggregate written below the `service-foundation` file reads back unchanged
 * after it, and the `service` schema is created empty. Since FIX-ENG-001 (D-25) it proves the same
 * for the engagement foundation: a Wave 5 Service Execution aggregate and a Customer & Identity
 * preference written below the `engagement-foundation` file read back unchanged after it, and the
 * `engagement` schema is created empty. Since FIX-ECO-001 (D-25) it proves the same for the
 * ecosystem foundation: a Wave 7 homeowner warranty and an Engagement template written below the
 * `ecosystem-foundation` file read back unchanged after it, and the `ecosystem` schema is created
 * empty. Since FIX-GROW-001 (D-25) it proves the same for the growth foundation: a Wave 8
 * Operations case and an Ecosystem partner written below the `growth-foundation` file read back
 * unchanged after it, and the `growth` schema is created empty. Since FIX-INT-001 (D-21) it proves
 * the same for the intelligence foundation: a Wave 9 Growth campaign and a Wave 8 Operations case
 * written below the `intelligence-foundation` file read back unchanged after it, and the
 * `intelligence` schema is created empty. Fails closed without the variable; nothing is skipped.
 */
const SCHEMAS = APPROVED_SCHEMAS.map((schema) => schema.name);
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
      lockWaitMs: 'none',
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

  test('FIX-ID-001 D14: on the empty database the bundled set was applied to, the plan finds nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const plan = await runMigrations({
      driver: internals.driver,
      log: internals.log,
      mode: 'plan',
    });
    expect(plan.ledger_version).toBe(newest);
    expect(plan.pending).toEqual([]);
    expect(plan.applied).toEqual([]);
  });

  test('FIX-ID-001 D14: the shared drop lists name exactly what the bundled set creates, in a working drop order', async () => {
    const tables = await ta().rows<{ name: string }>(
      `SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
       WHERE table_type = 'BASE TABLE' AND table_schema = ANY($1::text[])
         AND (table_schema, table_name) <> ('platform', 'schema_versions')`,
      [SCHEMAS],
    );
    expect(tables.map((row) => row.name).sort()).toEqual([...BUNDLED_MIGRATION_TABLES].sort());
    const functions = await ta().rows<{ signature: string }>(
      `SELECT p.oid::regprocedure::text AS signature FROM pg_catalog.pg_proc p
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ANY($1::text[])`,
      [SCHEMAS],
    );
    expect(functions.map((row) => row.signature).sort()).toEqual(
      [...BUNDLED_MIGRATION_FUNCTIONS].sort(),
    );
    // a referencing table is dropped before the table it references
    const references = await ta().rows<{ child: string; parent: string }>(
      `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
       FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
       WHERE c.contype = 'f' AND n.nspname = ANY($1::text[])`,
      [SCHEMAS],
    );
    expect(references.length).toBeGreaterThan(0);
    // the list is sorted by name; the order tearDown derives drops every child before its parent
    const order = dropOrder(BUNDLED_MIGRATION_TABLES, references);
    expect([...order].sort()).toEqual([...BUNDLED_MIGRATION_TABLES].sort());
    for (const { child, parent } of references) {
      if (child === parent) continue;
      expect(order.indexOf(child), `${child} before ${parent}`).toBeLessThan(order.indexOf(parent));
    }
  });

  test('FIX-HOME-001 D12: from the ledger at main, the home migrations apply with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const firstHome = bundled.files.findIndex((file) =>
      declaredOwners(file.content).includes('home-intelligence'),
    );
    expect(firstHome).toBeGreaterThan(0);
    const atMain = bundled.files.slice(0, firstHome);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-at-main-'));
    // the same drop lists, without the bundled set: setUp leaves empty marked schemas only
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of atMain) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });

      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(atMain.map((file) => file.version));
      expect(await ta().rows("SELECT to_regclass('home.properties') IS NULL AS absent")).toEqual([
        { absent: true },
      ]);

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(firstHome).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);

      // the upgraded catalogue is the one the bundled set leaves on an empty database
      const tables = await ta().rows<{ name: string }>(
        `SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
         WHERE table_type = 'BASE TABLE' AND table_schema = ANY($1::text[])
           AND (table_schema, table_name) <> ('platform', 'schema_versions')`,
        [SCHEMAS],
      );
      expect(tables.map((row) => row.name).sort()).toEqual([...BUNDLED_MIGRATION_TABLES].sort());
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-HOME-003 D12: a FIX-HOME-001 aggregate stored before the fact lifecycle migration survives it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const lifecycle = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_home-fact-lifecycle.sql'),
    );
    expect(lifecycle).toBeGreaterThan(0);
    const before = bundled.files.slice(0, lifecycle);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-lifecycle-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));

      // a property with an address, a system, an item, and facts of three sources whose pairs
      // both schemas accept (a user statement has no such pair: REPORTED is new in the file)
      const ids = {
        property: randomUUID(),
        system: randomUUID(),
        equipment: randomUUID(),
        inferred: randomUUID(),
        template: randomUUID(),
        serial: randomUUID(),
        actor: randomUUID(),
      };
      const statements: readonly (readonly [string, readonly (string | null)[]])[] = [
        [
          "INSERT INTO home.properties (id, household_id, status) VALUES ($1, $2, 'ACTIVE')",
          [ids.property, randomUUID()],
        ],
        [
          `INSERT INTO home.property_addresses (property_id, line1, city, region_code, postal_code,
             country_code) VALUES ($1, '1 Upgrade Way', 'Houston', 'TX', '77036', 'US')`,
          [ids.property],
        ],
        [
          "INSERT INTO home.property_systems (id, property_id, category_key) VALUES ($1, $2, 'heating_cooling')",
          [ids.system, ids.property],
        ],
        [
          "INSERT INTO home.equipment (id, property_id, system_id, category_key) VALUES ($1, $2, $3, 'furnace')",
          [ids.equipment, ids.property, ids.system],
        ],
        ...(
          [
            [ids.inferred, 'AI_INFERRED', 'INFERRED', 'property', null, null, 'year_built', '1998'],
            [
              ids.template,
              'BUILDER_TEMPLATE',
              'EXPECTED_TEMPLATE',
              'system',
              ids.system,
              null,
              'category',
              '"heating_cooling"',
            ],
            [
              ids.serial,
              'TECHNICIAN_CONFIRMED',
              'TECHNICIAN_CONFIRMED',
              'equipment',
              null,
              ids.equipment,
              'identifier.serial',
              null,
            ],
          ] as const
        ).flatMap(
          ([id, source, status, subject, system, equipment, attribute, value]) =>
            [
              [
                `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, observed_at,
                   recorded_at, status, created_by_type, created_by_id)
                 VALUES ($1, $2, $3, now() - interval '1 day', now(), $4, 'user', $5)`,
                [id, ids.property, source, status, ids.actor],
              ],
              [
                `INSERT INTO home.facts (id, property_id, subject_type, system_id, equipment_id,
                   attribute, value, status) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
                [id, ids.property, subject, system, equipment, attribute, value, status],
              ],
            ] as const,
        ),
        [
          `INSERT INTO home.equipment_identifiers (fact_id, property_id, equipment_id,
             identifier_type, value) VALUES ($1, $2, $3, 'serial', 'SN-UPGRADE-0001')`,
          [ids.serial, ids.property, ids.equipment],
        ],
      ];
      for (const [sql, params] of statements) await ta().rows(sql, params);
      const snapshot = async () => {
        const tables = [
          'properties',
          'property_addresses',
          'property_systems',
          'equipment',
          'fact_provenance',
          'facts',
          'equipment_identifiers',
        ];
        const result: Record<string, unknown> = {};
        for (const table of tables) {
          const key = table === 'properties' ? 'id' : 'property_id';
          // FIX-HOME-006 (0017) adds the nullable market reference; the rest must not change
          const row = table === 'properties' ? "to_jsonb(t) - 'market_id'" : 'to_jsonb(t)';
          result[table] = await ta().rows(
            `SELECT ${row} AS row FROM home.${table} t WHERE ${key} = $1 ORDER BY (${row})::text COLLATE "C"`,
            [ids.property],
          );
        }
        return result;
      };
      const stored = await snapshot();
      expect((stored.facts as unknown[]).length).toBe(3);

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(lifecycle).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      // FIX-HOME-006 D2: no backfill; a property stored before 0017 has no market until its address changes
      expect(
        await ta().rows<{ market_id: string | null }>(
          'SELECT market_id FROM home.properties WHERE id = $1',
          [ids.property],
        ),
      ).toEqual([{ market_id: null }]);
      expect(
        await ta().rows<{ status: string }>(
          'SELECT status FROM home.facts WHERE property_id = $1 ORDER BY status COLLATE "C"',
          [ids.property],
        ),
      ).toEqual([
        { status: 'EXPECTED_TEMPLATE' },
        { status: 'INFERRED' },
        { status: 'TECHNICIAN_CONFIRMED' },
      ]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-SVC-001 D-26: a Wave 4 Fulfillment aggregate stored before the service foundation survives it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const foundation = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_service-foundation.sql'),
    );
    expect(foundation).toBeGreaterThan(0);
    const before = bundled.files.slice(0, foundation);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-service-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));
      expect(
        await ta().rows("SELECT to_regclass('service.work_orders') IS NULL AS absent"),
      ).toEqual([{ absent: true }]);

      // a booked, offered, assigned and scheduled Wave 4 request, written by raw SQL
      const ids = {
        request: randomUUID(),
        candidate: randomUUID(),
        offer: randomUUID(),
        assignment: randomUUID(),
        appointment: randomUUID(),
        technician: randomUUID(),
        // FIX-FUL-008: an assignment that ended before the end reason was stored
        endedCandidate: randomUUID(),
        endedAssignment: randomUUID(),
        endedTechnician: randomUUID(),
      };
      const statements: readonly (readonly [string, readonly (string | null)[]])[] = [
        [
          `INSERT INTO fulfillment.service_requests (id, state, requested_at, requester_user_id,
             property_id, diagnostic_case_id, trade_code, postal_code)
           VALUES ($1, 'SCHEDULED', now(), $2, $3, $4, 'HVAC', '77406')`,
          [ids.request, randomUUID(), randomUUID(), randomUUID()],
        ],
        [
          `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id,
             eligibility_result, eligibility_evaluated_at) VALUES ($1, $2, $3, 'ELIGIBLE', now())`,
          [ids.candidate, ids.request, ids.technician],
        ],
        [
          `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id,
             technician_id, state, offered_at, expires_at, responded_at)
           VALUES ($1, $2, $3, $4, 'ACCEPTED', now(), now() + interval '1 hour', now())`,
          [ids.offer, ids.candidate, ids.request, ids.technician],
        ],
        [
          `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id,
             technician_id, job_offer_id, assigned_at) VALUES ($1, $2, $3, $4, $5, now())`,
          [ids.assignment, ids.candidate, ids.request, ids.technician, ids.offer],
        ],
        [
          `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id,
             eligibility_result, eligibility_evaluated_at) VALUES ($1, $2, $3, 'ELIGIBLE', now())`,
          [ids.endedCandidate, ids.request, ids.endedTechnician],
        ],
        [
          `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id,
             technician_id, assigned_at, ended_at)
           VALUES ($1, $2, $3, $4, now() - interval '2 hours', now() - interval '1 hour')`,
          [ids.endedAssignment, ids.endedCandidate, ids.request, ids.endedTechnician],
        ],
        [
          `INSERT INTO fulfillment.appointments (id, service_request_id, assignment_id,
             technician_id, state, window_starts_at, window_ends_at)
           VALUES ($1, $2, $3, $4, 'SCHEDULED', now() + interval '1 day',
             now() + interval '1 day 2 hours')`,
          [ids.appointment, ids.request, ids.assignment, ids.technician],
        ],
      ];
      for (const [sql, params] of statements) await ta().rows(sql, params);
      const snapshot = async () => {
        const result: Record<string, unknown> = {};
        for (const table of [
          'service_requests',
          'match_candidates',
          'job_offers',
          'assignments',
          'appointments',
        ]) {
          const key = table === 'service_requests' ? 'id' : 'service_request_id';
          // FIX-FUL-008 (the end-reason migration) adds `end_reason`; the rest must not change
          const row = table === 'assignments' ? "to_jsonb(t) - 'end_reason'" : 'to_jsonb(t)';
          result[table] = await ta().rows(
            `SELECT ${row} AS row FROM fulfillment.${table} t WHERE ${key} = $1 ORDER BY t.id`,
            [ids.request],
          );
        }
        return result;
      };
      const stored = await snapshot();

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(foundation).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      // FIX-FUL-008: the new column is null on the live assignment and UNRECORDED on the one that had
      // already ended (the reason is not guessed)
      expect(
        await ta().rows(
          'SELECT id, end_reason FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
          [ids.request],
        ),
      ).toEqual(
        [
          { id: ids.assignment, end_reason: null },
          { id: ids.endedAssignment, end_reason: 'UNRECORDED' },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
      // the service schema is created empty: nothing is backfilled from Fulfillment
      expect(
        await ta().rows<{ tables: string; rows: string }>(
          `SELECT count(*)::text AS tables,
                  ((SELECT count(*) FROM service.work_orders)
                   + (SELECT count(*) FROM service.scope_versions))::text AS rows
           FROM information_schema.tables WHERE table_schema = 'service'`,
        ),
        // twelve from the service foundation, one from FIX-SVC-002's rejection-path migration, two
        // from FIX-SVC-006's scope-price migration (nothing backfilled: no version gains a price),
        // two from FIX-SVC-007's exception-records migration, one from FIX-HO-014 Part 3's customer
        // concerns migration
      ).toEqual([{ tables: '18', rows: '0' }]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-COM-001 D-26: a Wave 5 Service Execution work order stored before the commerce foundation survives it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const foundation = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_commerce-foundation.sql'),
    );
    expect(foundation).toBeGreaterThan(0);
    const before = bundled.files.slice(0, foundation);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-commerce-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));
      expect(await ta().rows("SELECT to_regclass('commerce.payments') IS NULL AS absent")).toEqual([
        { absent: true },
      ]);

      // a Wave 5 work order with its first scope version, written by raw SQL
      const ids = { workOrder: randomUUID(), technician: randomUUID(), scope: randomUUID() };
      await ta().rows(
        `INSERT INTO service.work_orders (id, service_request_id, assignment_id, technician_id, state)
         VALUES ($1, $2, $3, $4, 'SCOPE_CONFIRMED')`,
        [ids.workOrder, randomUUID(), randomUUID(), ids.technician],
      );
      await ta().rows(
        `INSERT INTO service.scope_versions (id, work_order_id, version_number, work_description,
           authored_by_technician_id) VALUES ($1, $2, 1, 'Replace the capacitor.', $3)`,
        [ids.scope, ids.workOrder, ids.technician],
      );
      const snapshot = async () => ({
        // `work_start` (migration 0164) is new to the row: its value is checked after the upgrade
        work_orders: await ta().rows(
          "SELECT to_jsonb(t) - 'work_start' AS row FROM service.work_orders t WHERE id = $1",
          [ids.workOrder],
        ),
        scope_versions: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM service.scope_versions t WHERE work_order_id = $1',
          [ids.workOrder],
        ),
      });
      const stored = await snapshot();

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(foundation).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      expect(
        await ta().rows('SELECT work_start FROM service.work_orders WHERE id = $1', [
          ids.workOrder,
        ]),
      ).toEqual([{ work_start: 'NOT_STARTED' }]);
      // the commerce schema is created empty: nothing is backfilled from Service Execution
      expect(
        await ta().rows<{ tables: string; rows: string }>(
          `SELECT count(*)::text AS tables,
                  ((SELECT count(*) FROM commerce.payments)
                   + (SELECT count(*) FROM commerce.payouts))::text AS rows
           FROM information_schema.tables WHERE table_schema = 'commerce'`,
        ),
        // FIX-COM-002 (migration 0071): the provider-call intents make fifteen; FIX-COM-004
        // (migration 0082): the claim holds and the service facts make seventeen; FIX-COM-004 Part 2
        // (migration 0092): the webhook facts, their amounts and the item operations make twenty;
        // FIX-COM-004 Part 3 (migration 0113): the fact sweeps and the call read attempts make 22;
        // FIX-COM-002 Part 3 (migration 0117): the payee references and the release intents make 24;
        // G-COM-002-1 (migration 0127): the customer reference asks make 25; FIX-COM-002 Part 11
        // (migration 0146): the payee onboarding asks make 26
        // G-COM-005-2 (migration 0149): the sweep's failed attempts on a kept dispute make 27
        // G-COM-005-9 (migration 0153): the repeats of a payout release make 28
        // G-COM-005-5 (migration 0161): the staff checks of a payment's disputes make 29
        // G-COM-002-31 (migration 0162): the failures in a row of a scheduled check make 30
        // FIX-COM-005 box 4 (migration 0169): the decisions about a kept hold, the charge one asks for, and
        // the checks of a false report of a charge
        // G-COM-005-13 (migration 0172): the staff checks of an earlier refund make 34; G-COM-002-16 (0173): 36
        // FIX-COM-005 box 4: the checks of a payout whose reports contradict each other make 37
        // G-COM-005-16 (migration 0175): what a check of the disputes showed as given back by the bank make 38
        // G-COM-002-7 (0179, provisional): the answers about a company's account and the company of an item make 40
        // G-COM-006-3 (0182, provisional): the events nobody could read make 41
        // G-COM-005-17 (migration 0183): what two people settled about a refund makes 42
        // G-COM-005-37 (migration 0184): a refund's record that two people took back makes 43
        // OD-COM-002-06 (migration 0185): who set up a company's account makes 44
        // G-COM-005-15 (migration 0187): the holds that a read of every hold showed make 45
        // FIX-COM-005 box 4 (migration 0190): a refund that Fixora never asked for, its record and later looks make 48
        // G-COM-005-40 (migration 0191): money of a refund given back another way, and what became of each record, make 50
        // G-COM-005-41 (migration 0192): Fixora's fee as the provider showed it beside such a check makes 51
        // G-COM-005-42 (migration 0193): who took such a record back makes 52
        // FIX-COM-005 box 4 (the item settlements): how two people ended an alert about money, and who confirmed a request, make 54
        // FIX-COM-005 box 4 (the payout comparisons): the looks at the provider's lists of payouts, and what they found, make 56
        // G-COM-006-1 (the hold looks): what the provider showed of a card hold that is not charged yet makes 57
      ).toEqual([{ tables: '57', rows: '0' }]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-ENG-001 D-25: a Wave 5 Service Execution aggregate and an Identity preference stored before the engagement foundation survive it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const foundation = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_engagement-foundation.sql'),
    );
    expect(foundation).toBeGreaterThan(0);
    const before = bundled.files.slice(0, foundation);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-engagement-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));
      expect(
        await ta().rows("SELECT to_regclass('engagement.notifications') IS NULL AS absent"),
      ).toEqual([{ absent: true }]);

      // a Wave 5 work order in progress with its first scope and a finding, and a homeowner's
      // communication preference, written by raw SQL
      const ids = {
        workOrder: randomUUID(),
        technician: randomUUID(),
        scope: randomUUID(),
        finding: randomUUID(),
        user: randomUUID(),
      };
      const paymentId = randomUUID();
      const statements: readonly (readonly [string, readonly (string | null)[]])[] = [
        [
          `INSERT INTO service.work_orders (id, service_request_id, assignment_id, technician_id, state)
           VALUES ($1, $2, $3, $4, 'IN_PROGRESS')`,
          [ids.workOrder, randomUUID(), randomUUID(), ids.technician],
        ],
        [
          `INSERT INTO service.scope_versions (id, work_order_id, version_number, work_description,
             authored_by_technician_id) VALUES ($1, $2, 1, 'Clear the condensate line.', $3)`,
          [ids.scope, ids.workOrder, ids.technician],
        ],
        [
          `INSERT INTO service.technician_findings (id, work_order_id, technician_id, description,
             observed_at) VALUES ($1, $2, $3, 'The drain line is blocked.', now())`,
          [ids.finding, ids.workOrder, ids.technician],
        ],
        [`INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')`, [ids.user]],
        [
          `INSERT INTO identity.communication_preferences (user_id, channel, topic, enabled)
           VALUES ($1, 'email', 'service_updates', true)`,
          [ids.user],
        ],
        // Wave 6 data (AC-1; FIX-COM-001 merged first with migration 0055): one payment, below the
        // engagement file
        [
          `INSERT INTO commerce.payments (id, work_order_id, payer_user_id, payee_organization_id, provider, currency)
           VALUES ($1, $2, $3, $4, 'fixture-provider', 'USD')`,
          [paymentId, ids.workOrder, ids.user, randomUUID()],
        ],
      ];
      for (const [sql, params] of statements) await ta().rows(sql, params);
      const snapshot = async () => ({
        // `work_start` (migration 0164) is new to the row: its value is checked after the upgrade
        work_orders: await ta().rows(
          "SELECT to_jsonb(t) - 'work_start' AS row FROM service.work_orders t WHERE id = $1",
          [ids.workOrder],
        ),
        scope_versions: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM service.scope_versions t WHERE work_order_id = $1',
          [ids.workOrder],
        ),
        technician_findings: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM service.technician_findings t WHERE work_order_id = $1',
          [ids.workOrder],
        ),
        communication_preferences: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM identity.communication_preferences t WHERE user_id = $1',
          [ids.user],
        ),
        // `beside_live` (migration 0175) is new to the row: its value is checked after the upgrade
        payments: await ta().rows(
          "SELECT to_jsonb(t) - 'beside_live' AS row FROM commerce.payments t WHERE id = $1",
          [paymentId],
        ),
      });
      const stored = await snapshot();

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(foundation).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      expect(
        await ta().rows('SELECT work_start FROM service.work_orders WHERE id = $1', [
          ids.workOrder,
        ]),
      ).toEqual([{ work_start: 'STARTED' }]);
      // the stored payment stays the job's one live payment
      expect(
        await ta().rows('SELECT beside_live FROM commerce.payments WHERE id = $1', [paymentId]),
      ).toEqual([{ beside_live: false }]);
      // the engagement schema is created empty: nothing is projected or backfilled from Identity
      // (nine tables since FIX-ENG-004's engagement.erasure_intents; ten since FIX-ENG-006's
      // engagement.email_send_claims; eleven since FIX-ENG-007's engagement.promotional_sends;
      // twelve since its Part B's engagement.marketing_opt_out_requests; fourteen since
      // FIX-ENG-008's engagement.referrals and engagement.referral_attributions)
      expect(
        await ta().rows<{ tables: string; rows: string }>(
          `SELECT count(*)::text AS tables,
                  ((SELECT count(*) FROM engagement.notifications)
                   + (SELECT count(*) FROM engagement.preference_projections)
                   + (SELECT count(*) FROM engagement.reviews))::text AS rows
           FROM information_schema.tables WHERE table_schema = 'engagement'`,
        ),
      ).toEqual([{ tables: '14', rows: '0' }]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-ECO-001 D-25: a Wave 7 homeowner warranty and an Engagement template stored before the ecosystem foundation survive it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const foundation = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_ecosystem-foundation.sql'),
    );
    expect(foundation).toBeGreaterThan(0);
    const before = bundled.files.slice(0, foundation);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-ecosystem-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));
      expect(await ta().rows("SELECT to_regclass('ecosystem.partners') IS NULL AS absent")).toEqual(
        [{ absent: true }],
      );

      // the latest merged data, written by raw SQL: a homeowner's warranty on a property (Wave 7,
      // FIX-HOME-009) and an Engagement message template (Wave 7, FIX-ENG-001)
      const ids = {
        property: randomUUID(),
        warranty: randomUUID(),
        actor: randomUUID(),
        template: randomUUID(),
      };
      const statements: readonly (readonly [string, readonly (string | null)[]])[] = [
        [
          "INSERT INTO home.properties (id, household_id, status) VALUES ($1, $2, 'ACTIVE')",
          [ids.property, randomUUID()],
        ],
        [
          `INSERT INTO home.warranties (id, property_id, subject_type, provider_name, source_type,
             actor_type, actor_id) VALUES ($1, $2, 'property', 'Example Home Warranty', 'USER_PROVIDED', 'user', $3)`,
          [ids.warranty, ids.property, ids.actor],
        ],
        [
          `INSERT INTO engagement.message_templates (id, template_key, channel)
           VALUES ($1, 'UPGRADE_PROBE', 'IN_APP')`,
          [ids.template],
        ],
      ];
      for (const [sql, params] of statements) await ta().rows(sql, params);
      const snapshot = async () => ({
        properties: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM home.properties t WHERE id = $1',
          [ids.property],
        ),
        warranties: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM home.warranties t WHERE id = $1',
          [ids.warranty],
        ),
        message_templates: await ta().rows(
          // FIX-ENG-007 D-2: a later migration adds message_class (a stored template becomes
          // TRANSACTIONAL, asserted below); every other column is unchanged
          "SELECT to_jsonb(t) - 'message_class' AS row FROM engagement.message_templates t WHERE id = $1",
          [ids.template],
        ),
      });
      const stored = await snapshot();

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(foundation).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      // FIX-ENG-007 D-2: the template stored before the class existed is TRANSACTIONAL
      expect(
        await ta().rows<{ message_class: string }>(
          'SELECT message_class FROM engagement.message_templates WHERE id = $1',
          [ids.template],
        ),
      ).toEqual([{ message_class: 'TRANSACTIONAL' }]);
      // the ecosystem schema is created empty: nothing is seeded, backfilled or copied from a home (12
      // tables at the newest migration: FIX-ECO-004 adds attention_items)
      expect(
        await ta().rows<{ tables: string; rows: string }>(
          `SELECT count(*)::text AS tables,
                  ((SELECT count(*) FROM ecosystem.partners)
                   + (SELECT count(*) FROM ecosystem.integrations)
                   + (SELECT count(*) FROM ecosystem.partner_entitlements)
                   + (SELECT count(*) FROM ecosystem.external_identifiers)
                   + (SELECT count(*) FROM ecosystem.external_catalog_refs))::text AS rows
           FROM information_schema.tables WHERE table_schema = 'ecosystem'`,
        ),
      ).toEqual([{ tables: '12', rows: '0' }]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-GROW-001 D-25: a Wave 8 Operations case and an Ecosystem partner stored before the growth foundation survive it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const foundation = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_growth-foundation.sql'),
    );
    expect(foundation).toBeGreaterThan(0);
    const before = bundled.files.slice(0, foundation);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-growth-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));
      expect(await ta().rows("SELECT to_regclass('growth.campaigns') IS NULL AS absent")).toEqual([
        { absent: true },
      ]);

      // the latest merged data, written by raw SQL: an Operations case (Wave 8, FIX-OPS-001) and an
      // Ecosystem partner (FIX-ECO-001)
      const ids = { opsCase: randomUUID(), partner: randomUUID() };
      const statements: readonly (readonly [string, readonly (string | null)[]])[] = [
        [
          `INSERT INTO operations.ops_cases (id, case_kind, subject_type, subject_id, opened_at)
           VALUES ($1, 'UPGRADE_PROBE', 'WORK_ORDER', $2, now())`,
          [ids.opsCase, randomUUID()],
        ],
        [
          `INSERT INTO ecosystem.partners (id, partner_key, display_name)
           VALUES ($1, 'upgrade-probe', 'Upgrade probe partner')`,
          [ids.partner],
        ],
      ];
      for (const [sql, params] of statements) await ta().rows(sql, params);
      const snapshot = async () => ({
        ops_cases: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM operations.ops_cases t WHERE id = $1',
          [ids.opsCase],
        ),
        partners: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM ecosystem.partners t WHERE id = $1',
          [ids.partner],
        ),
      });
      const stored = await snapshot();

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(foundation).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      // the growth schema is created empty: no campaign, audience or person row is seeded or
      // backfilled from another domain
      expect(
        await ta().rows<{ tables: string; rows: string }>(
          `SELECT count(*)::text AS tables,
                  ((SELECT count(*) FROM growth.audience_definitions)
                   + (SELECT count(*) FROM growth.segments)
                   + (SELECT count(*) FROM growth.campaigns)
                   + (SELECT count(*) FROM growth.campaign_versions)
                   + (SELECT count(*) FROM growth.campaign_runs)
                   + (SELECT count(*) FROM growth.campaign_recipients)
                   + (SELECT count(*) FROM growth.attributions)
                   + (SELECT count(*) FROM growth.lifecycle_states)
                   + (SELECT count(*) FROM growth.erasure_intents))::text AS rows
           FROM information_schema.tables WHERE table_schema = 'growth'`,
        ),
      ).toEqual([{ tables: '13', rows: '0' }]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test('FIX-INT-001 D-21: a Wave 9 Growth campaign and a Wave 8 Operations case stored before the intelligence foundation survive it, with nothing pending and no drift', async () => {
    const internals = handleInternals(db());
    if (internals === undefined) throw new Error('the handle has no internals');
    const bundled = await readMigrationDirectory(defaultMigrationsDirectory());
    const foundation = bundled.files.findIndex((file) =>
      file.fileName.endsWith('_intelligence-foundation.sql'),
    );
    expect(foundation).toBeGreaterThan(0);
    const before = bundled.files.slice(0, foundation);
    const scratch = await mkdtemp(join(tmpdir(), 'fixora-migrations-before-intelligence-'));
    const bare = createDatabaseTestAdmin(db(), {
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    try {
      for (const file of before) await copyFile(file.path, join(scratch, file.fileName));
      await ta().tearDown();
      await bare.setUp();
      const run = (mode: 'apply' | 'plan', directory?: string) =>
        runMigrations({ driver: internals.driver, log: internals.log, mode, directory });
      const first = await run('apply', scratch);
      expect(first.applied.map((row) => row.version)).toEqual(before.map((file) => file.version));
      expect(
        await ta().rows("SELECT to_regclass('intelligence.event_projections') IS NULL AS absent"),
      ).toEqual([{ absent: true }]);

      // the latest merged data, written by raw SQL: a Growth campaign (Wave 9, FIX-GROW-001) and
      // an Operations case (Wave 8, FIX-OPS-001)
      const ids = { campaign: randomUUID(), opsCase: randomUUID() };
      const statements: readonly (readonly [string, readonly (string | null)[]])[] = [
        [
          `INSERT INTO growth.campaigns (id, campaign_type, display_name)
           VALUES ($1, 'SEASONAL_MAINTENANCE_REMINDER', 'Upgrade probe campaign')`,
          [ids.campaign],
        ],
        [
          `INSERT INTO operations.ops_cases (id, case_kind, subject_type, subject_id, opened_at)
           VALUES ($1, 'UPGRADE_PROBE', 'WORK_ORDER', $2, now())`,
          [ids.opsCase, randomUUID()],
        ],
      ];
      for (const [sql, params] of statements) await ta().rows(sql, params);
      const snapshot = async () => ({
        // the nullable decision columns FIX-GROW-002 adds after the foundation (expand only) are
        // left out: the stored row must survive, the new columns read NULL on it
        campaigns: await ta().rows(
          `SELECT to_jsonb(t) - ARRAY['created_by_user_id', 'validated_version_id',
                    'validated_by_user_id', 'validated_at', 'approved_version_id',
                    'approved_by_user_id', 'approved_at'] AS row
           FROM growth.campaigns t WHERE id = $1`,
          [ids.campaign],
        ),
        ops_cases: await ta().rows(
          'SELECT to_jsonb(t) AS row FROM operations.ops_cases t WHERE id = $1',
          [ids.opsCase],
        ),
      });
      const stored = await snapshot();

      const upgrade = await run('apply');
      expect(upgrade.applied.map((row) => row.version)).toEqual(
        bundled.files.slice(foundation).map((file) => file.version),
      );
      const plan = await run('plan');
      expect(plan.ledger_version).toBe(newest);
      expect(plan.pending).toEqual([]);
      expect(plan.applied).toEqual([]);
      expect(await snapshot()).toEqual(stored);
      // the intelligence schema is created empty: nothing is projected or backfilled from another
      // domain, and no metric is defined (OD-W9-13 placeholder)
      expect(
        await ta().rows<{ tables: string; rows: string }>(
          `SELECT count(*)::text AS tables,
                  ((SELECT count(*) FROM intelligence.event_projections)
                   + (SELECT count(*) FROM intelligence.analytics_facts)
                   + (SELECT count(*) FROM intelligence.metric_definitions)
                   + (SELECT count(*) FROM intelligence.metric_values)
                   + (SELECT count(*) FROM intelligence.metric_value_sources)
                   + (SELECT count(*) FROM intelligence.experiments)
                   + (SELECT count(*) FROM intelligence.experiment_assignments)
                   + (SELECT count(*) FROM intelligence.model_evaluations)
                   + (SELECT count(*) FROM intelligence.evaluation_links)
                   + (SELECT count(*) FROM intelligence.erasure_intents))::text AS rows
           FROM information_schema.tables WHERE table_schema = 'intelligence'`,
        ),
      ).toEqual([{ tables: '11', rows: '0' }]);
      await db().awaitMigrations({ waitMs: 0 });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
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
