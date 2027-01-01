/**
 * FIX-PROD-001 (preparation): the rules of a Production drill on real servers, all of them throwaway
 * containers of this machine. One server plays the live service. Its physical copy, taken with
 * `pg_basebackup`, plays the service a provider restores a backup into, so the two carry the same
 * system identifier, as a real one does. The live one has the two Production logins (FIX-DEP-008 D-2)
 * and the application is asked over its own. A third server follows the copy, for the test that needs
 * one. Nothing but these containers is contacted.
 *
 *   node --test scripts/recovery/production-restore.integration.mjs
 *   (root: pnpm test:integration:recovery)
 *
 * Needs docker, the PostgreSQL client tools (as `restore-drill.integration.mjs`) and the built
 * `platform/database/dist`; fails without them, nothing is skipped. Removes the containers and the
 * volume by the exact names it gave them.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { cleanupConfirmation, runConfirmation } from './production-restore-rules.mjs';
import { productionMarker } from './restore-drill-rules.mjs';
import {
  DATABASE_CLI,
  LOCAL_RUNTIME,
  baseEnvironment,
  createLocalTransport,
  pgEnvironmentOf,
  runCleanup,
  runDrill,
} from './restore-drill.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const IMAGE = 'postgres:16';
const DATABASE = 'fixora_drill';
const SERVICE = 'postgres-restored-202612280000';
const NAME = `fixora-restore-drill-${String(process.pid)}`;
const LIVE = `${NAME}-live`;
const COPY = `${NAME}-copy`;
const FOLLOWER = `${NAME}-follower`;
const VOLUME = `${NAME}-backup`;
const MIGRATOR = 'fixora_migrator';
const APPLICATION = 'fixora_app';

function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 180_000 });
  assert.equal(result.status, 0, `docker ${args[0]} failed: ${result.stderr ?? ''}`);
  return result.stdout.trim();
}

/** Runs SQL inside a container of this test, as its administrator. */
const sql = (container, text, database = DATABASE) =>
  docker(
    ...['exec', container, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
    ...['-U', 'postgres', '-d', database, '-c', text],
  );

async function answering(container) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    // over TCP: the server the image starts for its own set-up listens on the socket only
    const probe = ['exec', container, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres'];
    if (spawnSync('docker', probe).status === 0) return;
    await sleep(500);
  }
  assert.fail('a test server did not start');
}

function urlOf(container, login = 'postgres') {
  const port = docker('port', container, '5432/tcp').split('\n')[0].split(':').at(-1);
  return `postgres://${login}@127.0.0.1:${port}/${DATABASE}`;
}

const databases = (container) =>
  sql(container, 'SELECT datname FROM pg_database ORDER BY datname').split('\n');
const systemOf = (container) => sql(container, 'SELECT system_identifier FROM pg_control_system()');

let live;
/** The live server over the application's own login, which owns nothing. */
let app;
let copy;
let untouched;

const transportTo = (databaseUrl) => createLocalTransport({ databaseUrl, root: repoRoot });

