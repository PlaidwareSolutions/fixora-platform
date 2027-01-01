/**
 * FIX-DATA-006, decisions D3 to D6 - the pure rules of the non-production restore drill: the
 * scratch database's name and marker, the remote scripts each step runs, the parsing of the
 * drill's own `DRILL key=value` lines and of the one `database.migrate.plan` log line, the
 * comparisons, the refusal codes and the evidence record. Nothing here runs a command; the CLI
 * (`restore-drill.mjs`) does, through a transport.
 *
 * Every script is POSIX `sh`, run as `sh -s` with the script on stdin (or `sh -c`), wrapped in one
 * function so the shell reads the whole text before running any of it, with stdin closed for every
 * command it runs. It ends with `echo "DRILL step=N rc=$?"`: the transport's own exit code is never
 * trusted, and a missing `rc` line is inconclusive. SQL travels in quoted here-documents, so the
 * shell expands nothing inside it. A script never prints a connection string, a password, a host
 * name or row content; only the lines this module parses are ever read from its output, and a
 * `DRILL` line whose values are not plain identifiers is rejected, never printed.
 *
 * The scratch name is the only input that reaches a script, and every builder that takes it checks
 * it against `^restore_drill_\d{12}$` first, so no unchecked text reaches a shell. The drop script
 * checks the marker again inside the server, in the same statement that builds the `DROP`, so an
 * unmarked database is never dropped whatever the caller believed. Dependency-free.
 */
import { COMMAND_ENV } from '../railway/rules.mjs';

export const TAG = 'restore-drill';

/**
 * The environments the drill accepts (D2): `development` and `staging`; production never. A list of
 * its own, not `RAILWAY_ENVIRONMENTS`: that list names the environments a manifest may describe and
 * grows with FIX-DEP-003, while the owner's approval (OD-DATA-006-01) covers these two only.
 */
export const DRILL_ENVIRONMENTS = Object.freeze(['development', 'staging']);

/** The environments the drill refuses by name, whatever any list says (D2). */
export const REFUSED_ENVIRONMENTS = Object.freeze(['production']);

/** Whether the drill may run against `environment` (D2): on the list, and never production. */
export const isDrillEnvironment = (environment) =>
  typeof environment === 'string' &&
  !REFUSED_ENVIRONMENTS.includes(environment) &&
  DRILL_ENVIRONMENTS.includes(environment);

/** A scratch database the drill creates and may drop (D3, D4). */
export const SCRATCH_PATTERN = /^restore_drill_\d{12}$/;

/** The marker every scratch database carries (`COMMENT ON DATABASE`); the drop requires it (D4). */
export const DRILL_MARKER = 'fixora restore drill FIX-DATA-006';

/** The id of one Production run (FIX-PROD-001): its marker carries it, so only that run's copy goes. */
export function assertRunId(runId) {
  if (typeof runId !== 'string' || !/^[0-9a-f]{32}$/.test(runId)) {
    throw new DrillError('RESTORE_DRILL_TARGET', 'the run id is not 32 hexadecimal digits');
  }
  return runId;
}

/** The marker of the scratch database of one Production run. */
export const productionMarker = (runId) =>
  `fixora restore drill FIX-PROD-001 run ${assertRunId(runId)}`;

/** A marker the scripts may carry: one of the two forms above, so no unchecked text reaches SQL. */
function assertMarker(marker) {
  if (
    marker !== DRILL_MARKER &&
    !/^fixora restore drill FIX-PROD-001 run [0-9a-f]{32}$/.test(marker)
  )
    throw new DrillError('RESTORE_DRILL_TARGET', 'the scratch marker is not one of the drill');
  return marker;
}

/** Per-step timeout (D5; an engineering choice listed in OD-DATA-006-07). */
export const STEP_TIMEOUT_MS = 600_000;

/** The image working directory of `fixora-api` (D3; unconfirmed until the first live run). */
export const DEFAULT_API_WORKDIR = '/app';

/** The services the Railway transport reaches over `railway ssh` (D3). */
export const DATABASE_SERVICE = 'postgres';
export const API_SERVICE = 'fixora-api';

/** The services whose deployment must be idle before a run (D3 step 1). */
export const WATCHED_SERVICES = Object.freeze(['fixora-api', 'fixora-worker']);

/** Railway deployment statuses: settled ones, and ones meaning a deployment is under way. */
export const SETTLED_STATUSES = Object.freeze([
  'SUCCESS',
  'FAILED',
  'CRASHED',
  'REMOVED',
  'SKIPPED',
  'SLEEPING',
]);
export const IN_PROGRESS_STATUSES = Object.freeze([
  'BUILDING',
  'DEPLOYING',
  'INITIALIZING',
  'QUEUED',
  'WAITING',
  'REMOVING',
  'NEEDS_APPROVAL',
]);

/**
 * The fourteen approved schemas (Data Architecture section 3), whose tables the drill counts; a
 * transcription of `SCHEMA_NAMES` in `platform/database/src/schemas.ts`, held equal by the test.
 */
