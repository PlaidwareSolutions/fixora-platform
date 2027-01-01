/**
 * FIX-PROD-001 (preparation): the rules of a Production drill on real servers, all of them throwaway
 * containers of this machine. One server plays the live service. Its physical copy, taken with
 * `pg_basebackup`, plays the service a provider restores a backup into, so the two carry the same
 * system identifier, as a real one does. The live one has the two Production logins (FIX-DEP-008 D-2)
 * and the application is asked over its own. A third server follows the copy, for the test that needs
 * one. Every connection of a drill carries the service it reaches, as the real ones do. Nothing but
 * these containers is contacted.
 *
 *   node --test scripts/recovery/production-restore.integration.mjs
 *   (root: pnpm test:integration:recovery)
 *
 * Needs docker, the PostgreSQL client tools (as `restore-drill.integration.mjs`) and the built
 * `platform/database/dist`; fails without them, nothing is skipped. Removes the containers and the
 * volume by the exact names it gave them.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { cleanupConfirmation, runConfirmation } from './production-restore-rules.mjs';
import { productionMarker, restoreScript, scratchNameAt } from './restore-drill-rules.mjs';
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

const transportTo = (databaseUrl, service) =>
  createLocalTransport({ databaseUrl, service, root: repoRoot });
/** The three connections of a drill, each with the name of the service it plays. */
const toCopy = (databaseUrl = copy) => transportTo(databaseUrl, SERVICE);
const toLive = (databaseUrl = live) => transportTo(databaseUrl, 'postgres');
const toApplication = (databaseUrl = app) => transportTo(databaseUrl, 'fixora-api');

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
  target = toCopy(),
  source = toLive(),
  application = toApplication(),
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
      live: source,
      application,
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
  const target = toCopy();
  const other = toCopy(live);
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
    for (const target of [toLive(), toCopy(live)]) {
      const result = drill({ target });
      assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
      assert.deepEqual(databases(LIVE), untouched);
    }
  });

  test('swapped connections are refused, also while the live server is idle', () => {
    const result = drill({
      target: toLive(),
      source: toCopy(),
      application: transportTo(copy, SERVICE),
    });
    assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
    assert.deepEqual(databases(LIVE), untouched);
    assert.deepEqual(databases(COPY), untouched);
  });

  test('a copy the application already uses is the live database, and is refused', () => {
    const result = drill({ application: toApplication(copy) });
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
      for (const servers of [
        {},
        { source: toLive(follower), application: toApplication(follower) },
      ]) {
        const result = drill(servers);
        assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
        assert.deepEqual(databases(COPY), untouched);
        assert.deepEqual(databases(FOLLOWER), untouched);
      }
    } finally {
      docker('rm', '-f', '-v', FOLLOWER);
    }
  });

  test('a copy that keeps a place for a follower is refused, also while that one is away', () => {
    sql(COPY, "SELECT pg_create_physical_replication_slot('away')");
    try {
      const result = drill();
      assert.equal(result.outcome.code, 'RESTORE_DRILL_LIVE');
      assert.deepEqual(databases(COPY), untouched);
    } finally {
      sql(COPY, "SELECT pg_drop_replication_slot('away')");
    }
  });

  test('a follower that appears after the proof stops the next script that writes', () => {
    const target = toCopy();
    const add = (when) => ({
      ...target,
      database(script) {
        if (when(script)) sql(COPY, "SELECT pg_create_physical_replication_slot('late')");
        return target.database(script);
      },
    });
    const late = drill({ target: add((script) => script.includes('CREATE DATABASE')) });
    sql(COPY, "SELECT pg_drop_replication_slot('late')");
    assert.equal(late.code, 2);
    assert.deepEqual(databases(COPY), untouched);
    // it was created already: the second proof stops the drill before the restore
    let proofs = 0;
    const second = drill({
      target: add((script) => script.includes('DRILL system=') && (proofs += 1) === 2),
    });
    sql(COPY, "SELECT pg_drop_replication_slot('late')");
    try {
      assert.equal(second.outcome.code, 'RESTORE_DRILL_LIVE');
      const left = databases(COPY).filter((name) => !untouched.includes(name));
      assert.deepEqual(left, [second.evidence.scratch_database]);
      assert.equal(
        sql(COPY, 'SELECT count(*) FROM pg_namespace', left[0]),
        sql(COPY, 'SELECT count(*) FROM pg_namespace', 'template1'),
        'nothing was restored into it',
      );
    } finally {
      sql(COPY, `DROP DATABASE IF EXISTS "${second.evidence.scratch_database}"`);
    }
  });

  test('when the name leads to the live server after the proof, nothing is created there', () => {
    const result = drill({ target: rerouted((script) => script.includes('CREATE DATABASE')) });
    assert.equal(result.code, 2);
    assert.deepEqual(databases(LIVE), untouched);
    assert.deepEqual(databases(COPY), untouched);
  });

  /**
   * The copy's address, whose name leads to the live server from inside step 3 on: `to` is where the
   * session that restores ends up, while everything before it in the same script reached the copy.
   */
  function movedInside(to) {
    const target = toCopy();
    const { env } = pgEnvironmentOf(to);
    return {
      ...target,
      database(script) {
        return target.database(
          script.replace(
            /^ {2}\} \| (psql .*)$/m,
            (_, session) =>
              `  } | ( export PGHOST=${env.PGHOST} PGPORT=${env.PGPORT}; ${session} )`,
          ),
        );
      },
    };
  }
  const tablesIn = (server, database) =>
    sql(
      server,
      "SELECT count(*) FROM pg_tables WHERE schemaname <> 'pg_catalog' AND schemaname <> 'information_schema'",
      database,
    );

  test('when it leads to the live server inside step 3, a database there of the same name stays empty', () => {
    // as the drill names it, for this minute and the next
    const names = [0, 60_000].map((later) => scratchNameAt(new Date(Date.now() + later)));
    const runId = newRun();
    for (const marker of ['', productionMarker(runId)]) {
      for (const name of names) markedDatabase(LIVE, name, marker);
      try {
        const result = drill({ runId, target: movedInside(live) });
        assert.equal(result.outcome.code, 'RESTORE_DRILL_INCONCLUSIVE');
        assert.ok(names.includes(result.evidence.scratch_database), 'the name was there');
        for (const name of names) assert.equal(tablesIn(LIVE, name), '0');
        assert.deepEqual(databases(COPY), untouched);
      } finally {
        for (const name of names) sql(LIVE, `DROP DATABASE IF EXISTS "${name}"`);
      }
    }
  });

  test('a database without the marker of this run is not restored into, on the right server either', () => {
    const scratch = 'restore_drill_200001010002';
    const identity = sql(
      COPY,
      'SELECT system_identifier || chr(32) || (extract(epoch from pg_postmaster_start_time()) * 1000000)::bigint FROM pg_control_system()',
    ).split(' ');
    const server = { system: identity[0], started: identity[1] };
    const runId = newRun();
    const restore = (marker) => {
      markedDatabase(COPY, scratch, marker);
      try {
        const { stdout } = toCopy().database(
          restoreScript(scratch, { marker: productionMarker(runId), server }),
        );
        return { stdout, tables: tablesIn(COPY, scratch) };
      } finally {
        sql(COPY, `DROP DATABASE IF EXISTS "${scratch}"`);
      }
    };
    for (const marker of ['', productionMarker(newRun())]) {
      const refused = restore(marker);
      assert.match(refused.stdout, /restore_rc=3/);
      assert.equal(refused.tables, '0');
    }
    const done = restore(productionMarker(runId));
    assert.match(done.stdout, /dump_rc=0 script_rc=0 restore_rc=0/);
    assert.ok(Number(done.tables) > 0);
  });

  test('a large dump goes through one session, and an error in the middle stops it', () => {
    sql(
      COPY,
      `CREATE SCHEMA big;
       CREATE TABLE big.a AS SELECT n, repeat(md5(n::text), 32) AS filler FROM generate_series(1, 200000) AS n;
       CREATE TABLE big.b AS SELECT n FROM generate_series(1, 10) AS n;
       CREATE VIEW big.c AS SELECT 1 AS n;`,
    );
    const counted = `SELECT (SELECT count(*) FROM big.a) || ' ' || (SELECT count(*) FROM big.b)`;
    try {
      let seen;
      const whole = drill({
        hooks: { afterRestore: ({ scratch }) => (seen = sql(COPY, counted, scratch)) },
      });
      assert.equal(whole.code, 0, JSON.stringify(whole.outcome));
      assert.equal(seen, '200000 10');

      // the server ends the session while the rows of the large table arrive: it is not opened again
      const target = toCopy();
      let left;
      const cut = drill({
        target: {
          ...target,
          database(script) {
            if (!script.includes('pg_dump --format')) return target.database(script);
            const name = /--dbname='(restore_drill_\d{12})'/.exec(script)[1];
            const killer = spawn('docker', [
              ...['exec', COPY, 'sh', '-c'],
              `for i in $(seq 1 600); do [ "$(psql -U postgres -d postgres -X -A -t -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '${name}' AND query LIKE '%COPY big.a%'")" = 0 ] || exit 0; done; exit 1`,
            ]);
            const answer = target.database(script);
            killer.kill();
            left = sql(
              COPY,
              "SELECT count(*) || ' ' || coalesce((SELECT sum(pg_relation_size(oid)) FROM pg_class WHERE relname = 'b' AND relkind = 'r'), 0) FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog', 'information_schema')",
              name,
            );
            return answer;
          },
        },
      });
      assert.equal(cut.outcome.code, 'RESTORE_DRILL_INCONCLUSIVE');
      assert.match(cut.outcome.message, /psql [1-9]/);
      assert.equal(left, '0 0', 'nothing after the error was written');
      assert.equal(cut.evidence.scratch_dropped, true);
      assert.deepEqual(databases(COPY), untouched);
    } finally {
      sql(COPY, 'DROP SCHEMA big CASCADE');
    }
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
        transport: toCopy(),
        out: (text) => lines.push(text),
        runId,
        production: {
          service: SERVICE,
          confirm: cleanupConfirmation(SERVICE, runId),
          live: toLive(),
          application: toApplication(),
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