/** The database package's CLI; returns what it printed. */
function databaseCli(args, databaseUrl) {
  const result = spawnSync(process.execPath, [join(repoRoot, DATABASE_CLI), ...args], {
    cwd: repoRoot,
    env: {
      ...baseEnvironment(),
      ...LOCAL_RUNTIME,
      ...(databaseUrl === undefined ? {} : { DATABASE_URL: databaseUrl }),
    },
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, `${args[0]} failed on the test server`);
  return result.stdout;
}

/** One Production drill; `application` is what the application is connected to. */
function drill({
  target = transportTo(copy),
  source = live,
  application = app,
  hooks = {},
  runId,
} = {}) {
  const lines = [];
  const code = runDrill({
    transport: target,
    environment: 'production',
    out: (text) => lines.push(text),
    hooks,
    ...(runId === undefined ? {} : { runId }),
    production: {
      service: SERVICE,
      confirm: runConfirmation(SERVICE),
      live: transportTo(source).database,
      application: transportTo(application).database,
    },
  });
  const records = lines.map((text) => JSON.parse(text));
  return {
    code,
    output: lines.join('\n'),
    outcome: records.find((record) => record.event === 'outcome'),
    evidence: records.find((record) => record.event === 'evidence'),
  };
}

/** A transport to the copy that leads to the live server from the first script `when` picks on. */
function rerouted(when) {
  const target = transportTo(copy);
  const other = transportTo(live);
  let moved = false;
  return {
    ...target,
    useClientTools(tools) {
      target.useClientTools(tools);
      other.useClientTools(tools);
    },
    database(script) {
      moved ||= when(script);
      return (moved ? other : target).database(script);
    },
  };
}

function markedDatabase(container, name, marker) {
  sql(container, `CREATE DATABASE "${name}"`);
  sql(container, `COMMENT ON DATABASE "${name}" IS '${marker}'`);
}

const newRun = () => randomBytes(16).toString('hex');

describe('a Production drill on real servers: a live one and its physical copy', () => {
  before(async () => {
    docker('volume', 'create', VOLUME);
    const run = ['run', '-d', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust'];
    docker(...run, '--name', LIVE, '-e', `POSTGRES_DB=${DATABASE}`, '-v', `${VOLUME}:/copy`, IMAGE);
    await answering(LIVE);
    live = urlOf(LIVE);
    app = urlOf(LIVE, APPLICATION);
    const logins = databaseCli(
      ['roles', '--database', DATABASE, '--migrator', MIGRATOR].concat('--app', APPLICATION),
    );
    sql(LIVE, logins);
    databaseCli(['migrate'], urlOf(LIVE, MIGRATOR));
    sql(
      LIVE,
      "INSERT INTO platform.audit_events (actor_type, actor_id, action, correlation_id) VALUES ('system', 'synthetic-1', 'drill.synthetic', 'c-1')",
    );
    docker(
      'exec',
      LIVE,
      'pg_basebackup',
      '-U',
      'postgres',
      '-D',
      '/copy/data',
      '-X',
      'stream',
      '-c',
      'fast',
    );
    docker('exec', LIVE, 'chown', '-R', 'postgres:postgres', '/copy/data');
    docker(...run, ...['--name', COPY, '-v', `${VOLUME}:/copy`, '-e', 'PGDATA=/copy/data', IMAGE]);
    await answering(COPY);
    copy = urlOf(COPY);
    untouched = databases(LIVE);
  });

  after(() => {
    for (const container of [FOLLOWER, COPY, LIVE])
      spawnSync('docker', ['rm', '-f', '-v', container]);
    spawnSync('docker', ['volume', 'rm', VOLUME]);
  });

  test('the copy carries the identifier of the live server and is still told apart, restored and dropped', () => {
    assert.equal(systemOf(COPY), systemOf(LIVE));
    const result = drill();
    assert.equal(result.code, 0, JSON.stringify(result.outcome));
    assert.equal(result.evidence.production.told_apart, true);
    assert.equal(result.evidence.scratch_dropped, true);
    assert.ok(result.evidence.rows_compared > 0);
    assert.equal(result.evidence.production.restore_finished, false);
    assert.match(result.outcome.message, /NOT finished/);
    assert.deepEqual(databases(COPY), untouched);
    assert.deepEqual(databases(LIVE), untouched);
    const { url } = pgEnvironmentOf(copy);
    for (const value of [systemOf(LIVE), url.port, 'synthetic-1']) {
      assert.ok(!result.output.includes(value), 'no identity, address or row is printed');
    }
  });

  test('the live server as the target is refused, whatever it is called', () => {
    const result = drill({ target: transportTo(live) });
    assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
    assert.deepEqual(databases(LIVE), untouched);
  });

  test('a copy the application already uses is the live database, and is refused', () => {
    const result = drill({ application: copy });
    assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
    assert.deepEqual(databases(COPY), untouched);
  });

  test('a copy that something else is connected to is refused', async () => {
    const label = 'drill-other-session';
    const sessions = `SELECT count(*) FROM pg_stat_activity WHERE application_name = '${label}'`;
    docker(
      ...['exec', '-d', '-e', `PGAPPNAME=${label}`, COPY],
      ...['psql', '-U', 'postgres', '-d', DATABASE, '-c', 'SELECT pg_sleep(600)'],
    );
    for (let i = 0; i < 40 && sql(COPY, sessions, 'postgres') !== '1'; i += 1) await sleep(250);
    try {
      const result = drill();
      assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
      assert.deepEqual(databases(COPY), untouched);
    } finally {
      sql(
        COPY,
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '${label}'`,
        'postgres',
      );
    }
  });

  test('a copy that another server follows is refused, also when that server is the live one', async () => {
    docker('exec', COPY, 'pg_basebackup', '-U', 'postgres', '-D', '/copy/follower', '-R');
    docker('exec', COPY, 'chown', '-R', 'postgres:postgres', '/copy/follower');
    docker(
      ...['exec', COPY, 'sh', '-c'],
      'echo "host replication all all trust" >> "$PGDATA/pg_hba.conf"',
    );
    sql(COPY, 'SELECT pg_reload_conf()');
    const address = docker(
      ...['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', COPY],
    );
    docker(
      ...['run', '-d', '-p', '127.0.0.1::5432', '--name', FOLLOWER, '-v', `${VOLUME}:/copy`],
      ...['-e', 'PGDATA=/copy/follower', IMAGE, 'postgres'],
      ...['-c', `primary_conninfo=host=${address} user=postgres`],
    );
    try {
      await answering(FOLLOWER);
      const follows = 'SELECT count(*) FROM pg_stat_replication';
      for (let i = 0; i < 40 && sql(COPY, follows) !== '1'; i += 1) await sleep(250);
      assert.equal(sql(COPY, follows), '1');
      const follower = urlOf(FOLLOWER);
      for (const servers of [{}, { source: follower, application: follower }]) {
        const result = drill(servers);
        assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
        assert.deepEqual(databases(COPY), untouched);
        assert.deepEqual(databases(FOLLOWER), untouched);
      }
    } finally {
      docker('rm', '-f', '-v', FOLLOWER);
    }
  });

  test('when the name leads to the live server after the proof, nothing is created there', () => {
    const result = drill({ target: rerouted((script) => script.includes('CREATE DATABASE')) });
    assert.equal(result.code, 2);
    assert.deepEqual(databases(LIVE), untouched);
    assert.deepEqual(databases(COPY), untouched);
  });

  test('when it leads to the live server before the drop, a database there with the same name and marker stays', () => {
    const runId = newRun();
    let scratch;
    const result = drill({
      runId,
      target: rerouted((script) => script.includes('DROP DATABASE')),
      hooks: {
        afterCompare: (made) => {
          scratch = made.scratch;
          markedDatabase(LIVE, scratch, productionMarker(runId));
        },
      },
    });
    try {
      assert.equal(result.outcome.code, 'RESTORE_DRILL_STALE');
      assert.ok(databases(LIVE).includes(scratch), 'the live server kept its database');
    } finally {
      for (const server of [LIVE, COPY]) sql(server, `DROP DATABASE IF EXISTS "${scratch}"`);
    }
  });

  test('cleanup drops the scratch database of the named run and leaves the one of another run', () => {
    const runId = newRun();
    const own = 'restore_drill_200001010000';
    const other = 'restore_drill_200001010001';
    markedDatabase(COPY, own, productionMarker(runId));
    markedDatabase(COPY, other, productionMarker(newRun()));
    try {
      const lines = [];
      const code = runCleanup({
        environment: 'production',
        transport: transportTo(copy),
        out: (text) => lines.push(text),
        runId,
        production: {
          service: SERVICE,
          confirm: cleanupConfirmation(SERVICE, runId),
          live: transportTo(live).database,
          application: transportTo(app).database,
        },
      });
      assert.equal(code, 2);
      assert.equal(JSON.parse(lines.at(-1)).code, 'RESTORE_DRILL_TARGET');
      assert.ok(!databases(COPY).includes(own));
      assert.ok(databases(COPY).includes(other));
    } finally {
      for (const name of [own, other]) sql(COPY, `DROP DATABASE IF EXISTS "${name}"`);
    }
  });
});