export const APPROVED_SCHEMAS = Object.freeze([
  'identity',
  'home',
  'diagnosis',
  'supply',
  'fulfillment',
  'service',
  'commerce',
  'risk',
  'engagement',
  'growth',
  'operations',
  'intelligence',
  'ecosystem',
  'platform',
]);

/** The label the evidence record carries with the restore duration (D6). */
export const LOGICAL_RESTORE_LABEL = 'logical restore duration, not an RTO measurement';

/** The refusal and failure codes (D4) and the exit code of each. */
export const DRILL_CODES = Object.freeze({
  RESTORE_DRILL_ENVIRONMENT: 2,
  RESTORE_DRILL_TARGET: 2,
  RESTORE_DRILL_CONFIRMATION: 2,
  RESTORE_DRILL_LIVE: 2,
  RESTORE_DRILL_STALE: 2,
  RESTORE_DRILL_TOOLING: 2,
  RESTORE_DRILL_DEPLOYING: 2,
  RESTORE_DRILL_INCONCLUSIVE: 2,
  RESTORE_DRILL_MISMATCH: 1,
  RESTORE_DRILL_MIGRATION: 1,
});

/**
 * The code a refusal of the existing link guard (`scripts/railway/apply.mjs`, FIX-DEP-001 D1) is
 * reported under; the guard and its message are reused unchanged.
 */
export const LINK_GUARD_CODE = 'RAILWAY_LINK_GUARD';

/** The drill's steps (D3), by number. */
export const STEPS = Object.freeze({
  1: 'preflight',
  2: 'create',
  3: 'restore',
  4: 'compare',
  5: 'migrate-plan',
  6: 'drop',
});

/** A refusal or failure with its stable code; its message never carries a value from output. */
export class DrillError extends Error {
  constructor(code, message) {
    super(message);
    if (!Object.hasOwn(DRILL_CODES, code)) throw new TypeError(`unknown drill code ${code}`);
    this.code = code;
    this.exitCode = DRILL_CODES[code];
  }
}

const pad = (value, width = 2) => String(value).padStart(width, '0');

/** `restore_drill_<YYYYMMDDHHMM>` of a `Date`, in UTC (D3 step 2). */
export function scratchNameAt(date) {
  const stamp = `${String(date.getUTCFullYear())}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`;
  return `restore_drill_${stamp}`;
}

/** Throws `RESTORE_DRILL_TARGET` unless `name` is a scratch name (D4). */
export function assertScratchName(name) {
  if (typeof name !== 'string' || !SCRATCH_PATTERN.test(name)) {
    throw new DrillError(
      'RESTORE_DRILL_TARGET',
      'the scratch database name does not match restore_drill_<12 digits>; nothing was run against it',
    );
  }
  return name;
}

/** Throws `RESTORE_DRILL_TARGET` unless `name` is a scratch name other than the source's (D4). */
export function checkTarget(name, source) {
  assertScratchName(name);
  if (name === source) {
    throw new DrillError(
      'RESTORE_DRILL_TARGET',
      "the scratch database name is the source database's name; nothing was run against it",
    );
  }
  return name;
}

/** An absolute image path with plain characters only (it reaches the `fixora-api` script). */
export function assertWorkdir(path) {
  if (typeof path !== 'string' || !/^\/[A-Za-z0-9_./-]{0,200}$/.test(path) || path.includes('..')) {
    throw new DrillError(
      'RESTORE_DRILL_TARGET',
      'the fixora-api working directory is not a plain absolute path',
    );
  }
  return path;
}

// ---------------------------------------------------------------------------------------------
// The scripts
// ---------------------------------------------------------------------------------------------

/** One step's script: a function the shell reads whole, run with stdin closed, then its rc line. */
function wrap(step, body) {
  return [
    'drill() {',
    body.trimEnd(),
    '}',
    'drill </dev/null',
    `echo "DRILL step=${String(step)} rc=$?"`,
    '',
  ].join('\n');
}

/** A psql run whose SQL is a quoted here-document; `extra` adds options such as `--dbname`. */
function psql(sql, { extra = '', onError }) {
  const options = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', extra]
    .filter(Boolean)
    .join(' ');
  return [`  psql ${options} <<'SQL' || return ${String(onError)}`, sql.trim(), 'SQL'].join('\n');
}

const schemaList = APPROVED_SCHEMAS.map((schema) => `'${schema}'`).join(', ');

/**
 * The exact row count of every table in the approved schemas, one line per table, and the number
 * of tables, so a lost line is seen (D3 step 3). Read-only: `count(*)` through `query_to_xml`.
 */
function countSql(phase) {
  const where = `table_type = 'BASE TABLE' AND table_schema IN (${schemaList})`;
  return [
    `SELECT 'DRILL tables=' || count(*) || ' phase=${phase}' FROM information_schema.tables WHERE ${where};`,
    `SELECT 'DRILL table=' || format('%I.%I', table_schema, table_name) || ' phase=${phase} rows=' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE ${where} ORDER BY 1;`,
  ].join('\n');
}

