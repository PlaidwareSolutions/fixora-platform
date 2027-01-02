/**
 * FIX-DATA-006 (AC-03): every guard of the restore drill proven by a deliberate violation against an
 * in-memory PostgreSQL server and an in-memory Railway CLI; no test calls Railway or a database.
 * `RESTORE_DRILL_ENVIRONMENT` (production, an unknown name, null IDs), the link guard's refusal,
 * `RESTORE_DRILL_TARGET` (a name off the pattern, shell metacharacters, the source's name, an
 * unmarked database at the final drop or at cleanup), `RESTORE_DRILL_STALE`,
 * `RESTORE_DRILL_TOOLING` (a missing tool, a client major other than the server's locally without
 * docker, any other major on Railway), the local transport's choice of client tools (equal majors
 * direct, any other major through the server major's image with docker), `RESTORE_DRILL_DEPLOYING` (in progress, unreadable),
 * `RESTORE_DRILL_INCONCLUSIVE` (no probe, no rc line, no plan line, a timeout, source counts that
 * changed, a deployment that landed during the run), `RESTORE_DRILL_MISMATCH` and
 * `RESTORE_DRILL_MIGRATION` as classified from fixture output; the drop after any failure past step
 * 2, `WITH (FORCE)` after the name and marker checks; `plan` calling nothing; and no credential in
 * any output line or thrown error. The real PostgreSQL rehearsal is `restore-drill.integration.mjs`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { SAMPLES } from '../test-support/secret-samples.mjs';
import { COMMAND_ENV, RAILWAY_ENVIRONMENTS, manifestPathOf } from '../railway/rules.mjs';
import {
  APPROVED_SCHEMAS,
  DRILL_CODES,
  DRILL_ENVIRONMENTS,
  DRILL_MARKER,
  CONTAINER_PG_VARIABLES,
  DrillError,
  LINK_GUARD_CODE,
  MIGRATE_STARTED,
  apiPreflightScript,
  classifyMigratePlan,
  compareScript,
  containerToolsPrelude,
  createScript,
  dropScript,
  isDrillEnvironment,
  leftoverScript,
  localMigrateScript,
  parseDrillOutput,
  parseMigrateOutput,
  productionMarker,
  railwayMigrateScript,
  remoteCommand,
  restoreScript,
  scratchNameAt,
  selectClientTools,
  shellQuote,
} from './restore-drill-rules.mjs';
import {
  ERASURE_AFTER_RESTORE,
  RESTORED_SERVICE_PATTERN,
  cleanupConfirmation,
  restoreVerdict,
  runConfirmation,
} from './production-restore-rules.mjs';
import {
  createLocalTransport,
  createRailwayTransport,
  dockerAvailable,
  main,
  runCleanup,
  runDrill,
} from './restore-drill.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CREDENTIAL_URL = SAMPLES['connection URL with user name and password'];
const NOW = new Date('2026-11-01T22:15:30Z');
const SCRATCH = 'restore_drill_202611012215';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const DEPLOYED = 'fedcba9876543210fedcba9876543210fedcba98';
const RESTORED = 'postgres-restored-202611012200';

const tempRoot = mkdtempSync(join(tmpdir(), 'fixora-restore-drill-test-'));
after(() => rmSync(tempRoot, { recursive: true, force: true }));

const stagingManifest = () =>
  JSON.parse(readFileSync(join(repoRoot, manifestPathOf('staging')), 'utf8'));
const developmentManifest = () =>
  JSON.parse(readFileSync(join(repoRoot, manifestPathOf('development')), 'utf8'));

// ---------------------------------------------------------------------------------------------
// An in-memory database server answering the drill's scripts
// ---------------------------------------------------------------------------------------------

const LEDGER = Object.freeze([
  ['1', 'a1'],
  ['2', 'b2'],
  ['3', 'c3'],
  ['4', 'd4'],
  ['5', 'e5'],
]);
const TABLES = Object.freeze({
  'platform.audit_events': 3,
  'platform.idempotency_records': 2,
  'platform.schema_versions': 5,
});

/** Who the restored copy says it is: the live server's identifier, another server process. */
const COPY = Object.freeze({
  system: '7412345678901234567',
  started: '1793570000000002',
  database: 'railway',
  recovery: 'no',
  sessions: '0',
  followers: '0',
  slots: '0',
});
const LIVE = Object.freeze({ ...COPY, started: '1793570000000001', sessions: '4' });

const rc = (step, code = 0) => `DRILL step=${String(step)} rc=${String(code)}`;
const countLines = (phase, tables) => [
  `DRILL tables=${String(Object.keys(tables).length)} phase=${phase}`,
  ...Object.entries(tables).map(
    ([table, rows]) => `DRILL table=${table} phase=${phase} rows=${String(rows)}`,
  ),
];
const ledgerLines = (side, rows) => [
  `DRILL ledger=${side} present=yes`,
  ...rows.map(
    ([version, checksum]) => `DRILL ledger=${side} version=${version} checksum=${checksum}`,
  ),
];
const planLine = (fields) =>
  JSON.stringify({
    level: 'info',
    operation: 'database.migrate.plan',
    result: 'up-to-date',
    ledger_present: true,
    pending_count: 0,
    ...fields,
  });

/**
 * A fake server: `answer(service, script)` returns `{ status, stdout, timedOut }` for one script,
 * recognised by its own text. `options` change one answer each; `noise` is printed by every one.
 */
function fakeServer(options = {}) {
  const o = {
    source: 'railway',
    serverMajor: 18,
    dumpMajor: 18,
    restoreMajor: 18,
    missing: [],
    leftovers: [],
    // the listing after a failed step 2 (D4); `undefined` answers as `leftovers` does
    createdLeftovers: undefined,
    after: TABLES,
    afterLedger: LEDGER,
    scratch: TABLES,
    scratchLedger: LEDGER,
    target: 'marked',
    identity: COPY,
    remaining: '0',
    plan: planLine({}),
    planRc: 0,
    commits: [DEPLOYED, DEPLOYED],
    databaseUrl: 'ok',
    deployments: { 'fixora-api': ['SUCCESS', 'REMOVED'], 'fixora-worker': ['SUCCESS'] },
    noise: '',
    lines: {},
    timeout: undefined,
    ...options,
  };
  const scripts = [];
  let apiCalls = 0;
  let createSeen = false;
  const stepOf = (script) => Number(/DRILL step=(\d) rc/.exec(script)?.[1]);
  const answer = (service, script) => {
    const step = stepOf(script);
    scripts.push({ service, step, script });
    let lines;
    if (service === 'fixora-api' && step === 1) {
      lines = [
        'DRILL probe=ok',
        `DRILL commit=${o.commits[apiCalls++]}`,
        'DRILL api_tools=ok',
        `DRILL api_database_url=${o.databaseUrl}`,
        rc(1),
      ];
    } else if (step === 1 && script.includes('DRILL system=')) {
      lines = [
        'DRILL probe=ok',
        ...Object.entries(o.identity).map(([key, value]) => `DRILL ${key}=${value}`),
        rc(1),
      ];
    } else if (step === 1 && script.includes('dump_major')) {
      lines = [
        'DRILL probe=ok',
        ...o.missing.map((tool) => `DRILL tool_missing=${tool}`),
        `DRILL dump_major=${String(o.dumpMajor)} restore_major=${String(o.restoreMajor)}`,
        `DRILL server_major=${String(o.serverMajor)}`,
        `DRILL source=${o.source}`,
        ...o.leftovers.map(([name, marked]) => `DRILL leftover=${name} marked=${marked}`),
        rc(1),
      ];
    } else if (step === 1) {
      const listed =
        createSeen && o.createdLeftovers !== undefined ? o.createdLeftovers : o.leftovers;
      lines = [
        'DRILL probe=ok',
        `DRILL source=${o.source}`,
        ...listed.map(([name, marked]) => `DRILL leftover=${name} marked=${marked}`),
        rc(1),
      ];
    } else if (step === 2) {
      createSeen = true;
      lines = [rc(2)];
    } else if (step === 3) {
      lines = [
        ...countLines('before', TABLES),
        ...ledgerLines('before', LEDGER),
        'DRILL restore_start_ms=1000',
        'DRILL dump_rc=0 script_rc=0 restore_rc=0',
        'DRILL restore_end_ms=1250',
        ...countLines('after', o.after),
        ...ledgerLines('after', o.afterLedger),
        rc(3),
      ];
    } else if (step === 4) {
      lines = [
        ...ledgerLines('scratch', o.scratchLedger),
        ...countLines('scratch', o.scratch),
        rc(4),
      ];
    } else if (step === 5) {
      lines = [
        ...(service === 'fixora-api' ? [`DRILL commit=${o.commits[apiCalls++]}`] : []),
        MIGRATE_STARTED,
        '> @fixora/platform-database db:migrate',
        o.plan,
        rc(5, o.planRc),
      ].filter((entry) => entry !== undefined);
    } else if (step === 6) {
      lines = [`DRILL target=${o.target}`, `DRILL remaining=${o.remaining}`, rc(6)];
    } else {
      lines = [];
    }
    if (o.lines[step] !== undefined) lines = o.lines[step](lines, script);
    const noise = o.noise === '' ? [] : [o.noise];
    return {
      status: 0,
      stdout: [...noise, ...lines, ...noise].join('\n'),
      timedOut: o.timeout === step,
    };
  };
  return { answer, scripts, options: o };
}

