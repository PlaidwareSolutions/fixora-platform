#!/usr/bin/env node
/**
 * FIX-DATA-006, decisions D2 to D6 - the non-production PostgreSQL restore drill.
 *
 *   node scripts/recovery/restore-drill.mjs plan    --environment <development|staging>
 *   node scripts/recovery/restore-drill.mjs run     --environment <development|staging>
 *   node scripts/recovery/restore-drill.mjs cleanup --environment <development|staging>
 *        [--root <dir>] [--api-workdir <path>] [--delivery stdin|argument]
 *
 * Exit codes: 0 passed (or, for `cleanup`, nothing left), 1 rehearsed and failed
 * (`RESTORE_DRILL_MISMATCH`, `RESTORE_DRILL_MIGRATION`), 2 usage error, refusal or inconclusive
 * (every other code, the link guard's refusal included). Output is JSON lines with stable codes.
 *
 * A run dumps the environment's own database and restores it into a scratch database on the same
 * server, `restore_drill_<YYYYMMDDHHMM>` (UTC), marked with a `COMMENT ON DATABASE`; it compares the
 * ledger and every table's row count, runs `migrate --plan` against the scratch database, drops it,
 * and prints one evidence record (D3, D6). It writes nothing to the source database, moves no data
 * between environments and creates no service, proxy or file on the operator's machine. Only
 * `development` and `staging` are accepted (D2), and a live `run` or `cleanup` needs the owner's
 * approval: OD-DATA-006-01 grants it as a standing approval for these two environments while they
 * hold synthetic data only (`docs/runbooks/restore-drill.md`).
 *
 * Every mode first checks the manifest against the rules of `scripts/railway/rules.mjs`, the
 * cross-file ones included, before any CLI call, as `apply.mjs` does: a manifest holding another
 * environment's IDs never re-links a directory (FIX-DEP-002). `plan` prints the steps and the
 * Railway commands and runs nothing. `run` and `cleanup` then pass the existing link guard of
 * `scripts/railway/apply.mjs` (FIX-DEP-001 D1) in the environment's link directory, then reach the
 * database through `railway ssh --service postgres` (the container's own PostgreSQL tools and `PG*`
 * variables) and run step 5 through `railway ssh --service fixora-api`. Each remote script goes on
 * stdin to `sh -s` (`--delivery argument` sends it instead as one quoted remote command string,
 * `sh -c '<script>'`) and ends with its own `DRILL step=N rc=` line; the transport's exit code is
 * never trusted.
 * Every call has a timeout (600 s). Only the drill's own `DRILL` lines and the one
 * `database.migrate.plan` line are read from remote output; nothing else is kept or printed, so no
 * connection string, password or host name can reach the output.
 *
 * `cleanup` drops leftover scratch databases that match the name pattern and carry the marker, and
 * nothing else; an unmarked one is refused (`RESTORE_DRILL_TARGET`) and left for the owner.
 *
 * The local transport (`createLocalTransport`) runs the same steps with the PostgreSQL client tools
 * of this machine against the database a `postgres://` URL names, or, when their major differs from
 * the server's, with the tools of the `postgres:<server major>` image through docker; the CI
 * rehearsal (`restore-drill.integration.mjs`) uses it. It is not reachable from this command line, nor are
 * the two test hooks of `runDrill` (`afterRestore`, `afterCompare`).
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  PRODUCTION,
  checkProductionConnections,
  checkProductionRequest,
  checkProductionTarget,
  restoreVerdict,
} from './production-restore-rules.mjs';
import { RAILWAY_CONFIG_PATH, displayArgs, linkDirOf, linkGuard } from '../railway/apply.mjs';
import { checkManifest, loadContext, manifestPathOf, missingIds } from '../railway/rules.mjs';
import {
  API_SERVICE,
  DATABASE_SERVICE,
  DEFAULT_API_WORKDIR,
  DRILL_ENVIRONMENTS,
  DrillError,
  LINK_GUARD_CODE,
  MIGRATE_STARTED,
  SCRATCH_PATTERN,
  STEPS,
  STEP_TIMEOUT_MS,
  TAG,
  WATCHED_SERVICES,
  apiPreflightScript,
  assertScratchName,
  assertWorkdir,
  checkDeploymentsIdle,
  checkSourceSteady,
  checkTarget,
  classifyMigratePlan,
  clientImageOf,
  clientMajorsOf,
  compareRestore,
  compareScript,
  containerToolsPrelude,
  countsOf,
  createScript,
  deploymentStatuses,
  dropScript,
  evidenceRecord,
  identityOf,
  identityScript,
  isDrillEnvironment,
  leftoverScript,
  leftoversOf,
  ledgerOf,
  localMigrateScript,
  parseMigrateOutput,
  preflightScript,
  productionMarker,
  railwayMigrateScript,
  remoteCommand,
  restoreScript,
  scratchNameAt,
  selectClientTools,
  stepOutput,
  valueOf,
} from './restore-drill-rules.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODES = Object.freeze(['plan', 'run', 'cleanup']);
const DELIVERIES = Object.freeze(['stdin', 'argument']);
const MAX_BUFFER = 32 * 1024 * 1024;

/** The package CLI behind `pnpm --filter @fixora/platform-database db:migrate` (local transport). */
export const DATABASE_CLI = 'platform/database/dist/cli.js';