/** The ledger rows (versions and checksums) of the connected database, or `present=no` (D3 step 4). */
function ledgerSql(side) {
  return [
    "SELECT to_regclass('platform.schema_versions') IS NOT NULL AS drill_ledger_present \\gset",
    '\\if :drill_ledger_present',
    `SELECT 'DRILL ledger=${side} present=yes';`,
    `SELECT 'DRILL ledger=${side} version=' || version || ' checksum=' || checksum FROM platform.schema_versions ORDER BY version;`,
    '\\else',
    `SELECT 'DRILL ledger=${side} present=no';`,
    '\\endif',
  ].join('\n');
}

/**
 * Production only (FIX-PROD-001): stops the session unless it is on the server the preflight proved
 * to be the restored copy, and still nothing follows that server. First in every session that writes,
 * so a name that starts to lead to another server in between changes nothing there. A Production
 * marker without a server is refused: no script of a Production run is ever built without this.
 */
function sameServerSql({ marker, server }) {
  if (server === undefined) {
    if (marker === DRILL_MARKER) return [];
    throw new DrillError(
      'RESTORE_DRILL_TARGET',
      'a script of a Production run needs the server that was proven to be the restored copy',
    );
  }
  if (!/^\d{1,20}$/.test(server.system) || !/^\d{1,20}$/.test(server.started)) {
    throw new DrillError('RESTORE_DRILL_TARGET', 'the server identity is not two plain numbers');
  }
  return [
    `DO $guard$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_control_system() WHERE system_identifier = ${server.system} AND ${STARTED} = ${server.started}) THEN RAISE EXCEPTION 'another server'; END IF; IF EXISTS (SELECT 1 FROM pg_stat_replication) OR EXISTS (${PHYSICAL_SLOTS}) THEN RAISE EXCEPTION 'followed'; END IF; END $guard$;`,
  ];
}

/** What a follower that reads the server's log reserves there; it stays while the follower is away. */
const PHYSICAL_SLOTS = "SELECT 1 FROM pg_replication_slots WHERE slot_type = 'physical'";

/**
 * Stops the session unless it is connected to the scratch database of this run: the name and the
 * marker together. First in the session that restores into it, in every environment.
 */
const scratchOnlySql = (name, marker) =>
  `DO $guard$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = current_database() AND datname = '${name}' AND shobj_description(oid, 'pg_database') = '${marker}') THEN RAISE EXCEPTION 'not the scratch database'; END IF; END $guard$;`;

/** The start of the server process in microseconds: two servers never share it, one always has it. */
const STARTED = '(extract(epoch from pg_postmaster_start_time()) * 1000000)::bigint';

/**
 * Production only: who a server is, and whether anything else uses it or copies what is written to it.
 * Reads, and nothing else. Every login may count the rows of `pg_stat_replication`
 * and `pg_replication_slots`.
 */
export function identityScript() {
  const body = [
    '  echo "DRILL probe=ok"',
    psql(
      [
        "SELECT 'DRILL system=' || system_identifier FROM pg_control_system();",
        `SELECT 'DRILL started=' || ${STARTED};`,
        "SELECT 'DRILL database=' || current_database();",
        "SELECT 'DRILL recovery=' || CASE WHEN pg_is_in_recovery() THEN 'yes' ELSE 'no' END;",
        "SELECT 'DRILL sessions=' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname IS NOT NULL AND coalesce(backend_type, 'client backend') = 'client backend';",
        "SELECT 'DRILL followers=' || count(*) FROM pg_stat_replication;",
        `SELECT 'DRILL slots=' || count(*) FROM (${PHYSICAL_SLOTS}) AS slot;`,
      ].join('\n'),
      { onError: 10 },
    ),
  ].join('\n');
  return wrap(1, body);
}

/** What `identityScript` said; a missing or repeated value is left out, which the rules refuse. */
export function identityOf(records) {
  const one = (key) => {
    const values = records.filter((record) => Object.hasOwn(record, key));
    return values.length === 1 ? values[0][key] : undefined;
  };
  return Object.fromEntries(
    ['system', 'started', 'database', 'recovery', 'sessions', 'followers', 'slots'].map((key) => [
      key,
      one(key),
    ]),
  );
}

/** The leftover scratch databases on the server, each with whether it carries the marker. */
const leftoverSql = (marker) =>
  `SELECT 'DRILL leftover=' || datname || ' marked=' || CASE WHEN shobj_description(oid, 'pg_database') = '${assertMarker(marker)}' THEN 'yes' ELSE 'no' END FROM pg_database WHERE datname ~ '^restore_drill_[0-9]{12}$' ORDER BY datname;`;

/**
 * Step 1 on the database side: the probe, the client tools and their majors, the server's major,
 * the source database's name and every leftover scratch database (D3 step 1).
 */