/** A local-style transport over the fake server (the database side only). */
function fakeTransport(
  server,
  {
    name = 'local',
    service = RESTORED,
    toolingRule = 'local',
    containerAvailable = () => false,
  } = {},
) {
  return {
    name,
    service,
    toolingRule,
    containerAvailable,
    database: (script) => server.answer('postgres', script),
    migratePlan: (scratch) => server.answer('postgres', `${scratch}\n${rc(5)}`),
  };
}

/** Runs the drill on the fake; returns the exit code, the output lines and the parsed records. */
function drill(server, options = {}) {
  const lines = [];
  const code = runDrill({
    transport: fakeTransport(server, options.transport),
    environment: 'staging',
    out: (text) => lines.push(text),
    now: () => NOW,
    drillCommit: COMMIT,
    ...options.run,
  });
  return { code, lines, records: lines.map((text) => JSON.parse(text)), output: lines.join('\n') };
}

const outcomeOf = (result) => result.records.find((record) => record.event === 'outcome');
const evidenceOf = (result) => result.records.find((record) => record.event === 'evidence');
const steps = (server) => server.scripts.map((entry) => entry.step);

// ---------------------------------------------------------------------------------------------
// An in-memory Railway CLI
// ---------------------------------------------------------------------------------------------

let configFiles = 0;

/**
 * A fake `railway` runner for `main`: link, status, deployment list and ssh (answered by the fake
 * server), with the CLI's link record for the environment's link directory.
 */
function fakeRailway(manifest, server, { root, status: statusOverride, deployments } = {}) {
  const environment = manifest.environment.name;
  const linkDir = environment === 'development' ? root : join(root, '.railway-link', environment);
  configFiles += 1;
  const configPath = join(tempRoot, `config-${String(configFiles)}.json`);
  writeFileSync(
    configPath,
    JSON.stringify({
      projects: {
        [linkDir]: { project: manifest.project.id, environment: manifest.environment.id },
      },
    }),
  );
  const calls = [];
  const runner = (args, { input = '' } = {}) => {
    calls.push({ args, input });
    const [command] = args;
    if (command === 'link') return { status: 0, stdout: '' };
    if (command === 'status') {
      return {
        status: 0,
        stdout: JSON.stringify(
          statusOverride ?? {
            id: manifest.project.id,
            name: manifest.project.name,
            workspaceId: manifest.workspace.id,
            environments: {
              edges: [{ node: { id: manifest.environment.id, name: environment } }],
            },
          },
        ),
      };
    }
    if (command === 'deployment') {
      const service = args[args.indexOf('--service') + 1];
      const answer = (deployments ?? {})[service];
      if (answer !== undefined) return answer;
      return {
        status: 0,
        stdout: JSON.stringify(
          server.options.deployments[service].map((value, index) => ({
            id: `d${String(index)}`,
            status: value,
          })),
        ),
      };
    }
    if (command === 'ssh') {
      const service = args[args.indexOf('--service') + 1];
      const last = args.at(-1);
      const script = last.startsWith('sh -c ')
        ? last.slice("sh -c '".length, -1).replaceAll("'\\''", "'")
        : input;
      return server.answer(service, script);
    }
    return { status: 1, stdout: '' };
  };
  return { runner, calls, configPath };
}

function runMain(argv, { manifest = stagingManifest(), server = fakeServer(), ...rest } = {}) {
  // The repository itself: the manifest rules read its references. The runner is injected, so no
  // link directory is created and nothing is written there.
  const root = repoRoot;
  const fake = fakeRailway(manifest, server, { root, ...rest });
  const lines = [];
  const code = main(argv, {
    runner: fake.runner,
    out: (text) => lines.push(text),
    root,
    manifest,
    railwayConfig: fake.configPath,
    now: () => NOW,
    drillCommit: COMMIT,
    ...rest.mainOptions,
  });
  const records = lines.map((text) => {
    try {
      return JSON.parse(text);
    } catch {
      return { text };
    }
  });
  return { code, lines, records, output: lines.join('\n'), calls: fake.calls, server };
}

// ---------------------------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------------------------