/** The runtime keys the local transport's `migrate --plan` child receives (D5). */
export const LOCAL_RUNTIME = Object.freeze({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'restore-drill',
  SERVICE_VERSION: 'test',
});

/** A JSON line of the drill's output. */
const line = (record) => JSON.stringify({ tool: TAG, ...record });

/** A child's answer: exit status, stdout, and whether the timeout ended it; stderr is never read. */
function answerOf(result) {
  return {
    status: result.status ?? 1,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    timedOut: result.error?.code === 'ETIMEDOUT',
  };
}

/**
 * The runner of the real Railway CLI in `cwd` (the environment's link directory): `createRunner` of
 * `apply.mjs` plus a per-call timeout (D5). stdin is always a pipe holding `input`; stderr is never
 * read. With `createDir`, `cwd` is created at the first call.
 */
export function createDrillRunner(cwd, { createDir = false, timeoutMs = STEP_TIMEOUT_MS } = {}) {
  let ready = !createDir;
  return (args, { input = '', timeoutMs: limit = timeoutMs } = {}) => {
    if (!ready) {
      try {
        mkdirSync(cwd, { recursive: true });
      } catch {
        throw new DrillError(
          'RESTORE_DRILL_ENVIRONMENT',
          `the link directory ${basename(cwd)} cannot be created; nothing was run`,
        );
      }
      ready = true;
    }
    return answerOf(
      spawnSync('railway', args, {
        cwd,
        encoding: 'utf8',
        input,
        stdio: ['pipe', 'pipe', 'ignore'],
        maxBuffer: MAX_BUFFER,
        timeout: limit,
        killSignal: 'SIGKILL',
      }),
    );
  };
}

/**
 * The Railway transport (D3): the database steps inside the environment's `postgres` service and
 * step 5 inside `fixora-api`, both over `railway ssh`, scoped to the manifest's project and
 * environment; the deployment state read with `railway deployment list --json` (read-only).
 */
export function createRailwayTransport({
  runner,
  ids,
  delivery = 'stdin',
  apiWorkdir = DEFAULT_API_WORKDIR,
  timeoutMs = STEP_TIMEOUT_MS,
}) {
  assertWorkdir(apiWorkdir);
  const scope = ['--project', ids.project, '--environment', ids.environment];
  // `argument`: one quoted remote command string (D3), since the SSH client joins the words after
  // `--` with spaces and the remote shell parses them again; unconfirmed until the first live run.
  const sshArgs = (service, script) =>
    delivery === 'argument'
      ? ['ssh', ...scope, '--service', service, '--', remoteCommand(script)]
      : ['ssh', ...scope, '--service', service, '--', 'sh', '-s'];
  const ssh = (service, script) =>
    runner(sshArgs(service, script), {
      input: delivery === 'argument' ? '' : script,
      timeoutMs,
    });
  const deploymentArgs = (service) => [
    'deployment',
    'list',
    '--service',
    service,
    ...scope,
    '--limit',
    '10',
    '--json',
  ];
  return {
    name: 'railway',
    service: DATABASE_SERVICE,
    toolingRule: 'exact',
    database: (script) => ssh(DATABASE_SERVICE, script),
    migratePlan: (scratch) => ssh(API_SERVICE, railwayMigrateScript(scratch, apiWorkdir)),
    preflight() {
      for (const service of WATCHED_SERVICES) {
        const answer = runner(deploymentArgs(service), { input: '', timeoutMs });
        let statuses;
        if (!answer.timedOut && answer.status === 0) {
          try {
            statuses = deploymentStatuses(JSON.parse(answer.stdout));
          } catch {
            statuses = undefined;
          }
        }
        checkDeploymentsIdle(service, statuses);
      }
      const { records, rc } = stepOutput(1, ssh(API_SERVICE, apiPreflightScript(apiWorkdir)), {
        probe: true,
      });
      if (rc !== 0 || valueOf(records, 'api_tools') !== 'ok') {
        throw new DrillError(
          'RESTORE_DRILL_TOOLING',
          `${API_SERVICE} lacks its working directory, node or pnpm`,
        );
      }
      if (valueOf(records, 'api_database_url') !== 'ok') {
        throw new DrillError(
          'RESTORE_DRILL_TOOLING',
          `${API_SERVICE}'s DATABASE_URL is missing or does not parse, so step 5 could not reach the scratch database`,
        );
      }
      return { deployedCommit: valueOf(records, 'commit') ?? 'none' };
    },
    /** The calls a run makes, as `plan` prints them (the scripts go on stdin). */
    commands() {
      const shown = (service) => [
        ...displayArgs(['ssh', ...scope, '--service', service, '--']),
        delivery === 'argument' ? '"sh -c \'<script>\'"' : 'sh -s < <script>',
      ];
      return [
        ...WATCHED_SERVICES.map((service) => ({
          step: 1,
          service,
          command: displayArgs(deploymentArgs(service)).join(' '),
        })),
        { step: 1, service: DATABASE_SERVICE, command: shown(DATABASE_SERVICE).join(' ') },
        { step: 1, service: API_SERVICE, command: shown(API_SERVICE).join(' ') },
        ...[2, 3, 4].map((step) => ({
          step,
          service: DATABASE_SERVICE,
          command: shown(DATABASE_SERVICE).join(' '),
        })),
        { step: 5, service: API_SERVICE, command: shown(API_SERVICE).join(' ') },
        { step: 6, service: DATABASE_SERVICE, command: shown(DATABASE_SERVICE).join(' ') },
      ];
    },
  };
}