export function preflightScript({ marker = DRILL_MARKER } = {}) {
  const body = [
    '  echo "DRILL probe=ok"',
    '  for tool in psql pg_dump pg_restore; do',
    '    command -v "$tool" >/dev/null 2>&1 || echo "DRILL tool_missing=$tool"',
    '  done',
    `  dump_major=$(pg_dump --version 2>/dev/null | sed -n 's/^[^0-9]*\\([0-9][0-9]*\\).*/\\1/p' | head -n 1)`,
    `  restore_major=$(pg_restore --version 2>/dev/null | sed -n 's/^[^0-9]*\\([0-9][0-9]*\\).*/\\1/p' | head -n 1)`,
    '  echo "DRILL dump_major=${dump_major:-none} restore_major=${restore_major:-none}"',
    psql(
      [
        "SELECT 'DRILL server_major=' || (current_setting('server_version_num')::int / 10000);",
        "SELECT 'DRILL source=' || current_database();",
        leftoverSql(marker),
      ].join('\n'),
      { onError: 10 },
    ),
  ].join('\n');
  return wrap(1, body);
}

/** Cleanup's listing: the probe and every leftover scratch database (D4, `cleanup`). */
export function leftoverScript({ marker = DRILL_MARKER } = {}) {
  const body = [
    '  echo "DRILL probe=ok"',
    psql(["SELECT 'DRILL source=' || current_database();", leftoverSql(marker)].join('\n'), {
      onError: 10,
    }),
  ].join('\n');
  return wrap(1, body);
}

/** Step 1 on `fixora-api` (Railway transport): probe, deployed commit, working directory and pnpm. */
export function apiPreflightScript(workdir = DEFAULT_API_WORKDIR) {
  assertWorkdir(workdir);
  const body = [
    '  echo "DRILL probe=ok"',
    '  echo "DRILL commit=${RAILWAY_GIT_COMMIT_SHA:-none}"',
    `  if [ -d '${workdir}' ] && command -v pnpm >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then`,
    '    echo "DRILL api_tools=ok"',
    '  else',
    '    echo "DRILL api_tools=missing"',
    '  fi',
    // Step 5 rewrites this URL to the scratch name; it must be there and parse (never printed).
    `  if command -v node >/dev/null 2>&1 && node -e 'new URL(process.env.DATABASE_URL)' >/dev/null 2>&1; then`,
    '    echo "DRILL api_database_url=ok"',
    '  else',
    '    echo "DRILL api_database_url=unreadable"',
    '  fi',
  ].join('\n');
  return wrap(1, body);
}

/** Step 2: create the scratch database from `template0` and mark it (D3 step 2). */
export function createScript(name, { marker = DRILL_MARKER, server } = {}) {
  assertScratchName(name);
  assertMarker(marker);
  const body = psql(
    [
      ...sameServerSql({ marker, server }),
      `CREATE DATABASE "${name}" TEMPLATE template0;`,
      `COMMENT ON DATABASE "${name}" IS '${marker}';`,
    ].join('\n'),
    { onError: 20 },
  );
  return wrap(2, body);
}

/**
 * Step 3: the source's counts and ledger, then `pg_dump --format=custom --no-owner` of the source,
 * turned into SQL by `pg_restore --no-owner --file=-` and run by one `psql` session on the scratch
 * database, timed on the server's clock, then the source's counts and ledger again (D3 step 3). That
 * session checks the server and the marker before it reads the first line of the dump, keeps its
 * connection to the end (a `psql` that reads a script never connects again by itself) and stops at the
 * first error, so nothing of the dump is written anywhere else. Step 4 compares the scratch database
 * against what is read here, never against the live source, so a change to the source after the dump
 * is never a mismatch. The statuses of the first two programs are kept in files, since POSIX `sh` has
 * no `pipefail`.
 */
export function restoreScript(name, { marker = DRILL_MARKER, server } = {}) {
  assertScratchName(name);
  assertMarker(marker);
  const body = [
    psql(
      [
        ...sameServerSql({ marker, server }),
        countSql('before'),
        ledgerSql('before'),
        "SELECT 'DRILL restore_start_ms=' || (extract(epoch from clock_timestamp()) * 1000)::bigint;",
      ].join('\n'),
      { onError: 30 },
    ),
    '  status=$(mktemp -d) || return 31',
    '  {',
    "    cat <<'SQL'",
    ...sameServerSql({ marker, server }),
    scratchOnlySql(name, marker),
    'SQL',
    '    { pg_dump --format=custom --no-owner; echo "$?" > "$status/dump"; } | pg_restore --no-owner --exit-on-error --file=-',
    '    echo "$?" > "$status/script"',
    `  } | psql -X -q -A -t -v ON_ERROR_STOP=1 --dbname='${name}' >/dev/null`,
    '  restore_rc=$?',
    '  dump_rc=$(cat "$status/dump")',
    '  script_rc=$(cat "$status/script")',
    '  rm -rf "$status"',
    '  echo "DRILL dump_rc=${dump_rc:-none} script_rc=${script_rc:-none} restore_rc=$restore_rc"',
    psql(
      [
        "SELECT 'DRILL restore_end_ms=' || (extract(epoch from clock_timestamp()) * 1000)::bigint;",
        countSql('after'),
        ledgerSql('after'),
      ].join('\n'),
      { onError: 32 },
    ),
    '  [ "$dump_rc" = 0 ] && [ "$script_rc" = 0 ] && [ "$restore_rc" = 0 ] || return 33',
  ].join('\n');
  return wrap(3, body);
}

