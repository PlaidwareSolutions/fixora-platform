/**
 * FIX-DATA-006 (AC-01, AC-03): the CI rehearsal of the restore drill on a real PostgreSQL, through
 * the local transport (the client tools of the machine, the same scripts as the Railway transport).
 *
 *   DATABASE_URL=postgres://... node --test scripts/recovery/restore-drill.integration.mjs
 *   (root: pnpm test:integration:recovery, run by CI after pnpm test:integration --concurrency=1)
 *
 * Fails closed without `DATABASE_URL`, as every integration suite does; nothing is skipped. The
 * database it names is used only as the maintenance connection: each test creates its own synthetic
 * source database `restore_drill_src_<pid>_<n>` (outside the drill's name pattern and without its
 * marker), migrates it with the database package's CLI (`db:migrate`, all four runtime keys in the
 * child's environment), gives it synthetic rows and drops it by exact name in its own teardown; the
 * shared test database's schemas are untouched. Needs the built `platform/database/dist`.
 *
 * Client tools: the runner's own when their major equals the server's, otherwise the server major's
 * `postgres` image through docker (refused without docker); the first test prints which, with the
 * majors, as a test diagnostic. Proven here: a faithful restore passes; rows deleted or a ledger checksum altered in the scratch
 * database (hook `afterRestore`) is `RESTORE_DRILL_MISMATCH`; a checksum altered in the source
 * (drift), the newest ledger row deleted in the source (one pending) or the ledger dropped in the scratch
 * database (hook `afterCompare`) is `RESTORE_DRILL_MIGRATION`; a migration landing in the source
 * after the dump (hook `afterRestore`) is no mismatch, since step 4 compares against the source as
 * step 3 read it; a marked leftover is
 * `RESTORE_DRILL_STALE` until `cleanup` drops it; an unmarked one is refused by `cleanup`
 * (`RESTORE_DRILL_TARGET`) and survives; and no scratch database is ever left behind. The expected
 * ledger versions are derived from the bundled migration directory, and the expected table and row
 * counts are read from the synthetic source before the dump (FIX-ID-001 D16), so a new migration or
 * reference row changes no expectation here.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  DATABASE_CLI,
  LOCAL_RUNTIME,
  baseEnvironment,
  createLocalTransport,
  pgEnvironmentOf,
  runCleanup,
  runDrill,
} from './restore-drill.mjs';
import { APPROVED_SCHEMAS, DRILL_MARKER } from './restore-drill-rules.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The versions the bundled migration set carries, `0001` style, in order. */
const BUNDLED_VERSIONS = readdirSync(join(repoRoot, 'platform', 'database', 'migrations'))
  .map((name) => /^(\d{4})_[a-z0-9-]+\.sql$/.exec(name)?.[1])
  .filter((version) => version !== undefined)
  .sort();
const NEWEST = Number(BUNDLED_VERSIONS.at(-1));

const UNSET =
  'DATABASE_URL must name the integration-test PostgreSQL server (postgres://...); the restore drill rehearsal fails closed without it';

function serverUrl() {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  return raw;
}

/** The URL of another database on the same server. */
function urlOf(database) {
  const url = new URL(serverUrl());
  url.pathname = `/${database}`;
  return url.href;
}

/** Runs SQL with psql on `database` of the test server; throws (without output) on failure. */
function psql(database, sql) {
  const { env } = pgEnvironmentOf(urlOf(database));
  const result = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], {
    env,
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  if (result.status !== 0) {
    throw new Error(`psql on ${database} exited ${String(result.status)}`);
  }
  return result.stdout.trim();
}

/** The maintenance database: the one `DATABASE_URL` names. */
const maintenance = () => pgEnvironmentOf(serverUrl()).env.PGDATABASE;