/** The child environment every local process starts from: `PATH` and the login names, no secret. */
export function baseEnvironment() {
  // The login a URL without a user falls back to (psql and the `pg` driver alike).
  return Object.fromEntries(
    [
      ['PATH', process.env.PATH ?? '/usr/bin:/bin'],
      ['HOME', process.env.HOME],
      ['USER', process.env.USER],
      ['LOGNAME', process.env.LOGNAME],
    ].filter(([, value]) => value !== undefined),
  );
}

/**
 * The libpq environment (`PG*`) of a `postgres://` URL, the database it names as `PGDATABASE`;
 * refuses (`RESTORE_DRILL_ENVIRONMENT`) any other URL without echoing it.
 */
export function pgEnvironmentOf(databaseUrl) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    url = undefined;
  }
  if (url === undefined || !['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new DrillError('RESTORE_DRILL_ENVIRONMENT', 'the source is not a postgres:// URL');
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (database === '') {
    throw new DrillError('RESTORE_DRILL_ENVIRONMENT', 'the source URL names no database');
  }
  return {
    url,
    env: {
      ...baseEnvironment(),
      PGHOST: url.hostname.replace(/^\[|\]$/g, '') || 'localhost',
      PGPORT: url.port || '5432',
      PGDATABASE: database,
      PGCONNECT_TIMEOUT: '10',
      ...(url.username === '' ? {} : { PGUSER: decodeURIComponent(url.username) }),
      ...(url.password === '' ? {} : { PGPASSWORD: decodeURIComponent(url.password) }),
      ...(url.searchParams.has('sslmode') ? { PGSSLMODE: url.searchParams.get('sslmode') } : {}),
    },
  };
}

/** The docker client's own settings, passed through when set (no secret): the container path. */
const DOCKER_VARIABLES = Object.freeze([
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
]);

/** `PATH`, the login names and the docker client's own settings of this process. */
function dockerEnvironment() {
  return {
    ...baseEnvironment(),
    ...Object.fromEntries(
      DOCKER_VARIABLES.filter((name) => process.env[name] !== undefined).map((name) => [
        name,
        process.env[name],
      ]),
    ),
  };
}

/** Whether a docker daemon answers here (`docker version`); read only, nothing pulled or run. */
export function dockerAvailable({ spawn = spawnSync } = {}) {
  const result = spawn('docker', ['version', '--format', '{{.Server.Version}}'], {
    env: dockerEnvironment(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
  return result.status === 0 && typeof result.stdout === 'string' && result.stdout.trim() !== '';
}

/**
 * The local transport (D5; `service` is the service this connection stands for, which a Production
 * drill checks): the same scripts run by this machine's `sh` against the server and
 * database `databaseUrl` names (the source); step 5 runs the database package's CLI with the four
 * runtime keys and the scratch database's URL in the child's environment, never on a command line.
 * Step 1 reports the client and server majors; `useClientTools` (called by `runDrill` with
 * `selectClientTools`'s answer, rule `local`) keeps the runner's own `pg_dump` and `pg_restore`
 * when their majors equal the server's, and otherwise puts `containerToolsPrelude` before every
 * later database script, so the tools of `postgres:<server major>` run through docker with the
 * connection passed as variable names only; without docker (`containerAvailable`, by default
 * `dockerAvailable`) the run is refused (`RESTORE_DRILL_TOOLING`). `spawn` replaces `spawnSync` in
 * tests. Used by the CI rehearsal; never by the CLI.
 */
export function createLocalTransport({
  databaseUrl,
  service,
  root = REPO_ROOT,
  timeoutMs = STEP_TIMEOUT_MS,
  containerAvailable = () => dockerAvailable(),
  spawn = spawnSync,
}) {
  const { url, env: pgEnv } = pgEnvironmentOf(databaseUrl);
  const cli = join(root, DATABASE_CLI);
  if (!existsSync(cli)) {
    throw new DrillError(
      'RESTORE_DRILL_TOOLING',
      `${DATABASE_CLI} is missing; build the database package first (pnpm build)`,
    );
  }
  const base = baseEnvironment();
  // The container's login: the URL's user, else the login a local client would fall back to.
  const containerEnv = {
    ...dockerEnvironment(),
    ...pgEnv,
    ...(pgEnv.PGUSER === undefined && base.USER !== undefined ? { PGUSER: base.USER } : {}),
  };
  let prelude = '';
  let env = pgEnv;
  const run = (script, childEnv) =>
    answerOf(
      spawn('sh', ['-s'], {
        cwd: root,
        env: childEnv,
        encoding: 'utf8',
        input: script,
        stdio: ['pipe', 'pipe', 'ignore'],
        maxBuffer: MAX_BUFFER,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
      }),
    );
  return {
    name: 'local',
    service,
    toolingRule: 'local',
    containerAvailable,
    useClientTools(tools) {
      if (tools.client === 'container') {
        prelude = containerToolsPrelude(tools.server);
        env = containerEnv;
      } else {
        prelude = '';
        env = pgEnv;
      }
    },
    database: (script) => run(`${prelude}${script}`, env),
    migratePlan(scratch) {
      assertScratchName(scratch);
      const target = new URL(url.href);
      target.pathname = `/${scratch}`;
      return run(localMigrateScript(), {
        ...base,
        ...LOCAL_RUNTIME,
        DATABASE_URL: target.href,
        DRILL_NODE: process.execPath,
        DRILL_DATABASE_CLI: cli,
      });
    },
  };
}

const iso = (date) => date.toISOString();

/** Asks one server who it is; whatever cannot be read stays unknown, which the rules refuse. */
function readIdentity(ask) {
  try {
    const { records, rc } = stepOutput(1, ask(identityScript()), { probe: true });
    return rc === 0 ? identityOf(records) : undefined;
  } catch (error) {
    if (!(error instanceof DrillError)) throw error;
    return undefined;
  }
}

/**
 * Production only (FIX-PROD-001): proves that `transport` reaches a restored copy and not the live
 * database. `production.live` and `production.application` are transports too: the live service and the
 * application's own connection, asked for nothing else. Returns the copy's identity, which every later
 * session that writes checks again; given a `proven` one, the copy must still be that server.
 */
function proveCopy(transport, production, proven) {
  const live = readIdentity(production.live.database);
  const application = readIdentity(production.application.database);
  const copy = readIdentity(transport.database);
  const liveAfter = readIdentity(production.live.database);
  checkProductionTarget({ live, application, copy, liveAfter });
  if (proven !== undefined && copy.started !== proven.started) {
    throw new DrillError(
      'RESTORE_DRILL_LIVE',
      'the restored copy restarted or moved during the drill; nothing was restored',
    );
  }
  return { system: copy.system, started: copy.started };
}

/**
 * Before anything runs: Production only with its own connections, a named copy and the typed
 * confirmation, and never over Railway, whose Production calls do not exist yet; and those only for
 * Production. Throws otherwise.
 */
function checkEnvironmentOf({ environment, transport, production, cleanupOf }) {
  if (environment !== PRODUCTION) {
    if (production === undefined && isDrillEnvironment(environment)) return;
    throw new DrillError(
      'RESTORE_DRILL_ENVIRONMENT',
      'the environment is not one the drill knows, or it was given Production connections; nothing was run',
    );
  }
  if (transport.name !== 'local') {
    throw new DrillError(
      'RESTORE_DRILL_ENVIRONMENT',
      'a drill of Production is rehearsed locally only; nothing was run',
    );
  }
  checkProductionRequest({
    service: production?.service,
    confirm: production?.confirm,
    ...(cleanupOf === undefined ? {} : { cleanupOf }),
  });
  checkProductionConnections({ ...production, target: transport });
}

/**
 * One drill (D3): preflight, create and mark, dump and restore with the source counted before and
 * after, compare, `migrate --plan`, drop (always, once step 2 created the database), evidence.
 * Returns the exit code. `transport` is `createRailwayTransport` or `createLocalTransport` (or a
 * test fake); `production` (FIX-PROD-001) is `{ service, confirm, live, application }`, the last two transports, and required for,
 * and only for, `production`; `scratch` overrides the name built from `now` (tests only); `hooks.afterRestore`
 * (between steps 3 and 4) and `hooks.afterCompare` (between steps 4 and 5) are test hooks, given
 * `{ scratch }`, which the command line never passes.
 */
export function runDrill({
  transport,
  environment,
  out = console.log,
  now = () => new Date(),
  clock = () => performance.now(),
  drillCommit = 'unknown',
  scratch: scratchOverride,
  hooks = {},
  production,
  runId = randomBytes(16).toString('hex'),
}) {
  const state = {
    environment,
    transport: transport.name,
    drillCommit,
    deployedCommit: transport.name === 'railway' ? 'unknown' : null,
    startedAt: iso(now()),
    durations: {},
    dropped: false,
    result: 'refused',
  };
  let created = false;
  let failure;
  /** The marker, and for Production the proven server, that the scripts carry. */
  let bound = {};
  const timed = (step, action) => {
    const started = clock();
    try {
      const value = action();
      out(line({ event: 'step', step, name: STEPS[step], result: 'ok' }));
      return value;
    } finally {
      state.durations[STEPS[step]] = Math.round(clock() - started);
    }
  };
  try {
    checkEnvironmentOf({ environment, transport, production });
    if (production !== undefined) {
      bound = { marker: productionMarker(runId) };
      const { finished, waitsFor } = restoreVerdict();
      state.production = {
        restored_service: production.service,
        run_id: runId,
        told_apart: false,
        restore_finished: finished,
        waits_for: waitsFor,
      };
    }
    // The name is built and checked before any script exists (D4).
    const scratch = assertScratchName(scratchOverride ?? scratchNameAt(now()));
    state.scratch = scratch;

    timed(1, () => {
      if (production !== undefined) {
        bound = { ...bound, server: proveCopy(transport, production) };
        state.production.told_apart = true;
      }
      const { records, rc } = stepOutput(1, transport.database(preflightScript(bound)), {
        probe: true,
      });
      // The majors and how the tools run, printed whatever the choice (`refused` included).
      let tools;
      try {
        tools = selectClientTools(records, transport.toolingRule, {
          containerAvailable: transport.containerAvailable,
        });
      } finally {
        const majors = clientMajorsOf(records);
        out(
          line({
            event: 'tooling',
            server_major: majors.server,
            pg_dump_major: majors.dump,
            pg_restore_major: majors.restore,
            client_tools:
              tools === undefined
                ? 'refused'
                : tools.client === 'container'
                  ? `docker ${clientImageOf(tools.server)}`
                  : 'direct',
          }),
        );
      }
      state.serverMajor = tools.server;
      transport.useClientTools?.(tools);
      if (rc !== 0) {
        throw new DrillError(
          'RESTORE_DRILL_INCONCLUSIVE',
          `the preflight script exited ${String(rc)}`,
        );
      }
      const source = valueOf(records, 'source');
      if (source === undefined) {
        throw new DrillError('RESTORE_DRILL_INCONCLUSIVE', 'the source database was not reported');
      }
      checkTarget(scratch, source);
      const leftovers = leftoversOf(records);
      if (leftovers.length > 0) {
        const marked = leftovers.filter((entry) => entry.marked).length;
        throw new DrillError(
          'RESTORE_DRILL_STALE',
          `${String(leftovers.length)} scratch database(s) from an earlier run exist (${String(marked)} marked); run cleanup first (it drops marked ones only)`,
        );
      }
      if (transport.preflight !== undefined) {
        state.deployedCommit = transport.preflight().deployedCommit;
      }
    });

    timed(2, () => {
      let rc;
      try {
        ({ rc } = stepOutput(2, transport.database(createScript(scratch, bound))));
      } catch (error) {
        if (!(error instanceof DrillError)) throw error;
        throw leftAfterCreate(transport, scratch, error, bound);
      }
      if (rc !== 0) {
        throw leftAfterCreate(
          transport,
          scratch,
          new DrillError(
            'RESTORE_DRILL_INCONCLUSIVE',
            `the scratch database could not be created and marked (rc ${String(rc)})`,
          ),
          bound,
        );
      }
      created = true;
    });

    const sourceRead = timed(3, () => {
      // a cutover or a new follower since step 1 is refused before the long write
      if (production !== undefined) proveCopy(transport, production, bound.server);
      const { records, rc } = stepOutput(3, transport.database(restoreScript(scratch, bound)));
      if (rc !== 0) {
        const dump = valueOf(records, 'dump_rc') ?? 'none';
        const script = valueOf(records, 'script_rc') ?? 'none';
        const restore = valueOf(records, 'restore_rc') ?? 'none';
        throw new DrillError(
          'RESTORE_DRILL_INCONCLUSIVE',
          `the dump and restore did not complete (rc ${String(rc)}; pg_dump ${dump}, pg_restore ${script}, psql ${restore})`,
        );
      }
      const before = { counts: countsOf(records, 'before'), ledger: ledgerOf(records, 'before') };
      const after = { counts: countsOf(records, 'after'), ledger: ledgerOf(records, 'after') };
      checkSourceSteady(before, after);
      const start = Number(valueOf(records, 'restore_start_ms'));
      const end = Number(valueOf(records, 'restore_end_ms'));
      state.restoreMs = Number.isFinite(start) && Number.isFinite(end) ? end - start : null;
      return before;
    });

    hooks.afterRestore?.({ scratch });

    timed(4, () => {
      const { records, rc } = stepOutput(4, transport.database(compareScript(scratch)));
      if (rc !== 0) {
        throw new DrillError(
          'RESTORE_DRILL_INCONCLUSIVE',
          `the comparison could not read both databases (rc ${String(rc)})`,
        );
      }
      // Against the source as step 3 read it, never the live source (D3, D4).
      state.compared = compareRestore({
        source: sourceRead.counts,
        scratch: countsOf(records, 'scratch'),
        sourceLedger: sourceRead.ledger,
        scratchLedger: ledgerOf(records, 'scratch'),
      });
    });

    hooks.afterCompare?.({ scratch });

    timed(5, () => {
      const answer = transport.migratePlan(scratch);
      const { records, rc } = stepOutput(5, answer);
      if (transport.name === 'railway') {
        const commit = valueOf(records, 'commit') ?? 'none';
        if (commit !== state.deployedCommit) {
          throw new DrillError(
            'RESTORE_DRILL_INCONCLUSIVE',
            'the deployed fixora-api commit changed during the drill; run it again',
          );
        }
      }
      if (valueOf(records, 'migrate_started') !== 'yes') {
        // The wrapper failed before migrate --plan ran (no working directory, no URL to rewrite):
        // nothing about the copy is known, so it is inconclusive, never a migration failure.
        throw new DrillError(
          'RESTORE_DRILL_INCONCLUSIVE',
          `step 5 (migrate-plan) did not reach migrate --plan (rc ${String(rc)}; no "${MIGRATE_STARTED}" line)`,
        );
      }
      const parsed = parseMigrateOutput(answer.stdout);
      state.plan = parsed.plan;
      classifyMigratePlan(rc, parsed);
    });
    state.result = 'passed';
  } catch (error) {
    if (!(error instanceof DrillError)) throw error;
    failure = error;
    state.result = error.exitCode === 1 ? 'failed' : 'refused';
    state.code = error.code;
  } finally {
    if (created) {
      const dropFailure = dropScratch(transport, state, out, clock, bound);
      if (dropFailure !== undefined && failure === undefined) {
        failure = dropFailure;
        state.result = 'refused';
        state.code = dropFailure.code;
      }
    }
    state.endedAt = iso(now());
    out(JSON.stringify(evidenceRecord(state)));
  }
  out(
    line({
      event: 'outcome',
      result: state.result,
      code: failure?.code ?? null,
      exit: failure?.exitCode ?? 0,
      message:
        failure?.message ??
        (state.production?.restore_finished === false
          ? `the backup can be restored and read; the restore is NOT finished: what happens to people erased after the backup is not decided (${state.production.waits_for.join(', ')})`
          : 'restored, compared and migrate --plan up-to-date'),
    }),
  );
  return failure?.exitCode ?? 0;
}

/**
 * After step 2 failed or could not be read (D4): the server may still have run the `CREATE
 * DATABASE`, and the marker comment may have failed after it. Lists the leftovers and reports the
 * run's own name if it is there: marked, `RESTORE_DRILL_STALE` (run `cleanup`); unmarked,
 * `RESTORE_DRILL_TARGET` (`cleanup` refuses it; it is left for the owner). It is never dropped
 * here: preflight saw no such database, but a concurrent run could have made the same name. Returns
 * the error the run ends with; the original one when the name is not there.
 */
function leftAfterCreate(transport, scratch, original, bound) {
  let entry;
  try {
    const { records, rc } = stepOutput(1, transport.database(leftoverScript(bound)), {
      probe: true,
    });
    if (rc !== 0) throw new DrillError('RESTORE_DRILL_INCONCLUSIVE', 'the listing failed');
    entry = leftoversOf(records).find((candidate) => candidate.name === scratch);
  } catch (error) {
    if (!(error instanceof DrillError)) throw error;
    return new DrillError(
      original.code,
      `${original.message}; whether ${scratch} remains could not be read, so it may remain: run cleanup`,
    );
  }
  if (entry === undefined) return original;
  if (entry.marked) {
    return new DrillError(
      'RESTORE_DRILL_STALE',
      `${original.message}; ${scratch} was created and marked and remains: run cleanup`,
    );
  }
  return new DrillError(
    'RESTORE_DRILL_TARGET',
    `${original.message}; ${scratch} was created without the drill marker and remains: cleanup refuses it, so it is left for the owner`,
  );
}

/**
 * Step 6: drops the run's scratch database (name checked by the script builder, marker checked by
 * the server in the drop statement itself) and reports the result. Returns the failure, if any,
 * which is never hidden: an unmarked database is `RESTORE_DRILL_TARGET`, one still present (a failed
 * or timed-out drop) `RESTORE_DRILL_STALE`.
 */
function dropScratch(transport, state, out, clock, bound) {
  const started = clock();
  let failure;
  try {
    const { records, rc } = stepOutput(6, transport.database(dropScript(state.scratch, bound)));
    const target = valueOf(records, 'target');
    const remaining = valueOf(records, 'remaining');
    if (target === 'unmarked') {
      failure = new DrillError(
        'RESTORE_DRILL_TARGET',
        'the scratch database does not carry the drill marker; it was not dropped',
      );
    } else if (rc !== 0 || remaining !== '0') {
      failure = new DrillError(
        'RESTORE_DRILL_STALE',
        'the scratch database could not be dropped; run cleanup',
      );
    } else {
      state.dropped = true;
    }
  } catch (error) {
    if (!(error instanceof DrillError)) throw error;
    failure = new DrillError(
      'RESTORE_DRILL_STALE',
      `the drop did not complete (${error.message}); the scratch database may remain, run cleanup`,
    );
  } finally {
    state.durations[STEPS[6]] = Math.round(clock() - started);
  }
  out(
    line({
      event: 'step',
      step: 6,
      name: STEPS[6],
      result: failure === undefined ? 'ok' : 'failed',
      ...(failure === undefined ? {} : { code: failure.code, message: failure.message }),
    }),
  );
  return failure;
}

/**
 * Cleanup (D4; for Production `production` and `runId`, whose own scratch database is the only one
 * it may drop, after the same proof as a run): lists the scratch databases left on the server and drops each one that matches the
 * pattern and carries the marker; an unmarked one (at the listing or, by the server's own check, at
 * the drop), or a name the pattern refuses, is reported as `RESTORE_DRILL_TARGET` and left alone; a
 * drop that did not complete is `RESTORE_DRILL_STALE`. Returns 0 when nothing is left, else 2; the
 * outcome line carries `RESTORE_DRILL_TARGET` if any database was refused (it needs the owner),
 * else `RESTORE_DRILL_STALE`.
 */
export function runCleanup({ transport, out = console.log, environment, production, runId }) {
  let exitCode = 0;
  const codes = new Set();
  const refuse = (record) => {
    exitCode = 2;
    codes.add(record.code);
    out(line({ event: 'cleanup', ...record }));
  };
  try {
    checkEnvironmentOf({ environment, transport, production, cleanupOf: runId ?? '' });
    const bound =
      production === undefined
        ? {}
        : { marker: productionMarker(runId), server: proveCopy(transport, production) };
    const { records, rc } = stepOutput(1, transport.database(leftoverScript(bound)), {
      probe: true,
    });
    if (rc !== 0) {
      throw new DrillError('RESTORE_DRILL_INCONCLUSIVE', `the listing script exited ${String(rc)}`);
    }
    const source = valueOf(records, 'source');
    const leftovers = leftoversOf(records);
    for (const entry of leftovers) {
      if (!SCRATCH_PATTERN.test(entry.name) || entry.name === source) {
        refuse({
          result: 'refused',
          code: 'RESTORE_DRILL_TARGET',
          message: 'a listed database is not a scratch database; it was not dropped',
        });
        continue;
      }
      if (!entry.marked) {
        refuse({
          database: entry.name,
          result: 'refused',
          code: 'RESTORE_DRILL_TARGET',
          message:
            'does not carry the drill marker; cleanup drops marked databases only, so it is left for the owner',
        });
        continue;
      }
      let dropped = false;
      let target;
      try {
        const drop = stepOutput(6, transport.database(dropScript(entry.name, bound)));
        target = valueOf(drop.records, 'target');
        dropped =
          drop.rc === 0 && target === 'marked' && valueOf(drop.records, 'remaining') === '0';
      } catch (error) {
        if (!(error instanceof DrillError)) throw error;
      }
      if (dropped) {
        out(line({ event: 'cleanup', database: entry.name, result: 'dropped' }));
      } else if (target === 'unmarked') {
        refuse({
          database: entry.name,
          result: 'refused',
          code: 'RESTORE_DRILL_TARGET',
          message:
            'lost the drill marker before the drop, so the server did not drop it; it is left for the owner',
        });
      } else {
        refuse({
          database: entry.name,
          result: 'failed',
          code: 'RESTORE_DRILL_STALE',
          message: 'could not be dropped; it remains',
        });
      }
    }
    out(
      line({
        event: 'outcome',
        result: exitCode === 0 ? 'clean' : 'refused',
        code: codes.has('RESTORE_DRILL_TARGET')
          ? 'RESTORE_DRILL_TARGET'
          : codes.has('RESTORE_DRILL_STALE')
            ? 'RESTORE_DRILL_STALE'
            : null,
        exit: exitCode,
        message: `${String(leftovers.length)} scratch database(s) found`,
      }),
    );
    return exitCode;
  } catch (error) {
    if (!(error instanceof DrillError)) throw error;
    out(
      line({
        event: 'outcome',
        result: 'refused',
        code: error.code,
        exit: error.exitCode,
        message: error.message,
      }),
    );
    return error.exitCode;
  }
}

/** The repository commit the drill runs from, or `unknown`. */
function headCommit(root) {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? result.stdout.trim() : 'unknown';
}

const refusalLine = (code, message, exit = 2) =>
  line({ event: 'outcome', result: 'refused', code, exit, message });

/**
 * Runs one mode; returns the exit code. `runner` is the Railway CLI, `manifest` an already parsed
 * manifest, `railwayConfig` the CLI's link record file, `now`, `clock` and `drillCommit` fixed
 * values (all injected by the tests); `out` is the only output channel.
 */
export function main(
  argv,
  {
    runner: injectedRunner,
    out = console.log,
    root = REPO_ROOT,
    manifest: injected,
    railwayConfig = RAILWAY_CONFIG_PATH,
    now,
    clock,
    drillCommit,
    timeoutMs = STEP_TIMEOUT_MS,
  } = {},
) {
  const usage = `${TAG} ERROR usage: restore-drill.mjs ${MODES.join('|')} --environment <${DRILL_ENVIRONMENTS.join('|')}> [--root <dir>] [--api-workdir <path>] [--delivery ${DELIVERIES.join('|')}]`;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        environment: { type: 'string' },
        root: { type: 'string' },
        'api-workdir': { type: 'string' },
        delivery: { type: 'string' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    out(usage);
    return 2;
  }
  const [mode, ...rest] = parsed.positionals;
  const delivery = parsed.values.delivery ?? 'stdin';
  if (!MODES.includes(mode) || rest.length > 0 || !DELIVERIES.includes(delivery)) {
    out(usage);
    return 2;
  }
  const environment = parsed.values.environment;
  if (!isDrillEnvironment(environment)) {
    out(
      refusalLine(
        'RESTORE_DRILL_ENVIRONMENT',
        `--environment must be ${DRILL_ENVIRONMENTS.join(' or ')} (production and any other name are refused); nothing was run`,
      ),
    );
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  let manifest;
  try {
    manifest =
      injected === undefined
        ? JSON.parse(readFileSync(resolve(base, manifestPathOf(environment)), 'utf8'))
        : structuredClone(injected);
  } catch {
    out(refusalLine('RESTORE_DRILL_ENVIRONMENT', `${manifestPathOf(environment)} cannot be read`));
    return 2;
  }
  if (manifest?.environment?.name !== environment) {
    out(
      refusalLine(
        'RESTORE_DRILL_ENVIRONMENT',
        `${manifestPathOf(environment)} is not the ${environment} manifest; nothing was run`,
      ),
    );
    return 2;
  }
  const missing = missingIds(manifest);
  if (missing.length > 0) {
    out(
      refusalLine(
        'RESTORE_DRILL_ENVIRONMENT',
        `the ${environment} manifest's ${missing.join(', ')} ID(s) are not set; nothing was run`,
      ),
    );
    return 2;
  }
  // The rules, the cross-file ones included, before any CLI call, as apply.mjs runs them: a manifest
  // holding another environment's IDs never re-links a directory (FIX-DEP-002).
  let findings;
  try {
    findings = checkManifest(manifest, loadContext(base, { environment }));
  } catch {
    out(
      refusalLine(
        'RESTORE_DRILL_ENVIRONMENT',
        'the repository references the manifest rules need cannot be read; nothing was run',
      ),
    );
    return 2;
  }
  if (findings.length > 0) {
    const codes = [...new Set(findings.map((item) => item.code))].sort();
    out(
      refusalLine(
        'RESTORE_DRILL_ENVIRONMENT',
        `${manifestPathOf(environment)} breaks ${String(findings.length)} rule(s) (${codes.join(', ')}; apply.mjs plan --environment ${environment} names them); nothing was run`,
      ),
    );
    return 2;
  }
  const ids = { project: manifest.project.id, environment: manifest.environment.id };
  const linkDir = linkDirOf(base, environment);
  try {
    const runner =
      injectedRunner ??
      createDrillRunner(linkDir, { createDir: environment !== 'development', timeoutMs });
    const transport = createRailwayTransport({
      runner,
      ids,
      delivery,
      apiWorkdir: parsed.values['api-workdir'] ?? DEFAULT_API_WORKDIR,
      timeoutMs,
    });
    if (mode === 'plan') {
      const scratch = scratchNameAt((now ?? (() => new Date()))());
      out(line({ event: 'plan', environment, scratch_database: scratch, runs: 'nothing' }));
      for (const step of [1, 2, 3, 4, 5, 6]) {
        out(line({ event: 'plan-step', step, name: STEPS[step] }));
      }
      for (const command of transport.commands()) out(line({ event: 'plan-command', ...command }));
      return 0;
    }
    try {
      linkGuard(manifest, runner, {
        root: linkDir,
        configPath: railwayConfig,
        protect: environment === 'development' ? undefined : base,
      });
    } catch (error) {
      if (typeof error?.exitCode !== 'number') throw error;
      out(refusalLine(LINK_GUARD_CODE, error.message));
      return 2;
    }
    if (mode === 'cleanup') return runCleanup({ transport, out, environment });
    return runDrill({
      transport,
      environment,
      out,
      ...(now === undefined ? {} : { now }),
      ...(clock === undefined ? {} : { clock }),
      drillCommit: drillCommit ?? headCommit(base),
    });
  } catch (error) {
    if (!(error instanceof DrillError)) throw error;
    out(refusalLine(error.code, error.message, error.exitCode));
    return error.exitCode;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