/**
 * Step 4: the scratch database's ledger and counts (D3 step 4); the source side is step 3's, read
 * before and after the dump, so nothing of the source is read here.
 */
export function compareScript(name) {
  assertScratchName(name);
  const body = psql([ledgerSql('scratch'), countSql('scratch')].join('\n'), {
    extra: `--dbname='${name}'`,
    onError: 41,
  });
  return wrap(4, body);
}

/** The line step 5 prints just before `migrate --plan` starts; without it, its rc is the wrapper's. */
export const MIGRATE_STARTED = 'DRILL migrate_started=yes';

/**
 * Step 5 on `fixora-api` (Railway transport): `migrate --plan` against the scratch database, in the
 * image's working directory, with the command prefix of `rules.mjs` (`COMMAND_ENV`). The container's
 * `DATABASE_URL` is rewritten to the scratch name inside the container and never printed (D3). The
 * wrapper's own failures (125: no working directory; 126: the URL cannot be rewritten; 124: the
 * container has a migration login) come before `MIGRATE_STARTED`, so they are inconclusive, never
 * `RESTORE_DRILL_MIGRATION`. `migrate` prefers `DATABASE_MIGRATION_URL` (FIX-DEP-008 D-2), which still
 * names the live database: with it set, the plan would be read there and pass for the copy's.
 */
export function railwayMigrateScript(name, workdir = DEFAULT_API_WORKDIR) {
  assertScratchName(name);
  assertWorkdir(workdir);
  const body = [
    `  cd '${workdir}' || return 125`,
    '  echo "DRILL commit=${RAILWAY_GIT_COMMIT_SHA:-none}"',
    '  [ -z "${DATABASE_MIGRATION_URL:-}" ] || return 124',
    `  scratch_url=$(node -e 'const u = new URL(process.env.DATABASE_URL); u.pathname = "/${name}"; process.stdout.write(u.href)') || return 126`,
    '  [ -n "$scratch_url" ] || return 126',
    `  echo "${MIGRATE_STARTED}"`,
    `  ${COMMAND_ENV} DATABASE_URL="$scratch_url" pnpm --filter @fixora/platform-database db:migrate --plan`,
  ].join('\n');
  return wrap(5, body);
}

/**
 * Step 5 on the local transport: the database package's CLI (what `db:migrate` runs) with
 * `--plan`; the runtime keys and the scratch `DATABASE_URL` come from the child's environment.
 */
export function localMigrateScript() {
  return wrap(
    5,
    [`  echo "${MIGRATE_STARTED}"`, '  "$DRILL_NODE" "$DRILL_DATABASE_CLI" migrate --plan'].join(
      '\n',
    ),
  );
}

/**
 * Step 6: report whether the database carries the marker, then drop it `WITH (FORCE)` only if its
 * name matches the pattern, it carries the marker and it is not the connected database; the check
 * and the drop are one statement on the server (`\gexec`). Then report whether it remains (D4).
 */
export function dropScript(name, { marker = DRILL_MARKER, server } = {}) {
  assertScratchName(name);
  assertMarker(marker);
  const body = psql(
    [
      ...sameServerSql({ marker, server }),
      `SELECT 'DRILL target=' || CASE WHEN shobj_description(oid, 'pg_database') = '${marker}' THEN 'marked' ELSE 'unmarked' END FROM pg_database WHERE datname = '${name}';`,
      `SELECT format('DROP DATABASE %I WITH (FORCE)', datname) FROM pg_database WHERE datname = '${name}' AND datname ~ '^restore_drill_[0-9]{12}$' AND shobj_description(oid, 'pg_database') = '${marker}' AND datname <> current_database() \\gexec`,
      `SELECT 'DRILL remaining=' || count(*) FROM pg_database WHERE datname = '${name}';`,
    ].join('\n'),
    { onError: 60 },
  );
  return wrap(6, body);
}

/**
 * `text` as one single-quoted word of a POSIX shell, each `'` written `'\''`: the form a remote
 * shell parses back into exactly `text` (the `--delivery argument` command string, D3).
 */
export const shellQuote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/**
 * The one quoted remote command string of `--delivery argument` (D3): `sh -c '<script>'`. An SSH
 * client joins the words of a remote command with spaces and the remote login shell parses the
 * result again, so the script must reach it quoted; sent bare, its first line is a syntax error.
 */
export const remoteCommand = (script) => `sh -c ${shellQuote(script)}`;

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

const DRILL_LINE = /^DRILL(?: [a-z_]+=[A-Za-z0-9_.:-]{1,128})+$/;

/**
 * The drill's own lines of a step's output: `records`, one object per `DRILL key=value ...` line,
 * and `rejected`, the number of lines starting `DRILL ` whose values are not plain identifiers.
 * Nothing else of the output is kept.
 */
export function parseDrillOutput(text) {
  const records = [];
  let rejected = 0;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.startsWith('DRILL ')) continue;
    if (!DRILL_LINE.test(line)) {
      rejected += 1;
      continue;
    }
    const record = {};
    for (const pair of line.slice('DRILL '.length).split(' ')) {
      const at = pair.indexOf('=');
      record[pair.slice(0, at)] = pair.slice(at + 1);
    }
    records.push(record);
  }
  return { records, rejected };
}