/** Every database whose name starts `restore_drill_` on the server. */
const drillDatabases = () =>
  psql(
    maintenance(),
    "SELECT datname FROM pg_database WHERE datname LIKE 'restore\\_drill\\_%' ORDER BY datname;",
  )
    .split('\n')
    .filter(Boolean);

let sources = 0;
const created = new Set();

/** Creates, migrates and fills one synthetic source database; returns its name. */
function syntheticSource() {
  sources += 1;
  const name = `restore_drill_src_${String(process.pid)}_${String(sources)}`;
  psql(maintenance(), `CREATE DATABASE "${name}";`);
  created.add(name);
  const migrate = spawnSync(process.execPath, [join(repoRoot, DATABASE_CLI), 'migrate'], {
    cwd: repoRoot,
    env: { ...baseEnvironment(), ...LOCAL_RUNTIME, DATABASE_URL: urlOf(name) },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
  assert.equal(migrate.status, 0, 'db:migrate of the synthetic source failed');
  psql(
    name,
    [
      "INSERT INTO platform.audit_events (actor_type, actor_id, action, correlation_id) VALUES ('system', 'synthetic-1', 'drill.synthetic', 'c-1'), ('system', 'synthetic-2', 'drill.synthetic', 'c-2'), ('system', 'synthetic-3', 'drill.synthetic', 'c-3');",
      "INSERT INTO platform.idempotency_records (idempotency_key, operation, status) VALUES ('k-1', 'drill:synthetic', 'completed'), ('k-2', 'drill:synthetic', 'in_progress');",
      "INSERT INTO platform.job_failures (job_type, job_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id) VALUES ('drill-synthetic', 'j-1', 'SYNTHETIC', 1, now(), now(), 'c-4');",
    ].join('\n'),
  );
  return name;
}

const APPROVED_TABLES = `table_type = 'BASE TABLE' AND table_schema IN (${APPROVED_SCHEMAS.map((schema) => `'${schema}'`).join(', ')})`;

/**
 * What step 3 of the drill should read from `database`: the number of base tables in the approved
 * schemas and the sum of their exact row counts (the drill's own definition, D3 step 3).
 */
function counts(database) {
  const tables = Number(
    psql(database, `SELECT count(*) FROM information_schema.tables WHERE ${APPROVED_TABLES};`),
  );
  const rows = Number(
    psql(
      database,
      `SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint), 0) FROM information_schema.tables WHERE ${APPROVED_TABLES};`,
    ),
  );
  return { tables, rows };
}

/** Drops a database by its exact name (test-owned only). */
function dropExactly(name) {
  psql(maintenance(), `DROP DATABASE IF EXISTS "${name}" WITH (FORCE);`);
  created.delete(name);
}

/** One drill against `source`; returns the exit code and the parsed output. */
function drill(source, hooks = {}) {
  const lines = [];
  const code = runDrill({
    transport: createLocalTransport({ databaseUrl: urlOf(source), root: repoRoot }),
    environment: 'development',
    out: (text) => lines.push(text),
    drillCommit: 'unknown',
    hooks,
  });
  const records = lines.map((text) => JSON.parse(text));
  return {
    code,
    records,
    outcome: records.find((record) => record.event === 'outcome'),
    evidence: records.find((record) => record.event === 'evidence'),
    tooling: records.find((record) => record.event === 'tooling'),
  };
}

function cleanup(source) {
  const lines = [];
  const code = runCleanup({
    environment: 'development',
    transport: createLocalTransport({ databaseUrl: urlOf(source), root: repoRoot }),
    out: (text) => lines.push(text),
  });
  return { code, records: lines.map((text) => JSON.parse(text)) };
}

/** No scratch database (the drill's pattern) is on the server. */
const scratchDatabases = () =>
  drillDatabases().filter((name) => /^restore_drill_\d{12}$/.test(name));

describe('the restore drill on a real PostgreSQL (local transport)', () => {
  before(() => {
    serverUrl(); // fails closed
    assert.deepEqual(
      scratchDatabases(),
      [],
      'a restore_drill_<12 digits> database is already on the test server; drop it first',
    );
  });

  afterEach(() => {
    for (const name of [...created]) dropExactly(name);
  });

  after(() => {
    for (const name of [...created]) dropExactly(name);
    assert.deepEqual(scratchDatabases(), [], 'the drill left a scratch database behind');
  });

  test('restores a synthetic source, compares equal, plans up-to-date and drops the scratch database', (t) => {
    const source = syntheticSource();
    const expected = counts(source);
    const result = drill(source);
    // The client and server majors and how the tools ran (direct, or the server major's image
    // through docker), in the CI log whatever the outcome; no URL or password is in this record.
    t.diagnostic(`restore-drill tooling ${JSON.stringify(result.tooling ?? null)}`);
    assert.equal(result.code, 0, JSON.stringify({ tooling: result.tooling, ...result.outcome }));
    assert.equal(result.tooling.server_major, result.evidence.postgres_major);
    assert.ok(
      result.tooling.client_tools === 'direct' ||
        result.tooling.client_tools === `docker postgres:${String(result.tooling.server_major)}`,
    );
    assert.equal(result.outcome.result, 'passed');
    const evidence = result.evidence;
    assert.deepEqual(evidence.ledger_versions, BUNDLED_VERSIONS);
    // every base table of the approved schemas (the ledger, the platform tables, the domain tables)
    // and the sum of their rows (the ledger rows, the synthetic rows, the reference rows)
    assert.equal(evidence.tables_compared, expected.tables);
    assert.equal(evidence.rows_compared, expected.rows);
    assert.equal(expected.tables > 5, true);
    assert.equal(expected.rows >= BUNDLED_VERSIONS.length + 3 + 2 + 1, true);
    assert.deepEqual(evidence.migrate_plan, {
      result: 'up-to-date',
      ledger_present: true,
      pending_count: 0,
    });
    assert.equal(evidence.scratch_dropped, true);
    assert.equal(typeof evidence.logical_restore_ms, 'number');
    assert.equal(evidence.postgres_major >= 16, true);
    assert.deepEqual(scratchDatabases(), []);
    // the source is untouched: still its rows, and no marker
    assert.equal(psql(source, 'SELECT count(*) FROM platform.audit_events;'), '3');
    assert.equal(
      psql(
        maintenance(),
        `SELECT coalesce(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = '${source}';`,
      ),
      '',
    );
  });

  test('rows deleted in the scratch database after the restore are RESTORE_DRILL_MISMATCH', () => {
    const source = syntheticSource();
    const result = drill(source, {
      afterRestore: ({ scratch }) => psql(scratch, 'DELETE FROM platform.idempotency_records;'),
    });
    assert.equal(result.code, 1);
    assert.equal(result.outcome.code, 'RESTORE_DRILL_MISMATCH');
    assert.match(result.outcome.message, /platform\.idempotency_records/);
    assert.equal(result.evidence.scratch_dropped, true);
  });

  test('a ledger checksum altered in the scratch database is RESTORE_DRILL_MISMATCH', () => {
    const source = syntheticSource();
    const result = drill(source, {
      afterRestore: ({ scratch }) =>
        psql(
          scratch,
          "UPDATE platform.schema_versions SET checksum = 'tampered' WHERE version = 3;",
        ),
    });
    assert.equal(result.code, 1);
    assert.equal(result.outcome.code, 'RESTORE_DRILL_MISMATCH');
    assert.equal(result.evidence.scratch_dropped, true);
  });

  test('a ledger row added to the source after the dump is no mismatch: the copy is compared with step 3', () => {
    const source = syntheticSource();
    const result = drill(source, {
      afterRestore: () =>
        psql(
          source,
          `INSERT INTO platform.schema_versions (version, name, checksum) VALUES (${String(NEWEST + 1)}, 'synthetic-later', 'synthetic');`,
        ),
    });
    assert.equal(result.code, 0, JSON.stringify(result.outcome));
    assert.deepEqual(result.evidence.ledger_versions, BUNDLED_VERSIONS);
    assert.equal(result.evidence.scratch_dropped, true);
    // the source really did change
    assert.equal(
      psql(source, 'SELECT count(*) FROM platform.schema_versions;'),
      String(BUNDLED_VERSIONS.length + 1),
    );
  });

  test('a checksum altered in the source before the dump: both sides match, migrate --plan reports drift', () => {
    const source = syntheticSource();
    psql(source, "UPDATE platform.schema_versions SET checksum = 'tampered' WHERE version = 2;");
    const expected = counts(source);
    const result = drill(source);
    assert.equal(result.code, 1);
    assert.equal(result.outcome.code, 'RESTORE_DRILL_MIGRATION');
    assert.match(result.outcome.message, /drift/);
    assert.equal(result.evidence.tables_compared, expected.tables);
    assert.equal(result.evidence.scratch_dropped, true);
  });

  test('the newest ledger row deleted in the source: both sides match, one migration pending', () => {
    const source = syntheticSource();
    psql(source, `DELETE FROM platform.schema_versions WHERE version = ${String(NEWEST)};`);
    const result = drill(source);
    assert.equal(result.code, 1);
    assert.equal(result.outcome.code, 'RESTORE_DRILL_MIGRATION');
    assert.deepEqual(result.evidence.migrate_plan, {
      result: 'pending',
      ledger_present: true,
      pending_count: 1,
    });
    assert.equal(result.evidence.scratch_dropped, true);
  });

  test('the ledger dropped in the scratch database after the comparison is RESTORE_DRILL_MIGRATION', () => {
    const source = syntheticSource();
    const result = drill(source, {
      afterCompare: ({ scratch }) => psql(scratch, 'DROP TABLE platform.schema_versions;'),
    });
    assert.equal(result.code, 1);
    assert.equal(result.outcome.code, 'RESTORE_DRILL_MIGRATION');
    assert.equal(result.evidence.migrate_plan.ledger_present, false);
    assert.equal(result.evidence.scratch_dropped, true);
  });

  test('a marked leftover refuses the run (RESTORE_DRILL_STALE) until cleanup drops it', () => {
    const source = syntheticSource();
    const leftover = 'restore_drill_200001010000';
    psql(maintenance(), `CREATE DATABASE "${leftover}";`);
    created.add(leftover);
    psql(maintenance(), `COMMENT ON DATABASE "${leftover}" IS '${DRILL_MARKER}';`);
    const refused = drill(source);
    assert.equal(refused.code, 2);
    assert.equal(refused.outcome.code, 'RESTORE_DRILL_STALE');
    assert.equal(refused.evidence.scratch_dropped, false);
    const cleaned = cleanup(source);
    assert.equal(cleaned.code, 0);
    assert.deepEqual(
      cleaned.records
        .filter((record) => record.result === 'dropped')
        .map((record) => record.database),
      [leftover],
    );
    assert.deepEqual(scratchDatabases(), []);
    created.delete(leftover);
    assert.equal(drill(source).code, 0);
  });

  test('cleanup refuses an unmarked database matching the pattern (RESTORE_DRILL_TARGET) and leaves it', () => {
    const source = syntheticSource();
    const unmarked = 'restore_drill_200001010001';
    psql(maintenance(), `CREATE DATABASE "${unmarked}";`);
    created.add(unmarked);
    const result = cleanup(source);
    assert.equal(result.code, 2);
    const refused = result.records.find((record) => record.database === unmarked);
    assert.equal(refused.code, 'RESTORE_DRILL_TARGET');
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_TARGET');
    assert.deepEqual(scratchDatabases(), [unmarked]);
    // the test's own teardown drops it by its exact name
  });
});