describe('the rules', () => {
  test('the approved schemas are the transcription of platform/database/src/schemas.ts', () => {
    const source = readFileSync(join(repoRoot, 'platform/database/src/schemas.ts'), 'utf8');
    const block = /SCHEMA_NAMES = Object\.freeze\(\[([^\]]*)\]/.exec(source)[1];
    const names = [...block.matchAll(/'([a-z]+)'/g)].map((match) => match[1]);
    assert.deepEqual([...APPROVED_SCHEMAS], names);
  });

  test('the scratch name is restore_drill_ and twelve UTC digits', () => {
    assert.equal(scratchNameAt(NOW), SCRATCH);
    assert.equal(scratchNameAt(new Date('2027-01-02T03:04:59Z')), 'restore_drill_202701020304');
  });

  test("the drill's environments are its own list, development and staging; production never", () => {
    assert.deepEqual([...DRILL_ENVIRONMENTS], ['development', 'staging']);
    assert.notEqual(DRILL_ENVIRONMENTS, RAILWAY_ENVIRONMENTS);
    assert.ok(Object.isFrozen(DRILL_ENVIRONMENTS));
    assert.equal(isDrillEnvironment('production'), false);
    assert.equal(isDrillEnvironment(undefined), false);
    assert.equal(isDrillEnvironment('staging'), true);
  });

  test('a quoted remote command string survives a remote shell: sh -c of the joined words', () => {
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
    for (const script of [apiPreflightScript('/tmp'), leftoverScript(), createScript(SCRATCH)]) {
      assert.equal(remoteCommand(script).startsWith("sh -c '"), true);
      // What an SSH client sends and the remote login shell parses: the words joined with spaces.
      const echoed = spawnSync('sh', ['-c', `printf '%s' ${shellQuote(script)}`], {
        encoding: 'utf8',
      });
      assert.equal(echoed.stdout, script);
    }
    const ran = spawnSync('sh', ['-c', remoteCommand(apiPreflightScript('/tmp'))], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    assert.match(ran.stdout, /^DRILL probe=ok$/m);
    assert.match(ran.stdout, /^DRILL step=1 rc=0$/m);
    // The bare form the fallback used to send is a syntax error once a remote shell parses it.
    const bare = spawnSync('sh', ['-c', ['sh', '-c', apiPreflightScript('/tmp')].join(' ')], {
      encoding: 'utf8',
    });
    assert.doesNotMatch(bare.stdout ?? '', /DRILL probe=ok/);
  });

  test('step 5 prints its start line just before migrate --plan, after the wrapper can fail', () => {
    for (const script of [railwayMigrateScript(SCRATCH, '/app'), localMigrateScript()]) {
      const started = script.indexOf(MIGRATE_STARTED);
      assert.ok(started > 0);
      assert.ok(started < script.indexOf('migrate --plan'));
      assert.ok(script.lastIndexOf('return 12') < started);
    }
  });

  test('step 3 reads the source ledger before and after the dump; step 4 reads only the copy', () => {
    const restore = restoreScript(SCRATCH);
    assert.ok(restore.indexOf('ledger=before') < restore.indexOf('pg_dump'));
    assert.ok(restore.indexOf('pg_dump') < restore.indexOf('ledger=after'));
    const compare = compareScript(SCRATCH);
    assert.doesNotMatch(compare, /ledger=source/);
    assert.match(compare, /ledger=scratch/);
    assert.equal(compare.match(/^ {2}psql /gm).length, 1);
    assert.match(compare, /--dbname='restore_drill_202611012215'/);
  });

  test('exit 1 only for a rehearsal that failed; everything else refused or inconclusive is 2', () => {
    assert.deepEqual(
      Object.entries(DRILL_CODES)
        .filter(([, exit]) => exit === 1)
        .map(([code]) => code),
      ['RESTORE_DRILL_MISMATCH', 'RESTORE_DRILL_MIGRATION'],
    );
    assert.throws(() => new DrillError('RESTORE_DRILL_UNKNOWN', 'x'), TypeError);
  });

  for (const [label, name] of [
    ['a name off the pattern', 'restore_drill_2026'],
    ['shell metacharacters', `${SCRATCH}"; DROP DATABASE railway; --`],
    ['a command substitution', `${SCRATCH}$(id)`],
    ['the source database', 'railway'],
    ['a trailing newline', `${SCRATCH}\n`],
  ]) {
    test(`every script builder refuses ${label} (RESTORE_DRILL_TARGET)`, () => {
      for (const build of [
        createScript,
        restoreScript,
        compareScript,
        dropScript,
        railwayMigrateScript,
      ]) {
        assert.throws(() => build(name), { code: 'RESTORE_DRILL_TARGET' });
      }
    });
  }

  test('the drop checks the pattern and the marker in the same statement as DROP ... WITH (FORCE)', () => {
    const script = dropScript(SCRATCH);
    const drop = script.split('\n').find((text) => text.includes('DROP DATABASE'));
    assert.match(drop, /WITH \(FORCE\)/);
    assert.match(drop, /\\gexec$/);
    assert.ok(drop.includes(`datname = '${SCRATCH}'`));
    assert.ok(drop.includes("datname ~ '^restore_drill_[0-9]{12}$'"));
    assert.ok(drop.includes(`shobj_description(oid, 'pg_database') = '${DRILL_MARKER}'`));
    assert.ok(drop.includes('datname <> current_database()'));
    // reported before, and confirmed after
    assert.ok(script.indexOf('DRILL target=') < script.indexOf('DROP DATABASE'));
    assert.ok(script.indexOf('DROP DATABASE') < script.indexOf('DRILL remaining='));
  });

  test('every script is one function read whole, run with stdin closed, ending in its rc line', () => {
    const scripts = [
      [1, leftoverScript()],
      [1, apiPreflightScript()],
      [2, createScript(SCRATCH)],
      [3, restoreScript(SCRATCH)],
      [4, compareScript(SCRATCH)],
      [5, railwayMigrateScript(SCRATCH)],
      [6, dropScript(SCRATCH)],
    ];
    for (const [step, script] of scripts) {
      const lines = script.trimEnd().split('\n');
      assert.equal(lines[0], 'drill() {');
      assert.deepEqual(lines.slice(-2), [
        'drill </dev/null',
        `echo "DRILL step=${String(step)} rc=$?"`,
      ]);
      assert.doesNotMatch(script, /postgres(ql)?:\/\//);
    }
  });

  test('create marks the database; the dump becomes SQL for one session that checks the marker first', () => {
    const create = createScript(SCRATCH);
    assert.ok(create.includes(`CREATE DATABASE "${SCRATCH}" TEMPLATE template0;`));
    assert.ok(create.includes(`COMMENT ON DATABASE "${SCRATCH}" IS '${DRILL_MARKER}';`));
    const restore = restoreScript(SCRATCH);
    // pg_restore never gets a database: what it writes goes through the session below it
    assert.match(
      restore,
      /pg_dump --format=custom --no-owner; .*\| pg_restore --no-owner --exit-on-error --file=-\n/,
    );
    assert.doesNotMatch(restore, /pg_restore[^\n]*(--dbname|-d )/);
    assert.match(
      restore,
      /\n {2}\} \| psql -X -q -A -t -v ON_ERROR_STOP=1 --dbname='restore_drill_202611012215' >/,
    );
    const guard = restore.indexOf(
      `current_database() AND datname = '${SCRATCH}' AND shobj_description(oid, 'pg_database') = '${DRILL_MARKER}'`,
    );
    assert.ok(guard > 0 && guard < restore.indexOf('pg_dump --format'));
    assert.ok(restore.indexOf('phase=before') < restore.indexOf('pg_dump'));
    assert.ok(restore.indexOf('pg_dump') < restore.indexOf('phase=after'));
  });

  test('step 5 on fixora-api stops when the container has a migration login, which migrate would prefer', () => {
    const run = (extra) =>
      spawnSync('sh', ['-s'], {
        input: railwayMigrateScript(SCRATCH, '/'),
        env: { DATABASE_URL: 'postgres://u@127.0.0.1:1/railway', ...extra },
        encoding: 'utf8',
      }).stdout;
    const stopped = run({ DATABASE_MIGRATION_URL: 'postgres://m@127.0.0.1:1/railway' });
    assert.match(stopped, /step=5 rc=124/);
    assert.ok(!stopped.includes(MIGRATE_STARTED));
    assert.doesNotMatch(run({}), /rc=124/);
  });

  test("step 5 on Railway uses rules.mjs's command prefix and never prints the rewritten URL", () => {
    const script = railwayMigrateScript(SCRATCH, '/app');
    assert.ok(script.includes(`  cd '/app' || return 125`));
    assert.ok(
      script.includes(
        `${COMMAND_ENV} DATABASE_URL="$scratch_url" pnpm --filter @fixora/platform-database db:migrate --plan`,
      ),
    );
    assert.doesNotMatch(script, /echo[^\n]*scratch_url/);
    assert.throws(() => railwayMigrateScript(SCRATCH, '/app; rm -rf /'), {
      code: 'RESTORE_DRILL_TARGET',
    });
  });

  test('a DRILL line whose value is not a plain identifier is rejected, never kept', () => {
    const parsed = parseDrillOutput(
      [`DRILL source=${CREDENTIAL_URL}`, 'DRILL probe=ok', 'noise', 'DRILL nothing'].join('\n'),
    );
    assert.deepEqual(parsed.records, [{ probe: 'ok' }]);
    assert.equal(parsed.rejected, 2);
  });

  test('migrate --plan: drift, pending, no ledger, a non-zero exit, a missing or repeated line', () => {
    const verdict = (rcValue, text) => {
      try {
        classifyMigratePlan(rcValue, parseMigrateOutput(text));
        return 'ok';
      } catch (error) {
        return error.code;
      }
    };
    assert.equal(verdict(0, planLine({})), 'ok');
    assert.equal(
      verdict(0, planLine({ result: 'pending', pending_count: 1 })),
      'RESTORE_DRILL_MIGRATION',
    );
    assert.equal(
      verdict(0, planLine({ ledger_present: false, pending_count: 5, result: 'pending' })),
      'RESTORE_DRILL_MIGRATION',
    );
    const drift = JSON.stringify({
      operation: 'database.migrate.run',
      result: 'failed',
      error_code: 'DATABASE_MIGRATION_DRIFT',
    });
    assert.equal(verdict(1, drift), 'RESTORE_DRILL_MIGRATION');
    assert.equal(verdict(1, ''), 'RESTORE_DRILL_MIGRATION');
    assert.equal(verdict(0, 'no json here'), 'RESTORE_DRILL_INCONCLUSIVE');
    assert.equal(verdict(0, `${planLine({})}\n${planLine({})}`), 'RESTORE_DRILL_INCONCLUSIVE');
  });
});

// ---------------------------------------------------------------------------------------------
// The drill (runDrill on the fake server)
// ---------------------------------------------------------------------------------------------

describe('a drill', () => {
  test('passes on a faithful restore and prints one evidence record without a secret', () => {
    const server = fakeServer();
    const result = drill(server);
    assert.equal(result.code, 0);
    assert.deepEqual(steps(server), [1, 2, 3, 4, 5, 6]);
    const evidence = evidenceOf(result);
    assert.equal(evidence.environment, 'staging');
    assert.equal(evidence.drill_commit, COMMIT);
    assert.equal(evidence.scratch_database, SCRATCH);
    assert.equal(evidence.postgres_major, 18);
    assert.equal(evidence.logical_restore_ms, 250);
    assert.equal(
      evidence.logical_restore_label,
      'logical restore duration, not an RTO measurement',
    );
    assert.deepEqual(evidence.ledger_versions, ['0001', '0002', '0003', '0004', '0005']);
    assert.equal(evidence.tables_compared, 3);
    assert.equal(evidence.rows_compared, 10);
    assert.deepEqual(evidence.migrate_plan, {
      result: 'up-to-date',
      ledger_present: true,
      pending_count: 0,
    });
    assert.equal(evidence.scratch_dropped, true);
    assert.deepEqual(Object.keys(evidence.step_durations_ms), [
      'preflight',
      'create',
      'restore',
      'compare',
      'migrate-plan',
      'drop',
    ]);
    assert.equal(outcomeOf(result).result, 'passed');
    assert.equal(result.records.filter((record) => record.event === 'evidence').length, 1);
  });

  test('refuses a scratch name equal to the source before creating anything (RESTORE_DRILL_TARGET)', () => {
    const server = fakeServer({ source: SCRATCH });
    const result = drill(server);
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TARGET');
    assert.deepEqual(steps(server), [1]);
  });

  test('refuses a scratch name with shell metacharacters before any script exists', () => {
    const server = fakeServer();
    const result = drill(server, { run: { scratch: `${SCRATCH}; rm -rf /` } });
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TARGET');
    assert.deepEqual(server.scripts, []);
  });

  test('refuses a marked drill database left by an earlier run (RESTORE_DRILL_STALE)', () => {
    const server = fakeServer({ leftovers: [['restore_drill_202610312359', 'yes']] });
    const result = drill(server);
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_STALE');
    assert.deepEqual(steps(server), [1]);
  });

  test('a missing pg_dump is RESTORE_DRILL_TOOLING', () => {
    const server = fakeServer({ missing: ['pg_dump'], dumpMajor: 'none' });
    const result = drill(server);
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TOOLING');
    assert.deepEqual(steps(server), [1]);
  });

  test('locally, a client major other than the server is refused without docker, in either direction', () => {
    for (const major of [15, 17, 18]) {
      const server = fakeServer({ serverMajor: 16, dumpMajor: major, restoreMajor: major });
      const result = drill(server);
      assert.equal(result.code, 2);
      assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TOOLING');
      assert.match(outcomeOf(result).message, /postgres:16 image, and docker is unavailable/);
      assert.deepEqual(steps(server), [1]);
      const tooling = result.records.find((record) => record.event === 'tooling');
      assert.equal(tooling.client_tools, 'refused');
      assert.equal(tooling.pg_dump_major, major);
      assert.equal(tooling.server_major, 16);
    }
  });

  test('locally, equal majors run directly and docker is never asked', () => {
    let asked = 0;
    const result = drill(fakeServer({ serverMajor: 16, dumpMajor: 16, restoreMajor: 16 }), {
      transport: { containerAvailable: () => ++asked > 0 },
    });
    assert.equal(result.code, 0);
    assert.equal(asked, 0);
    const tooling = result.records.find((record) => record.event === 'tooling');
    assert.deepEqual(tooling, {
      tool: 'restore-drill',
      event: 'tooling',
      server_major: 16,
      pg_dump_major: 16,
      pg_restore_major: 16,
      client_tools: 'direct',
    });
  });

  test('locally, a newer client with docker runs the server major image and passes', () => {
    const result = drill(fakeServer({ serverMajor: 16, dumpMajor: 18, restoreMajor: 18 }), {
      transport: { containerAvailable: () => true },
    });
    assert.equal(result.code, 0);
    const tooling = result.records.find((record) => record.event === 'tooling');
    assert.equal(tooling.client_tools, 'docker postgres:16');
    assert.equal(tooling.pg_dump_major, 18);
    assert.equal(tooling.pg_restore_major, 18);
  });

  test('on the Railway rule, any client major other than the server is refused', () => {
    for (const major of [17, 19]) {
      const result = drill(fakeServer({ dumpMajor: major, restoreMajor: major }), {
        transport: { toolingRule: 'exact' },
      });
      assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TOOLING');
    }
  });

  const inconclusive = [
    [
      'no probe line',
      { lines: { 1: (lines) => lines.filter((text) => text !== 'DRILL probe=ok') } },
      [1],
    ],
    ['a step without its rc line', { lines: { 3: (lines) => lines.slice(0, -1) } }, [1, 2, 3, 6]],
    ['no database.migrate.plan line', { plan: undefined }, [1, 2, 3, 4, 5, 6]],
    ['a step past its timeout', { timeout: 3 }, [1, 2, 3, 6]],
    [
      'source counts that changed during the dump',
      { after: { ...TABLES, 'platform.audit_events': 4 } },
      [1, 2, 3, 6],
    ],
    [
      'a source ledger that changed during the dump (a migration ran)',
      { afterLedger: [...LEDGER, ['6', 'f6']], after: TABLES },
      [1, 2, 3, 6],
    ],
    [
      'a step 5 whose wrapper failed before migrate --plan (rc 126, no start line)',
      { lines: { 5: () => [rc(5, 126)] } },
      [1, 2, 3, 4, 5, 6],
    ],
    [
      'a step 5 whose working directory is missing (rc 125, no start line)',
      { lines: { 5: () => [rc(5, 125)] } },
      [1, 2, 3, 4, 5, 6],
    ],
    [
      'a count line lost against its tables line',
      { lines: { 4: (lines) => lines.filter((text) => !text.includes('audit_events')) } },
      [1, 2, 3, 4, 6],
    ],
    [
      'a dump that failed',
      {
        lines: {
          3: (lines) => [
            ...lines.slice(0, -1).map((text) => text.replace('dump_rc=0', 'dump_rc=1')),
            rc(3, 33),
          ],
        },
      },
      [1, 2, 3, 6],
    ],
  ];
  for (const [label, options, expected] of inconclusive) {
    test(`${label} is RESTORE_DRILL_INCONCLUSIVE, and the scratch database is dropped`, () => {
      const server = fakeServer(options);
      const result = drill(server);
      assert.equal(result.code, 2);
      assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_INCONCLUSIVE');
      assert.deepEqual(steps(server), expected);
      if (expected.includes(6)) assert.equal(evidenceOf(result).scratch_dropped, true);
    });
  }

  test('a table whose rows are missing in the scratch database is RESTORE_DRILL_MISMATCH (exit 1)', () => {
    const server = fakeServer({ scratch: { ...TABLES, 'platform.idempotency_records': 0 } });
    const result = drill(server);
    assert.equal(result.code, 1);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_MISMATCH');
    assert.match(outcomeOf(result).message, /platform\.idempotency_records/);
    assert.deepEqual(steps(server), [1, 2, 3, 4, 6]);
  });

  test('an altered ledger checksum in the scratch database is RESTORE_DRILL_MISMATCH', () => {
    const scratchLedger = LEDGER.map(([version, checksum]) =>
      version === '3' ? [version, 'tampered'] : [version, checksum],
    );
    const result = drill(fakeServer({ scratchLedger }));
    assert.equal(result.code, 1);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_MISMATCH');
  });

  test('a pending migration on the scratch database is RESTORE_DRILL_MIGRATION', () => {
    const server = fakeServer({ plan: planLine({ result: 'pending', pending_count: 1 }) });
    const result = drill(server);
    assert.equal(result.code, 1);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_MIGRATION');
    assert.equal(evidenceOf(result).migrate_plan.pending_count, 1);
    assert.equal(evidenceOf(result).scratch_dropped, true);
  });

  test('a failure after step 2 still drops, with the name and marker checks, and reports it', () => {
    const server = fakeServer({ scratch: { ...TABLES, 'platform.audit_events': 0 } });
    const result = drill(server);
    const drop = server.scripts.find((entry) => entry.step === 6).script;
    assert.equal(drop, dropScript(SCRATCH));
    assert.match(drop, /DROP DATABASE %I WITH \(FORCE\)/);
    const dropLine = result.records.find((record) => record.event === 'step' && record.step === 6);
    assert.equal(dropLine.result, 'ok');
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_MISMATCH');
  });

  test('a scratch database without the marker at the final drop is RESTORE_DRILL_TARGET, not dropped', () => {
    const result = drill(fakeServer({ target: 'unmarked', remaining: '1' }));
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TARGET');
    assert.equal(evidenceOf(result).scratch_dropped, false);
  });

  test('a drop that fails is reported as RESTORE_DRILL_STALE, never hidden; the first failure stays', () => {
    const passed = drill(fakeServer({ remaining: '1' }));
    assert.equal(passed.code, 2);
    assert.equal(outcomeOf(passed).code, 'RESTORE_DRILL_STALE');
    const failed = drill(
      fakeServer({ remaining: '1', scratch: { ...TABLES, 'platform.audit_events': 0 } }),
    );
    assert.equal(failed.code, 1);
    assert.equal(outcomeOf(failed).code, 'RESTORE_DRILL_MISMATCH');
    const dropLine = failed.records.find((record) => record.step === 6);
    assert.equal(dropLine.code, 'RESTORE_DRILL_STALE');
  });

  test("a create that fails is never followed by a drop: the name may be another run's", () => {
    const server = fakeServer({ lines: { 2: () => [rc(2, 20)] } });
    const result = drill(server);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_INCONCLUSIVE');
    // the listing that looks for the name runs; no drop does
    assert.deepEqual(steps(server), [1, 2, 1]);
    assert.equal(server.scripts[2].script, leftoverScript());
  });

  test('a create past its timeout whose database exists, marked, is RESTORE_DRILL_STALE, named', () => {
    const server = fakeServer({ timeout: 2, createdLeftovers: [[SCRATCH, 'yes']] });
    const result = drill(server);
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_STALE');
    assert.match(
      outcomeOf(result).message,
      /passed its timeout; restore_drill_202611012215 .*run cleanup/,
    );
    assert.deepEqual(steps(server), [1, 2, 1]);
    assert.equal(evidenceOf(result).scratch_dropped, false);
  });

  test('a create whose marker failed leaves an unmarked database: RESTORE_DRILL_TARGET, named', () => {
    const server = fakeServer({
      lines: { 2: () => [rc(2, 20)] },
      createdLeftovers: [[SCRATCH, 'no']],
    });
    const result = drill(server);
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TARGET');
    assert.match(outcomeOf(result).message, /restore_drill_202611012215 .*left for the owner/);
    assert.deepEqual(steps(server), [1, 2, 1]);
  });

  test('a create without its rc line, whose database is not there, stays inconclusive', () => {
    const server = fakeServer({ lines: { 2: () => [] }, createdLeftovers: [] });
    const result = drill(server);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_INCONCLUSIVE');
    assert.doesNotMatch(outcomeOf(result).message, /remains/);
  });

  test('a create past its timeout whose listing also fails says the database may remain', () => {
    const server = fakeServer({
      timeout: 2,
      lines: { 1: (lines, script) => (script.includes('dump_major') ? lines : []) },
    });
    const result = drill(server);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_INCONCLUSIVE');
    assert.match(outcomeOf(result).message, /may remain: run cleanup/);
  });

  test('the hooks run between steps 3 and 4, and 4 and 5, with the scratch name', () => {
    const seen = [];
    const server = fakeServer();
    drill(server, {
      run: {
        hooks: {
          afterRestore: ({ scratch }) => seen.push(['afterRestore', scratch, steps(server).at(-1)]),
          afterCompare: ({ scratch }) => seen.push(['afterCompare', scratch, steps(server).at(-1)]),
        },
      },
    });
    assert.deepEqual(seen, [
      ['afterRestore', SCRATCH, 3],
      ['afterCompare', SCRATCH, 4],
    ]);
  });

  test('no credential in any remote answer reaches an output line', () => {
    for (const options of [
      {},
      { scratch: { ...TABLES, 'platform.audit_events': 0 } },
      { plan: undefined },
      { lines: { 3: (lines) => [...lines, `DRILL url=${CREDENTIAL_URL}`] } },
    ]) {
      const result = drill(fakeServer({ noise: `connecting to ${CREDENTIAL_URL}`, ...options }));
      assert.ok(!result.output.includes(CREDENTIAL_URL));
      assert.ok(!result.output.includes('not-a-real-password'));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// cleanup
// ---------------------------------------------------------------------------------------------

describe('cleanup', () => {
  const cleanup = (server) => {
    const lines = [];
    const code = runCleanup({
      environment: 'staging',
      transport: fakeTransport(server),
      out: (text) => lines.push(text),
    });
    return { code, records: lines.map((text) => JSON.parse(text)) };
  };

  test('drops marked scratch databases only', () => {
    const server = fakeServer({ leftovers: [['restore_drill_202610312359', 'yes']] });
    const result = cleanup(server);
    assert.equal(result.code, 0);
    assert.deepEqual(steps(server), [1, 6]);
    assert.equal(server.scripts[1].script, dropScript('restore_drill_202610312359'));
  });

  test('refuses an unmarked database (RESTORE_DRILL_TARGET) and sends no drop for it', () => {
    const server = fakeServer({
      leftovers: [
        ['restore_drill_202610312358', 'no'],
        ['restore_drill_202610312359', 'yes'],
      ],
    });
    const result = cleanup(server);
    assert.equal(result.code, 2);
    const refused = result.records.find((record) => record.result === 'refused');
    assert.equal(refused.code, 'RESTORE_DRILL_TARGET');
    assert.equal(refused.database, 'restore_drill_202610312358');
    const outcome = result.records.at(-1);
    assert.equal(outcome.event, 'outcome');
    assert.equal(outcome.code, 'RESTORE_DRILL_TARGET');
    assert.equal(outcome.exit, 2);
    assert.deepEqual(
      server.scripts.filter((entry) => entry.step === 6).map((entry) => entry.script),
      [dropScript('restore_drill_202610312359')],
    );
  });

  test('a database that remains after its drop is RESTORE_DRILL_STALE', () => {
    const result = cleanup(fakeServer({ leftovers: [[SCRATCH, 'yes']], remaining: '1' }));
    assert.equal(result.code, 2);
    assert.equal(result.records[0].code, 'RESTORE_DRILL_STALE');
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_STALE');
  });

  test('a database whose marker is gone by the drop is RESTORE_DRILL_TARGET, not dropped', () => {
    const result = cleanup(
      fakeServer({ leftovers: [[SCRATCH, 'yes']], target: 'unmarked', remaining: '1' }),
    );
    assert.equal(result.code, 2);
    assert.equal(result.records[0].result, 'refused');
    assert.equal(result.records[0].code, 'RESTORE_DRILL_TARGET');
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_TARGET');
  });

  test('a clean cleanup carries no code', () => {
    const result = cleanup(fakeServer());
    assert.equal(result.code, 0);
    assert.equal(result.records.at(-1).code, null);
  });

  test('a listing without its probe is inconclusive', () => {
    const result = cleanup(fakeServer({ lines: { 1: (lines) => lines.slice(1) } }));
    assert.equal(result.code, 2);
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_INCONCLUSIVE');
  });
});

// ---------------------------------------------------------------------------------------------
// The command line (main, Railway transport)
// ---------------------------------------------------------------------------------------------

describe('the command line', () => {
  for (const [label, argv] of [
    ['production', ['run', '--environment', 'production']],
    ['an unknown environment', ['run', '--environment', 'qa']],
    ['no environment', ['run']],
  ]) {
    test(`refuses ${label} before any call (RESTORE_DRILL_ENVIRONMENT)`, () => {
      const result = runMain(argv);
      assert.equal(result.code, 2);
      assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_ENVIRONMENT');
      assert.deepEqual(result.calls, []);
    });
  }

  test('refuses production by name even with a production manifest injected (RESTORE_DRILL_ENVIRONMENT)', () => {
    const manifest = stagingManifest();
    manifest.environment.name = 'production';
    for (const mode of ['plan', 'run', 'cleanup']) {
      const result = runMain([mode, '--environment', 'production'], { manifest });
      assert.equal(result.code, 2);
      assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_ENVIRONMENT');
      assert.match(result.records.at(-1).message, /production/);
      assert.deepEqual(result.calls, []);
    }
  });

  for (const [environment, other, manifestOf] of [
    ['staging', 'development', stagingManifest],
    ['development', 'staging', developmentManifest],
  ]) {
    test(`refuses a ${environment} manifest holding ${other}'s IDs before any call, as apply.mjs does`, () => {
      const manifest = manifestOf();
      const foreign = (other === 'staging' ? stagingManifest : developmentManifest)();
      manifest.project.id = foreign.project.id;
      manifest.environment.id = foreign.environment.id;
      for (const mode of ['run', 'cleanup']) {
        const result = runMain([mode, '--environment', environment], { manifest });
        assert.equal(result.code, 2);
        assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_ENVIRONMENT');
        assert.match(result.records.at(-1).message, /RAILWAY_ISOLATION/);
        assert.deepEqual(result.calls, [], 'no railway link, no status, nothing');
      }
    });
  }

  test('refuses a manifest whose IDs are null before any call', () => {
    const manifest = stagingManifest();
    manifest.project.id = null;
    const result = runMain(['run', '--environment', 'staging'], { manifest });
    assert.equal(result.code, 2);
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_ENVIRONMENT');
    assert.deepEqual(result.calls, []);
  });

  test("refuses another environment's manifest before any call", () => {
    const result = runMain(['run', '--environment', 'staging'], {
      manifest: developmentManifest(),
    });
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_ENVIRONMENT');
    assert.deepEqual(result.calls, []);
  });

  test('a usage error is exit 2', () => {
    assert.equal(runMain(['restore', '--environment', 'staging']).code, 2);
    assert.equal(runMain(['run', '--environment', 'staging', '--delivery', 'scp']).code, 2);
    assert.equal(runMain(['run', '--environment', 'staging', '--unknown']).code, 2);
  });

  test('plan prints the steps and the Railway commands and calls nothing', () => {
    const result = runMain(['plan', '--environment', 'staging']);
    assert.equal(result.code, 0);
    assert.deepEqual(result.calls, []);
    const manifest = stagingManifest();
    const commands = result.records.filter((record) => record.event === 'plan-command');
    assert.ok(commands.length >= 8);
    for (const command of commands) {
      assert.ok(command.command.includes(`--project ${manifest.project.id}`));
      assert.ok(command.command.includes(`--environment ${manifest.environment.id}`));
    }
    assert.ok(
      commands.some(
        (command) =>
          command.command.includes('ssh') &&
          command.command.includes('--service postgres -- sh -s'),
      ),
    );
    assert.ok(commands.some((command) => command.command.includes('--service fixora-api')));
    assert.equal(result.records[0].scratch_database, SCRATCH);
  });

  test('refuses (exit 2) when the CLI is linked to another project: the existing link guard', () => {
    const manifest = stagingManifest();
    const result = runMain(['run', '--environment', 'staging'], {
      manifest,
      status: {
        id: 'another-project',
        name: 'Another',
        workspaceId: manifest.workspace.id,
        environments: { edges: [] },
      },
    });
    assert.equal(result.code, 2);
    assert.equal(result.records.at(-1).code, LINK_GUARD_CODE);
    assert.ok(result.calls.every((call) => ['link', 'status'].includes(call.args[0])));
  });

  test('a Staging run links .railway-link/staging, reads the deployments, then ssh into postgres and fixora-api', () => {
    const result = runMain(['run', '--environment', 'staging']);
    assert.equal(result.code, 0, result.output);
    const manifest = stagingManifest();
    const scope = ['--project', manifest.project.id, '--environment', manifest.environment.id];
    const ssh = result.calls.filter((call) => call.args[0] === 'ssh');
    for (const call of ssh) {
      assert.deepEqual(call.args.slice(1, 5), scope);
      assert.deepEqual(call.args.slice(-3), ['--', 'sh', '-s']);
      assert.match(call.input, /DRILL step=\d rc=\$\?"\n$/);
    }
    assert.deepEqual(
      ssh.map((call) => call.args[call.args.indexOf('--service') + 1]),
      ['postgres', 'fixora-api', 'postgres', 'postgres', 'postgres', 'fixora-api', 'postgres'],
    );
    const deployments = result.calls.filter((call) => call.args[0] === 'deployment');
    assert.deepEqual(
      deployments.map((call) => call.args[3]),
      ['fixora-api', 'fixora-worker'],
    );
    assert.ok(deployments.every((call) => call.args.includes('--json')));
    const evidence = result.records.find((record) => record.event === 'evidence');
    assert.equal(evidence.deployed_commit, DEPLOYED);
    assert.equal(evidence.transport, 'railway');
  });

  test('--delivery argument sends each script as one quoted remote command string, with empty stdin', () => {
    const result = runMain(['run', '--environment', 'staging', '--delivery', 'argument']);
    assert.equal(result.code, 0, result.output);
    const ssh = result.calls.filter((entry) => entry.args[0] === 'ssh');
    assert.equal(ssh.length, 7);
    for (const call of ssh) {
      assert.equal(call.input, '');
      assert.equal(call.args.at(-2), '--');
      assert.match(call.args.at(-1), /^sh -c '/);
    }
  });

  test('the argument form of a real script runs under a shell that joins the words after --', () => {
    const calls = [];
    const transport = createRailwayTransport({
      runner: (args, options) => {
        calls.push({ args, options });
        return { status: 0, stdout: '' };
      },
      ids: { project: 'p', environment: 'e' },
      delivery: 'argument',
      apiWorkdir: '/tmp',
    });
    transport.database(apiPreflightScript('/tmp'));
    const words = calls[0].args.slice(calls[0].args.indexOf('--') + 1);
    // OpenSSH joins the remote command's words with spaces; the remote shell parses the result.
    const ran = spawnSync('sh', ['-c', words.join(' ')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    assert.match(ran.stdout, /^DRILL probe=ok$/m);
    assert.match(ran.stdout, /^DRILL step=1 rc=0$/m);
  });

  test('a fixora-api whose DATABASE_URL is missing or unreadable is RESTORE_DRILL_TOOLING, before any create', () => {
    const server = fakeServer({ databaseUrl: 'unreadable' });
    const result = runMain(['run', '--environment', 'staging'], { server });
    assert.equal(result.code, 2);
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_TOOLING');
    assert.match(result.records.at(-1).message, /DATABASE_URL/);
    assert.deepEqual(steps(server), [1, 1]);
  });

  test('a deployment in progress is RESTORE_DRILL_DEPLOYING, before anything is created', () => {
    const server = fakeServer({
      deployments: { 'fixora-api': ['SUCCESS'], 'fixora-worker': ['BUILDING', 'SUCCESS'] },
    });
    const result = runMain(['run', '--environment', 'staging'], { server });
    assert.equal(result.code, 2);
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_DEPLOYING');
    assert.deepEqual(steps(server), [1]);
  });

  for (const [label, answer] of [
    ['a failed read', { status: 1, stdout: '' }],
    ['output that is not JSON', { status: 0, stdout: 'Deployments:' }],
    ['an unknown shape', { status: 0, stdout: JSON.stringify({ items: [] }) }],
    ['an unknown status', { status: 0, stdout: JSON.stringify([{ status: 'PAUSED' }]) }],
    ['a timeout', { status: 1, stdout: '', timedOut: true }],
  ]) {
    test(`an unreadable deployment state (${label}) is RESTORE_DRILL_DEPLOYING`, () => {
      const result = runMain(['run', '--environment', 'staging'], {
        deployments: { 'fixora-api': answer },
      });
      assert.equal(result.code, 2);
      assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_DEPLOYING');
    });
  }

  test('a deployed commit that changes during the run is inconclusive', () => {
    const server = fakeServer({ commits: [DEPLOYED, COMMIT] });
    const result = runMain(['run', '--environment', 'staging'], { server });
    assert.equal(result.code, 2);
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_INCONCLUSIVE');
    assert.ok(steps(server).includes(6));
  });

  test('a fixora-api without its working directory or pnpm is RESTORE_DRILL_TOOLING', () => {
    const server = fakeServer({
      lines: {
        1: (lines, script) =>
          script.includes('api_tools')
            ? lines.map((text) => text.replace('api_tools=ok', 'api_tools=missing'))
            : lines,
      },
    });
    const result = runMain(['run', '--environment', 'staging'], { server });
    assert.equal(result.records.at(-1).code, 'RESTORE_DRILL_TOOLING');
  });

  test('cleanup passes the link guard, then drops marked databases only', () => {
    const server = fakeServer({ leftovers: [['restore_drill_202610312359', 'yes']] });
    const result = runMain(['cleanup', '--environment', 'staging'], { server });
    assert.equal(result.code, 0);
    assert.deepEqual(steps(server), [1, 6]);
  });

  test('the test hooks cannot be reached from the command line', () => {
    let called = false;
    const result = runMain(['run', '--environment', 'staging'], {
      mainOptions: { hooks: { afterRestore: () => (called = true) } },
    });
    assert.equal(result.code, 0);
    assert.equal(called, false);
  });

  test('a Development run uses the repository root as its link directory', () => {
    const result = runMain(['run', '--environment', 'development'], {
      manifest: developmentManifest(),
    });
    assert.equal(result.code, 0, result.output);
  });

  test('no credential printed by the CLI reaches an output line, in any outcome', () => {
    for (const options of [
      {},
      { scratch: { ...TABLES, 'platform.audit_events': 0 } },
      { timeout: 4 },
      { leftovers: [[SCRATCH, 'yes']] },
    ]) {
      const server = fakeServer({ noise: `DATABASE_URL=${CREDENTIAL_URL}`, ...options });
      const result = runMain(['run', '--environment', 'staging'], { server });
      assert.ok(!result.output.includes('not-a-real-password'), result.output);
      assert.ok(!result.output.includes(CREDENTIAL_URL));
    }
  });
});

describe('the client tools (selectClientTools)', () => {
  const records = (server, dump, restore = dump) => [
    { dump_major: String(dump), restore_major: String(restore) },
    { server_major: String(server) },
  ];

  test('equal majors are direct on both rules, without asking for docker', () => {
    for (const rule of ['local', 'exact']) {
      const tools = selectClientTools(records(16, 16), rule, {
        containerAvailable: () => assert.fail('docker must not be asked'),
      });
      assert.deepEqual(tools, { server: 16, dump: 16, restore: 16, client: 'direct' });
    }
  });

  test('locally, any other major (newer, older, or mixed) is the container when docker answers', () => {
    for (const [dump, restore] of [
      [18, 18],
      [17, 17],
      [15, 15],
      [16, 18],
    ]) {
      const tools = selectClientTools(records(16, dump, restore), 'local', {
        containerAvailable: () => true,
      });
      assert.equal(tools.client, 'container');
      assert.equal(tools.server, 16);
    }
  });

  test('locally, another major without docker is RESTORE_DRILL_TOOLING (exit 2), never a pass', () => {
    for (const containerAvailable of [() => false, undefined, () => 'yes']) {
      assert.throws(
        () => selectClientTools(records(16, 18), 'local', { containerAvailable }),
        (error) => error.code === 'RESTORE_DRILL_TOOLING' && error.exitCode === 2,
      );
    }
  });

  test('on Railway, another major is refused even when docker answers', () => {
    assert.throws(
      () => selectClientTools(records(18, 16), 'exact', { containerAvailable: () => true }),
      (error) =>
        error.code === 'RESTORE_DRILL_TOOLING' &&
        /needs exactly the server's major/.test(error.message),
    );
  });

  test('the container prelude passes the connection by variable name only', () => {
    const prelude = containerToolsPrelude(16);
    assert.match(prelude, /^pg_dump\(\) \{ docker run --rm --network host /m);
    assert.match(prelude, /^pg_restore\(\) \{ docker run --rm -i --network host /m);
    assert.match(prelude, /^psql\(\) \{ docker run --rm -i --network host /m);
    assert.equal(prelude.match(/'postgres:16'/g)?.length, 3);
    for (const name of CONTAINER_PG_VARIABLES) {
      assert.equal(prelude.split(`-e ${name} `).length - 1, 3, name);
    }
    assert.doesNotMatch(prelude, /-e [A-Z_]+=/);
    for (const bad of [Number.NaN, 0, 1.5, '16; rm -rf /', undefined]) {
      assert.throws(() => containerToolsPrelude(bad), { code: 'RESTORE_DRILL_TOOLING' });
    }
  });
});

describe('the local transport', () => {
  /** A temp root holding a stand-in database CLI, so the transport can be built without a build. */
  const fakeRoot = () => {
    const root = mkdtempSync(join(tempRoot, 'root-'));
    mkdirSync(join(root, 'platform', 'database', 'dist'), { recursive: true });
    writeFileSync(join(root, 'platform', 'database', 'dist', 'cli.js'), '');
    return root;
  };

  /** `spawnSync` replaced: every `sh -s` answered by the fake server; calls recorded. */
  const fakeSpawn = (server) => {
    const calls = [];
    const spawn = (command, args, options) => {
      calls.push({ command, args, input: options.input, env: options.env });
      const answer = server.answer('postgres', options.input);
      return { status: answer.status, stdout: answer.stdout };
    };
    return { spawn, calls };
  };

  const localDrill = (server, { containerAvailable }) => {
    const { spawn, calls } = fakeSpawn(server);
    const lines = [];
    const code = runDrill({
      transport: createLocalTransport({
        databaseUrl: CREDENTIAL_URL,
        root: fakeRoot(),
        containerAvailable,
        spawn,
      }),
      environment: 'staging',
      out: (text) => lines.push(text),
      now: () => NOW,
      drillCommit: COMMIT,
    });
    return { code, calls, lines, records: lines.map((text) => JSON.parse(text)) };
  };

  test("equal majors: the runner's own tools, no docker in any script or environment", () => {
    const result = localDrill(fakeServer({ serverMajor: 16, dumpMajor: 16, restoreMajor: 16 }), {
      containerAvailable: () => assert.fail('docker must not be asked'),
    });
    assert.equal(result.code, 0);
    assert.ok(result.calls.length >= 6);
    for (const call of result.calls) {
      assert.equal(call.command, 'sh');
      assert.ok(!call.input.includes('docker'));
    }
  });

  test('a newer client: every later database script runs the server major image through docker', () => {
    const result = localDrill(fakeServer({ serverMajor: 16, dumpMajor: 18, restoreMajor: 18 }), {
      containerAvailable: () => true,
    });
    assert.equal(result.code, 0);
    const [preflight, ...later] = result.calls;
    assert.ok(!preflight.input.includes('docker'));
    const restore = later.find((call) => call.input.includes('pg_restore --no-owner'));
    assert.ok(restore.input.startsWith(containerToolsPrelude(16)));
    assert.equal(restore.env.PGUSER, 'fixora');
    assert.equal(restore.env.PGDATABASE, 'fixora');
    assert.equal(restore.env.PGHOST, 'localhost');
    for (const call of result.calls) {
      // the password travels in the child's environment only, never in a script or argument
      assert.ok(!call.input.includes('not-a-real-password'));
      assert.ok(!call.args.join(' ').includes('not-a-real-password'));
    }
    assert.ok(!result.lines.join('\n').includes('not-a-real-password'));
    assert.equal(
      result.records.find((record) => record.event === 'tooling').client_tools,
      'docker postgres:16',
    );
  });

  test('a newer client without docker: RESTORE_DRILL_TOOLING after the preflight, nothing created', () => {
    const server = fakeServer({ serverMajor: 16, dumpMajor: 18, restoreMajor: 18 });
    const result = localDrill(server, { containerAvailable: () => false });
    assert.equal(result.code, 2);
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_TOOLING');
    assert.deepEqual(steps(server), [1]);
  });

  test('docker is available only when its daemon answers', () => {
    const answer = (status, stdout) => () => ({ status, stdout });
    assert.equal(dockerAvailable({ spawn: answer(0, '27.3.1\n') }), true);
    assert.equal(dockerAvailable({ spawn: answer(1, '') }), false);
    assert.equal(dockerAvailable({ spawn: answer(0, '') }), false);
    assert.equal(dockerAvailable({ spawn: answer(null, undefined) }), false);
  });

  test('refuses a source that is not a postgres:// URL, without echoing it', () => {
    for (const databaseUrl of ['mysql://localhost/x', 'not a url', 'postgres://localhost:5432/']) {
      assert.throws(
        () => createLocalTransport({ databaseUrl }),
        (error) => error.code === 'RESTORE_DRILL_ENVIRONMENT' && !error.message.includes('mysql'),
      );
    }
  });

  test('a thrown refusal never carries the password of the URL', () => {
    try {
      createLocalTransport({ databaseUrl: CREDENTIAL_URL, root: tempRoot });
      assert.fail('expected a refusal: the database package is not built under the temp root');
    } catch (error) {
      assert.equal(error.code, 'RESTORE_DRILL_TOOLING');
      assert.ok(!error.message.includes('not-a-real-password'));
      assert.ok(!String(error.stack).includes('not-a-real-password'));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Production (FIX-PROD-001): the restored copy only, proven not to be the live database
// ---------------------------------------------------------------------------------------------

const RUN_ID = '0123456789abcdef0123456789abcdef';

/**
 * The live service and the application's own connection; both answer nothing but `identity`. A list
 * gives one answer for each read.
 */
function productionOf({ live = [LIVE], application = LIVE, ...rest } = {}) {
  const asked = [];
  let reads = 0;
  const server = (identity) => (script) => fakeServer({ identity }).answer('live', script);
  return {
    asked,
    connections: {
      service: RESTORED,
      confirm: runConfirmation(RESTORED),
      live: {
        service: 'postgres',
        database: (script) => {
          asked.push(script);
          const identity = live[Math.min(reads, live.length - 1)];
          reads += 1;
          return server(identity)(script);
        },
      },
      application: {
        service: 'fixora-api',
        database: (script) => {
          asked.push(script);
          return server(application)(script);
        },
      },
      ...rest,
    },
  };
}

const productionDrill = (server, production = productionOf(), run = {}) =>
  drill(server, {
    run: {
      environment: 'production',
      production: production.connections,
      runId: RUN_ID,
      ...run,
    },
  });

/** No script that creates, restores, compares, plans or drops ran. */
const nothingWritten = (server) =>
  assert.deepEqual(
    [...new Set(steps(server))].filter((n) => n > 1),
    [],
  );

describe('a drill of Production', () => {
  test('restores the copy into a scratch database of its own and never says the restore is finished', () => {
    const server = fakeServer();
    const production = productionOf();
    const result = productionDrill(server, production);
    assert.equal(result.code, 0, result.output);
    const evidence = evidenceOf(result);
    assert.deepEqual(evidence.production, {
      restored_service: RESTORED,
      run_id: RUN_ID,
      told_apart: true,
      restore_finished: false,
      waits_for: ['OD-DATA-006-05', 'OD-ENG-004-02', 'FIX-PROD-005'],
    });
    assert.equal(evidence.scratch_dropped, true);
    assert.match(outcomeOf(result).message, /NOT finished/);
    // the live service and the application were only asked who they are
    // (three reads for each of the two proofs, before step 1's listing and before step 3)
    assert.equal(production.asked.length, 6);
    for (const script of production.asked) {
      assert.match(script, /pg_control_system/);
      assert.doesNotMatch(script, /CREATE|DROP|INSERT|UPDATE|DELETE|COMMENT|pg_dump|pg_restore/);
    }
  });

  test('every session that writes checks the server and its followers first, and the marker of this run', () => {
    const server = fakeServer();
    productionDrill(server);
    for (const step of [2, 3, 6]) {
      const { script } = server.scripts.find((entry) => entry.step === step);
      const guard = script.indexOf(`system_identifier = ${COPY.system}`);
      const write = script.search(/CREATE DATABASE|pg_dump|DROP DATABASE/);
      assert.ok(guard > 0 && guard < write, `step ${String(step)} checks before it writes`);
      assert.ok(script.includes(`= ${COPY.started})`));
      assert.ok(script.includes(`'${productionMarker(RUN_ID)}'`));
      assert.ok(!script.includes(`'${DRILL_MARKER}'`));
      // one check in each session that writes; step 3 has one for the source and one for the copy
      assert.equal(
        script.match(/system_identifier = \d+ AND .*pg_stat_replication.*slot_type = 'physical'/g)
          ?.length,
        step === 3 ? 2 : 1,
      );
    }
  });

  const without = (field) =>
    Object.fromEntries(Object.entries(COPY).filter(([key]) => key !== field));
  for (const [label, copy, live, application] of [
    ['the target is the live server', LIVE],
    ['the target is the live server and idle', { ...LIVE, sessions: '0' }],
    ['the target does not say when it started', without('started')],
    ['the live service does not say who it is', COPY, [{}]],
    ['the application does not say what it is connected to', COPY, [LIVE], {}],
    ['the application is connected to the copy (a cutover)', COPY, [LIVE], COPY],
    ['the application uses another database', COPY, [LIVE], { ...LIVE, database: 'other' }],
    ['the live server restarted in between', COPY, [LIVE, { ...LIVE, started: '9' }]],
    ['the target is no copy of the live server', { ...COPY, system: '1' }],
    ['the target is another database of the copy', { ...COPY, database: 'postgres' }],
    ['the copy still recovers or follows', { ...COPY, recovery: 'yes' }],
    ['something else uses the copy', { ...COPY, sessions: '1' }],
    ['another server follows the copy', { ...COPY, followers: '1' }],
    ['the copy does not say whether one follows it', without('followers')],
    ['the copy keeps a place for a follower that is away', { ...COPY, slots: '1' }],
    ['the copy does not say whether it does', without('slots')],
    ['the live server follows another one', COPY, [{ ...LIVE, recovery: 'yes' }]],
    ['it does so at the second look', COPY, [LIVE, { ...LIVE, recovery: 'yes' }]],
  ]) {
    test(`refuses when ${label} (RESTORE_DRILL_LIVE)`, () => {
      const server = fakeServer({ identity: copy });
      const result = productionDrill(
        server,
        productionOf({ ...(live && { live }), ...(application && { application }) }),
      );
      assert.equal(result.code, 2);
      assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_LIVE');
      assert.equal(evidenceOf(result).production.told_apart, false);
      nothingWritten(server);
    });
  }

  test('the proof is made again before the restore: a cutover since then stops the drill', () => {
    for (const [live, application] of [
      // the application moves to the copy
      [[LIVE], [LIVE, COPY]],
      // the live service restarts, or starts to follow
      [[LIVE, LIVE, { ...LIVE, started: '9' }, LIVE], [LIVE]],
      [[LIVE, LIVE, { ...LIVE, recovery: 'yes' }], [LIVE]],
    ]) {
      const server = fakeServer();
      const production = productionOf({ live });
      let asked = 0;
      production.connections.application.database = (script) =>
        fakeServer({
          identity: application[Math.min(asked++, application.length - 1)],
        }).answer('live', script);
      const result = productionDrill(server, production);
      assert.equal(result.code, 2);
      assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_LIVE');
      assert.ok(!steps(server).includes(3), 'nothing was restored');
      assert.equal(evidenceOf(result).scratch_dropped, true);
    }
    // the copy itself is another server process than the one that was proven
    const moved = fakeServer();
    const transport = fakeTransport(moved);
    let reads = 0;
    const database = (script) => {
      if (!script.includes('DRILL system=')) return moved.answer('postgres', script);
      reads += 1;
      const identity = reads === 1 ? COPY : { ...COPY, started: '8' };
      return fakeServer({ identity }).answer('postgres', script);
    };
    const result = productionDrill(moved, productionOf(), {
      transport: { ...transport, database },
    });
    assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_LIVE');
    assert.ok(!steps(moved).includes(3));
  });

  test('swapped, mislabelled or missing connections are refused before anything is asked (RESTORE_DRILL_LIVE)', () => {
    const { live, application } = productionOf().connections;
    const other = { ...live, service: RESTORED };
    for (const [label, transport, change] of [
      ['the target reaches the live service', { service: 'postgres' }, {}],
      ['all three are swapped', { service: 'postgres' }, { live: other, application: other }],
      ['the target does not say what it reaches', { service: null }, {}],
      ['the target reaches another copy', { service: 'postgres-restored-202611010000' }, {}],
      ['the live one reaches the copy', {}, { live: other }],
      ['the live one is not there', {}, { live: undefined }],
      ['the application one is the live service', {}, { application: live }],
      ['the application one is not there', {}, { application: undefined }],
      ['the live one cannot be asked', {}, { live: { service: 'postgres' } }],
      ['the live one is a bare function', {}, { live: live.database }],
    ]) {
      const server = fakeServer();
      const production = productionOf({ application: LIVE, ...change });
      const connections = { ...production.connections, ...change };
      const result = drill(server, {
        transport,
        run: { environment: 'production', production: connections, runId: RUN_ID },
      });
      assert.equal(result.code, 2, label);
      assert.equal(outcomeOf(result).code, 'RESTORE_DRILL_LIVE', label);
      assert.deepEqual(steps(server), [], label);
      assert.deepEqual(production.asked, [], label);
    }
    assert.equal(application.service, 'fixora-api');
  });

  for (const [label, change, code] of [
    ['no confirmation', { confirm: undefined }, 'RESTORE_DRILL_CONFIRMATION'],
    ['a plain yes', { confirm: 'yes' }, 'RESTORE_DRILL_CONFIRMATION'],
    [
      'the confirmation of another copy',
      { confirm: runConfirmation('postgres-restored-202611010000') },
      'RESTORE_DRILL_CONFIRMATION',
    ],
    [
      'the live service as target',
      { service: 'postgres', confirm: runConfirmation('postgres') },
      'RESTORE_DRILL_LIVE',
    ],
    ['no service', { service: undefined }, 'RESTORE_DRILL_LIVE'],
  ]) {
    test(`refuses ${label} before anything is asked (${code})`, () => {
      const server = fakeServer();
      const production = productionOf(change);
      const result = productionDrill(server, production);
      assert.equal(result.code, 2);
      assert.equal(outcomeOf(result).code, code);
      assert.deepEqual(steps(server), []);
      assert.deepEqual(production.asked, []);
    });
  }

  test('Production without its connections, over Railway, or another environment with them is refused', () => {
    for (const run of [
      { production: undefined },
      { environment: 'staging' },
      { environment: 'qa', production: undefined },
    ]) {
      const server = fakeServer();
      const result = productionDrill(server, productionOf(), run);
      assert.equal(result.code, 2);
      assert.deepEqual(steps(server), []);
    }
    const server = fakeServer();
    const railway = drill(server, {
      transport: { name: 'railway', toolingRule: 'exact' },
      run: { environment: 'production', production: productionOf().connections },
    });
    assert.equal(outcomeOf(railway).code, 'RESTORE_DRILL_ENVIRONMENT');
    assert.deepEqual(steps(server), []);
  });

  test('no output line holds who a server is, or a credential', () => {
    const result = productionDrill(fakeServer({ noise: CREDENTIAL_URL }));
    for (const value of [COPY.system, COPY.started, LIVE.started, CREDENTIAL_URL]) {
      assert.ok(!result.output.includes(value));
    }
  });

  test('cleanup drops the scratch database of the named run only, after the same proof', () => {
    const cleanupOf = (options, change = {}) => {
      const server = fakeServer(options);
      const lines = [];
      const code = runCleanup({
        environment: 'production',
        transport: fakeTransport(server),
        out: (text) => lines.push(text),
        production: productionOf({ confirm: cleanupConfirmation(RESTORED, RUN_ID) }).connections,
        runId: RUN_ID,
        ...change,
      });
      return { code, server, outcome: JSON.parse(lines.at(-1)) };
    };
    const leftovers = [[SCRATCH, 'yes']];
    const done = cleanupOf({ leftovers });
    assert.equal(done.code, 0);
    assert.ok(done.server.scripts.at(-1).script.includes(productionMarker(RUN_ID)));

    for (const [result, code] of [
      [cleanupOf({ leftovers: [[SCRATCH, 'no']] }), 'RESTORE_DRILL_TARGET'],
      [cleanupOf({ leftovers, identity: LIVE }), 'RESTORE_DRILL_LIVE'],
      [cleanupOf({ leftovers }, { runId: undefined }), 'RESTORE_DRILL_TARGET'],
      [cleanupOf({ leftovers }, { production: undefined }), 'RESTORE_DRILL_LIVE'],
      [
        cleanupOf({ leftovers }, { production: productionOf().connections }),
        'RESTORE_DRILL_CONFIRMATION',
      ],
    ]) {
      assert.equal(result.code, 2);
      assert.equal(result.outcome.code, code);
      nothingWritten(result.server);
    }
  });

  test('a run id or a server identity that is not plain never reaches a script', () => {
    assert.throws(() => productionMarker("x'; DROP"), { code: 'RESTORE_DRILL_TARGET' });
    for (const build of [createScript, restoreScript, dropScript]) {
      assert.throws(() => build(SCRATCH, { marker: "x'" }), { code: 'RESTORE_DRILL_TARGET' });
      // a Production marker without the proven server: no script without its check
      assert.throws(() => build(SCRATCH, { marker: productionMarker(RUN_ID) }), {
        code: 'RESTORE_DRILL_TARGET',
      });
      assert.throws(() => build(SCRATCH, { server: { system: '1 OR true', started: '1' } }), {
        code: 'RESTORE_DRILL_TARGET',
      });
    }
  });

  test('the live service never matches the name of a restored copy', () => {
    assert.doesNotMatch('postgres', RESTORED_SERVICE_PATTERN);
    assert.match(RESTORED, RESTORED_SERVICE_PATTERN);
  });

  test('a restore is finished only once the rule for erased people is decided', () => {
    assert.equal(ERASURE_AFTER_RESTORE.decided, false);
    assert.equal(restoreVerdict().finished, false);
    assert.equal(restoreVerdict({ decided: true, waitsFor: [] }).finished, true);
    assert.equal(restoreVerdict({ waitsFor: [] }).finished, false);
  });
});