/** The first value of `key` among the records, or `undefined`. */
export const valueOf = (records, key) =>
  records.find((record) => Object.hasOwn(record, key))?.[key];

/**
 * A step's output checked for completeness: the transport did not time out, every `DRILL` line was
 * readable, and the step's `rc` line is there. Returns the parsed records and the step's `rc`
 * (the transport's own exit code is never read). Throws `RESTORE_DRILL_INCONCLUSIVE` otherwise.
 */
export function stepOutput(step, result, { probe = false } = {}) {
  const label = `step ${String(step)} (${STEPS[step]})`;
  if (result?.timedOut) {
    throw new DrillError('RESTORE_DRILL_INCONCLUSIVE', `${label} passed its timeout`);
  }
  const { records, rejected } = parseDrillOutput(result?.stdout);
  if (rejected > 0) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      `${label} printed ${String(rejected)} DRILL line(s) that could not be read`,
    );
  }
  if (probe && valueOf(records, 'probe') !== 'ok') {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      `${label}: the probe line is missing; the remote side did not run the script`,
    );
  }
  const rcLine = records.find(
    (record) => record.step === String(step) && Object.hasOwn(record, 'rc'),
  );
  if (rcLine === undefined || !/^\d{1,3}$/.test(rcLine.rc)) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      `${label}: its DRILL step=${String(step)} rc= line is missing`,
    );
  }
  return { records, rc: Number(rcLine.rc) };
}

const majorOf = (value) => (/^\d{1,3}$/.test(value ?? '') ? Number(value) : undefined);

/** The server's and the two client tools' majors as step 1 reported them; `null` when unreadable. */
export function clientMajorsOf(records) {
  return {
    server: majorOf(valueOf(records, 'server_major')) ?? null,
    dump: majorOf(valueOf(records, 'dump_major')) ?? null,
    restore: majorOf(valueOf(records, 'restore_major')) ?? null,
  };
}

/**
 * The client tools against the server (D4 `RESTORE_DRILL_TOOLING`) and how they run: every tool
 * present and each major readable, then by `rule`:
 * - `exact` (the Railway transport): each client major equal to the server's, run directly;
 * - `local` (the local and CI transport): equal majors run directly; any other major (newer or
 *   older) runs the same tools from the server major's `postgres` image through docker
 *   (`client: 'container'`, `containerToolsPrelude`), because a dump or restore across majors is
 *   not reliable (`pg_restore` 17 and later writes `SET transaction_timeout`, which a 16 server
 *   rejects); if `containerAvailable()` is not true, it is refused.
 * `containerAvailable` is only called when the majors differ. Returns
 * `{ server, dump, restore, client }`, `client` being `direct` or `container`.
 */
export function selectClientTools(records, rule, { containerAvailable } = {}) {
  const missing = records.filter((record) => Object.hasOwn(record, 'tool_missing'));
  if (missing.length > 0) {
    throw new DrillError(
      'RESTORE_DRILL_TOOLING',
      `client tool(s) missing: ${missing.map((record) => record.tool_missing).join(', ')}`,
    );
  }
  const { server, dump, restore } = clientMajorsOf(records);
  if (server === null) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      "the server's major version was not reported",
    );
  }
  if (dump === null || restore === null) {
    throw new DrillError(
      'RESTORE_DRILL_TOOLING',
      'the pg_dump or pg_restore version is unreadable',
    );
  }
  const majors = { server, dump, restore };
  if (dump === server && restore === server) return { ...majors, client: 'direct' };
  const against = `client tools ${String(dump)}/${String(restore)} against server ${String(server)}`;
  if (rule === 'local') {
    if (containerAvailable?.() === true) return { ...majors, client: 'container' };
    throw new DrillError(
      'RESTORE_DRILL_TOOLING',
      `${against}: the local transport needs the server's major, or docker to run them from the ${clientImageOf(server)} image, and docker is unavailable`,
    );
  }
  throw new DrillError(
    'RESTORE_DRILL_TOOLING',
    `${against}: the Railway transport needs exactly the server's major`,
  );
}

/** The image whose client tools match a server major (the local transport's container path). */
export function clientImageOf(server) {
  if (!Number.isInteger(server) || server < 1 || server > 999) {
    throw new DrillError('RESTORE_DRILL_TOOLING', 'the server major is not a plain number');
  }
  return `postgres:${String(server)}`;
}

/** The libpq variables the container path passes by name (`docker run -e NAME`), never by value. */
export const CONTAINER_PG_VARIABLES = Object.freeze([
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGDATABASE',
  'PGPASSWORD',
  'PGCONNECT_TIMEOUT',
  'PGSSLMODE',
]);

/**
 * The local transport's container path: shell functions named `pg_dump`, `pg_restore` and `psql`, put
 * before a step's script, so the script's own calls run the tools of `postgres:<server>` through
 * `docker run --rm --network host` instead of the runner's. The connection reaches the container
 * as variable names only (`-e PGHOST`, never `-e PGHOST=value`), so no value is on a command line;
 * `pg_restore` and `psql` read stdin (`-i`). `psql` is one of them because it runs the SQL that
 * `pg_restore` writes, which only a `psql` of the same release is sure to understand. The image name is the only interpolated text.
 */
export function containerToolsPrelude(server) {
  const image = clientImageOf(server);
  const variables = CONTAINER_PG_VARIABLES.map((name) => `-e ${name}`).join(' ');
  return [
    `pg_dump() { docker run --rm --network host ${variables} '${image}' pg_dump "$@"; }`,
    `pg_restore() { docker run --rm -i --network host ${variables} '${image}' pg_restore "$@"; }`,
    `psql() { docker run --rm -i --network host ${variables} '${image}' psql "$@"; }`,
    '',
  ].join('\n');
}

/** The leftover scratch databases of a listing: `{ name, marked }`; names checked by the pattern. */
export function leftoversOf(records) {
  return records
    .filter((record) => Object.hasOwn(record, 'leftover'))
    .map((record) => ({ name: record.leftover, marked: record.marked === 'yes' }));
}

/** `{ table: rows }` of one phase's count lines, checked against its `tables` line. */
export function countsOf(records, phase) {
  const declared = records.find(
    (record) => record.phase === phase && Object.hasOwn(record, 'tables'),
  );
  const lines = records.filter(
    (record) =>
      record.phase === phase && Object.hasOwn(record, 'table') && Object.hasOwn(record, 'rows'),
  );
  const counts = {};
  for (const line of lines) {
    if (!/^\d+$/.test(line.rows) || Object.hasOwn(counts, line.table)) {
      throw new DrillError('RESTORE_DRILL_INCONCLUSIVE', `a ${phase} row count cannot be read`);
    }
    counts[line.table] = Number(line.rows);
  }
  if (declared === undefined || Number(declared.tables) !== Object.keys(counts).length) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      `the ${phase} counts are incomplete: ${String(Object.keys(counts).length)} table line(s) for ${declared === undefined ? 'an unreported number of' : declared.tables} table(s)`,
    );
  }
  return counts;
}

/** The ledger of one side: `{ present, rows: [{ version, checksum }] }`. */
export function ledgerOf(records, side) {
  const own = records.filter((record) => record.ledger === side);
  const present = own.filter((record) => Object.hasOwn(record, 'present'));
  if (present.length !== 1) {
    throw new DrillError('RESTORE_DRILL_INCONCLUSIVE', `the ${side} ledger was not reported`);
  }
  const rows = own
    .filter((record) => Object.hasOwn(record, 'version'))
    .map((record) => ({ version: record.version, checksum: record.checksum ?? null }));
  return { present: present[0].present === 'yes', rows };
}

/** Two `{ table: rows }` maps that differ: the tables named, never their content. */
function differingTables(expected, actual) {
  const tables = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...tables].filter((table) => expected[table] !== actual[table]).sort();
}

/**
 * The before-and-after source counts and ledger (D3 step 3), each `{ counts, ledger }`: a change
 * means a write or a migration landed during the dump, so the run is inconclusive (exit 2, retry),
 * never a mismatch.
 */
export function checkSourceSteady(before, after) {
  const changed = differingTables(before.counts, after.counts);
  if (changed.length > 0) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      `the source changed during the dump (${String(changed.length)} table(s): ${changed.join(', ')}); run the drill again`,
    );
  }
  if (ledgerKey(before.ledger) !== ledgerKey(after.ledger)) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      "the source's platform.schema_versions rows changed during the dump (a migration ran); run the drill again",
    );
  }
}

const ledgerKey = (ledger) => JSON.stringify([ledger.present, ledger.rows]);

/**
 * Source against scratch (D3 step 4): the ledger rows exact, and every table's row count, both
 * against the source as step 3 read it. Returns what was compared.
 */
export function compareRestore({ source, scratch, sourceLedger, scratchLedger }) {
  if (ledgerKey(sourceLedger) !== ledgerKey(scratchLedger)) {
    throw new DrillError(
      'RESTORE_DRILL_MISMATCH',
      'the platform.schema_versions rows of the scratch database differ from the source',
    );
  }
  const differing = differingTables(source, scratch);
  if (differing.length > 0) {
    throw new DrillError(
      'RESTORE_DRILL_MISMATCH',
      `row counts differ between source and scratch in ${String(differing.length)} table(s): ${differing.join(', ')}`,
    );
  }
  return {
    tables: Object.keys(source).length,
    rows: Object.values(source).reduce((sum, rows) => sum + rows, 0),
    ledgerVersions: sourceLedger.rows.map((row) => row.version.padStart(4, '0')),
  };
}

/**
 * The one `operation: "database.migrate.plan"` JSON line of step 5's output, its fields only, or
 * `undefined`; `drift` when a `database.migrate.run` failure names `DATABASE_MIGRATION_DRIFT`.
 * Every other line is discarded.
 */
export function parseMigrateOutput(text) {
  const plans = [];
  let drift = false;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trimStart().startsWith('{')) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.operation === 'database.migrate.plan') {
      plans.push({
        result: typeof record.result === 'string' ? record.result : undefined,
        ledgerPresent: record.ledger_present,
        pendingCount: record.pending_count,
      });
    } else if (
      record?.operation === 'database.migrate.run' &&
      record?.error_code === 'DATABASE_MIGRATION_DRIFT'
    ) {
      drift = true;
    }
  }
  return { plan: plans.length === 1 ? plans[0] : undefined, plans: plans.length, drift };
}

/**
 * Step 5's verdict (D3): exit 0 with `up-to-date`, the ledger present and nothing pending passes;
 * a non-zero exit (drift among them), a pending migration or a missing ledger is
 * `RESTORE_DRILL_MIGRATION`; exit 0 without the one plan line is `RESTORE_DRILL_INCONCLUSIVE`.
 */
export function classifyMigratePlan(rc, parsed) {
  if (rc !== 0) {
    throw new DrillError(
      'RESTORE_DRILL_MIGRATION',
      parsed.drift
        ? 'migrate --plan reports drift (DATABASE_MIGRATION_DRIFT) on the scratch database'
        : `migrate --plan exited ${String(rc)} on the scratch database`,
    );
  }
  const plan = parsed.plan;
  if (plan === undefined) {
    throw new DrillError(
      'RESTORE_DRILL_INCONCLUSIVE',
      `migrate --plan printed ${String(parsed.plans)} database.migrate.plan line(s); exactly one is required`,
    );
  }
  if (plan.ledgerPresent !== true) {
    throw new DrillError(
      'RESTORE_DRILL_MIGRATION',
      'migrate --plan finds no ledger in the scratch database',
    );
  }
  if (plan.result !== 'up-to-date' || plan.pendingCount !== 0) {
    throw new DrillError(
      'RESTORE_DRILL_MIGRATION',
      `migrate --plan reports ${String(plan.pendingCount)} pending migration(s) on the scratch database`,
    );
  }
  return plan;
}

/**
 * The statuses of `railway deployment list --json` (its array, or a `deployments` or `edges`
 * wrapper), or `undefined` when the shape is not one of those or a status is not a string.
 */
export function deploymentStatuses(json) {
  const list = Array.isArray(json)
    ? json
    : Array.isArray(json?.deployments)
      ? json.deployments
      : Array.isArray(json?.edges)
        ? json.edges.map((edge) => edge?.node)
        : undefined;
  if (list === undefined) return undefined;
  const statuses = list.map((entry) => entry?.status);
  return statuses.every((status) => typeof status === 'string') ? statuses : undefined;
}

/**
 * Throws `RESTORE_DRILL_DEPLOYING` when a deployment is in progress, or its state cannot be read: an
 * unknown shape or a status that is neither settled nor in progress (D4).
 */
export function checkDeploymentsIdle(service, statuses) {
  if (statuses === undefined) {
    throw new DrillError(
      'RESTORE_DRILL_DEPLOYING',
      `the deployment state of ${service} cannot be read`,
    );
  }
  const busy = statuses.filter((status) => IN_PROGRESS_STATUSES.includes(status));
  if (busy.length > 0) {
    throw new DrillError('RESTORE_DRILL_DEPLOYING', `a deployment of ${service} is in progress`);
  }
  if (statuses.some((status) => !SETTLED_STATUSES.includes(status))) {
    throw new DrillError(
      'RESTORE_DRILL_DEPLOYING',
      `the deployment state of ${service} is not one the drill knows`,
    );
  }
}

/** A deployed commit as printed: a hex SHA, else `unknown`. */
export const commitOf = (value) => (/^[0-9a-f]{7,40}$/.test(value ?? '') ? value : 'unknown');

/**
 * The evidence record of one run (D6): no connection string, password, host name or row content;
 * the restore duration labelled as what it is, compared against nothing.
 */
export function evidenceRecord(state) {
  return {
    tool: TAG,
    event: 'evidence',
    environment: state.environment,
    transport: state.transport,
    drill_commit: commitOf(state.drillCommit),
    deployed_commit: state.deployedCommit === null ? null : commitOf(state.deployedCommit),
    started_at: state.startedAt,
    ended_at: state.endedAt,
    scratch_database: state.scratch,
    postgres_major: state.serverMajor ?? null,
    step_durations_ms: state.durations,
    logical_restore_ms: state.restoreMs ?? null,
    logical_restore_label: LOGICAL_RESTORE_LABEL,
    ledger_versions: state.compared?.ledgerVersions ?? null,
    tables_compared: state.compared?.tables ?? null,
    rows_compared: state.compared?.rows ?? null,
    migrate_plan:
      state.plan === undefined
        ? null
        : {
            result: state.plan.result,
            ledger_present: state.plan.ledgerPresent,
            pending_count: state.plan.pendingCount,
          },
    scratch_dropped: state.dropped,
    ...(state.production === undefined ? {} : { production: state.production }),
    result: state.result,
    code: state.code ?? null,
  };
}
