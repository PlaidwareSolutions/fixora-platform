import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { type CliIo, USAGE, runCli } from './cli.js';
import { defaultMigrationsDirectory, readMigrationDirectory } from './migrations/files.js';
import { formatVersion } from './migrations/findings.js';
import { LEDGER_INSERT_SQL } from './migrations/ledger.js';
import {
  type FakeDriver,
  type FakeDriverOptions,
  createFakeDriver,
} from './test-support/fake-driver.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

const URL = `postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal:5432/fixora`;
const ENV = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test-build',
  DATABASE_URL: URL,
} as const;

const created: string[] = [];
async function scratch(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fixora-data002-cli-'));
  created.push(dir);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(dir, name), content, 'utf8');
  return dir;
}
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

function io(overrides: Partial<CliIo> & { driver?: FakeDriverOptions } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const sink = createMemorySink();
  const drivers: { url: string; driver: FakeDriver }[] = [];
  const { driver: driverOptions, ...rest } = overrides;
  const base: CliIo = {
    env: {},
    stdout: (line) => {
      out.push(line);
    },
    stderr: (line) => {
      err.push(line);
    },
    sink,
    createDriver: (url) => {
      const driver = createFakeDriver(driverOptions);
      drivers.push({ url, driver });
      return driver;
    },
  };
  const first = (): FakeDriver => {
    const entry = drivers[0];
    if (entry === undefined) throw new Error('no driver was created');
    return entry.driver;
  };
  return { io: { ...base, ...rest }, out, err, sink, drivers, first };
}

/** The owner line every migration declares (FIX-ID-001 D2). */
const OWNER = '-- owner: platform\n';
const VALID = {
  '0001_one.sql': `${OWNER}CREATE TABLE platform.one (id integer);\n`,
  '0002_two.sql': `${OWNER}CREATE TABLE platform.two (id integer);\n`,
};

describe('the command line (S-10, S-11, S-16)', () => {
  test('usage errors exit 2 and print the usage', async () => {
    for (const argv of [
      [],
      ['nope'],
      ['validate', 'extra'],
      ['migrate', '--nope'],
      ['validate', '--plan'],
      ['roles'],
      ['roles', '--database', 'railway', '--migrator', 'fixora_migrator'],
      ['roles', '--plan', '--database', 'd', '--migrator', 'm', '--app', 'a'],
      ['migrate', '--database', 'railway'],
    ]) {
      const t = io();
      expect(await runCli(argv, t.io)).toBe(2);
      expect(t.err.join('\n')).toContain(USAGE[0]);
      expect(t.out).toEqual([]);
      expect(t.sink.records).toEqual([]);
    }
  });

  test('validate is static: needs no environment, prints the range and exits 0', async () => {
    const t = io({ directory: await scratch(VALID) });
    expect(await runCli(['validate'], t.io)).toBe(0);
    expect(t.out).toEqual([
      expect.stringMatching(/^db:validate OK: 2 migrations \(0001\.\.0002\) in /),
    ]);
    expect(t.err).toEqual([]);
    expect(t.drivers).toEqual([]);
    expect(t.sink.records).toEqual([]);
  });

  test('validate prints every finding with its stable code and exits 1', async () => {
    const t = io({
      directory: await scratch({
        '0001_one.sql': `${OWNER}CREATE TABLE one (id integer);\n`,
        '0003_x.sql': `${OWNER}DELETE FROM platform.one;\n`,
      }),
    });
    expect(await runCli(['validate'], t.io)).toBe(1);
    expect(t.out).toEqual([]);
    expect(t.err).toEqual([
      expect.stringMatching(/^MIGRATION_VERSION_GAP \[0003_x\.sql\]: /),
      expect.stringMatching(/^MIGRATION_TARGET_UNQUALIFIED \[0001_one\.sql:1\]: /),
      expect.stringMatching(/^MIGRATION_STATEMENT_DESTRUCTIVE \[0003_x\.sql:1\]: /),
      expect.stringMatching(/^db:validate FAIL: 3 findings in /),
    ]);
  });

  test("validate on the package's own directory passes", async () => {
    // the count and range are derived from the bundled directory, so a new migration changes no test
    const { files } = await readMigrationDirectory(defaultMigrationsDirectory());
    const last = formatVersion(files.at(-1)?.version ?? 0);
    const t = io();
    expect(await runCli(['validate'], t.io)).toBe(0);
    expect(t.out).toEqual([
      expect.stringMatching(
        new RegExp(
          String.raw`^db:validate OK: ${String(files.length)} migrations \(0001\.\.${last}\) in `,
        ),
      ),
    ]);
  });

  test('migrate without configuration fails closed, names the keys and never a value', async () => {
    const t = io({ env: {}, directory: await scratch(VALID) });
    expect(await runCli(['migrate'], t.io)).toBe(1);
    const text = t.err.join('\n');
    expect(text).toContain('db:migrate: configuration invalid');
    expect(text).toContain('CONFIG_MISSING [database.DATABASE_URL]');
    expect(text).toContain('CONFIG_MISSING [runtime.APP_ENV]');
    expect(text).toContain('CONFIG_MISSING [runtime.SERVICE_NAME]');
    expect(t.drivers).toEqual([]);
    expect(t.sink.records).toEqual([]);

    const bad = io({
      env: { ...ENV, DATABASE_URL: `mysql://fixora:${NOT_A_REAL_PASSWORD}@db.internal/fixora` },
      directory: await scratch(VALID),
    });
    expect(await runCli(['migrate'], bad.io)).toBe(1);
    expect(bad.err.join('\n')).toContain('CONFIG_INVALID [database.DATABASE_URL]');
    expect(bad.err.join('\n')).not.toContain('not-a-real-password');
    expect(bad.err.join('\n')).not.toContain('mysql://');
  });

  test('migrate applies with the runtime identity on every log line and reveals the URL only to the driver', async () => {
    const t = io({ env: ENV, directory: await scratch(VALID) });
    expect(await runCli(['migrate'], t.io)).toBe(0);
    expect(t.drivers).toHaveLength(1);
    expect(t.drivers[0]?.url).toBe(URL);
    const driver = t.first();
    expect(driver.ledger.map((row) => row.version)).toEqual([1, 2]);
    expect(driver.ended).toBe(1);
    expect(driver.releases).toEqual([false]);
    expect(t.out).toEqual([]);
    expect(t.err).toEqual([]);
    const records = t.sink.records;
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record).toMatchObject({
        service_name: 'fixora-api',
        service_version: 'test-build',
        environment: 'development',
        component: 'platform-database',
      });
      expect(typeof record.request_id).toBe('string');
      expect(typeof record.correlation_id).toBe('string');
    }
    expect(new Set(records.map((r) => r.correlation_id)).size).toBe(1);
    expect(records.map((r) => r.message)).toContain('database migrations applied');
    const text = JSON.stringify(records);
    expect(text).not.toContain('not-a-real-password');
    expect(text).not.toContain('db.internal');
    expect(text).not.toContain('CREATE TABLE');
  });

  describe('FIX-DEP-008 D-2: the migration login', () => {
    const MIGRATION_URL = `postgres://fixora_migrator:${NOT_A_REAL_PASSWORD}-m@db.internal:5432/fixora`;
    const PRODUCTION = { ...ENV, APP_ENV: 'production', NODE_ENV: 'production' } as const;

    test('production refuses to migrate without DATABASE_MIGRATION_URL, before any connection', async () => {
      const t = io({ env: PRODUCTION, directory: await scratch(VALID) });
      expect(await runCli(['migrate'], t.io)).toBe(1);
      expect(t.err.join('\n')).toContain('DATABASE_MIGRATION_URL is not set');
      expect(t.drivers).toEqual([]);
      expect(await runCli(['migrate', '--plan'], t.io)).toBe(1);
      expect(t.drivers).toEqual([]);
    });

    test('production refuses a migration URL equal to the application login, never printing it', async () => {
      const t = io({
        env: { ...PRODUCTION, DATABASE_MIGRATION_URL: URL },
        directory: await scratch(VALID),
      });
      expect(await runCli(['migrate'], t.io)).toBe(1);
      expect(t.err.join('\n')).toContain('names the same login as DATABASE_URL');
      expect(t.err.join('\n')).not.toContain(NOT_A_REAL_PASSWORD);
      expect(t.drivers).toEqual([]);
      // the same login written another way (review finding 4)
      const other = io({
        env: {
          ...PRODUCTION,
          DATABASE_MIGRATION_URL: `postgresql://fixora:${NOT_A_REAL_PASSWORD}-2@db-alias.internal:5432/fixora?sslmode=require`,
        },
        directory: await scratch(VALID),
      });
      expect(await runCli(['migrate'], other.io)).toBe(1);
      expect(other.drivers).toEqual([]);
    });

    test('production migrates with the migration login and reveals it only to the driver', async () => {
      const t = io({
        env: { ...PRODUCTION, DATABASE_MIGRATION_URL: MIGRATION_URL },
        directory: await scratch(VALID),
      });
      expect(await runCli(['migrate'], t.io)).toBe(0);
      expect(t.drivers.map((d) => d.url)).toEqual([MIGRATION_URL]);
      expect(JSON.stringify(t.sink.records)).not.toContain(NOT_A_REAL_PASSWORD);
    });

    test('outside production the migration login is used when set, the one login otherwise', async () => {
      const set = io({
        env: { ...ENV, APP_ENV: 'staging', DATABASE_MIGRATION_URL: MIGRATION_URL },
        directory: await scratch(VALID),
      });
      expect(await runCli(['migrate'], set.io)).toBe(0);
      expect(set.drivers.map((d) => d.url)).toEqual([MIGRATION_URL]);
      const unset = io({ env: { ...ENV, APP_ENV: 'staging' }, directory: await scratch(VALID) });
      expect(await runCli(['migrate'], unset.io)).toBe(0);
      expect(unset.drivers.map((d) => d.url)).toEqual([URL]);
    });

    test('a malformed migration URL fails closed and names the key, never the value', async () => {
      const t = io({
        env: { ...PRODUCTION, DATABASE_MIGRATION_URL: `mysql://m:${NOT_A_REAL_PASSWORD}@x/y` },
        directory: await scratch(VALID),
      });
      expect(await runCli(['migrate'], t.io)).toBe(1);
      expect(t.err.join('\n')).toContain(
        'CONFIG_INVALID [migrationDatabase.DATABASE_MIGRATION_URL]',
      );
      expect(t.err.join('\n')).not.toContain(NOT_A_REAL_PASSWORD);
      expect(t.drivers).toEqual([]);
    });

    test('roles prints the statements, connects to nothing and needs no configuration', async () => {
      const t = io({ env: {} });
      const code = await runCli(
        ['roles', '--database', 'railway', '--migrator', 'fixora_migrator', '--app', 'fixora_app'],
        t.io,
      );
      expect(code).toBe(0);
      expect(t.drivers).toEqual([]);
      expect(t.err).toEqual([]);
      const statements = t.out.filter((line) => !line.startsWith('--'));
      expect(statements[0]).toMatch(/^DO \$\$ BEGIN IF EXISTS/);
      expect(statements[1]).toBe(
        'CREATE ROLE "fixora_migrator" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;',
      );
      expect(statements.every((line) => line.endsWith(';'))).toBe(true);
      expect(t.out.join('\n')).not.toMatch(/PASSWORD '/i);
    });

    test('roles refuses a name that is not a plain identifier, and one role for both logins', async () => {
      for (const argv of [
        ['roles', '--database', 'railway', '--migrator', 'Fixora"; DROP', '--app', 'fixora_app'],
        ['roles', '--database', 'railway', '--migrator', 'fixora', '--app', 'fixora'],
      ]) {
        const t = io();
        expect(await runCli(argv, t.io)).toBe(2);
        expect(t.out).toEqual([]);
      }
    });
  });

  test('migrate --plan applies nothing and exits 0', async () => {
    const t = io({ env: ENV, directory: await scratch(VALID) });
    expect(await runCli(['migrate', '--plan'], t.io)).toBe(0);
    const driver = t.first();
    expect(driver.ledger).toEqual([]);
    expect(driver.ledgerExists).toBe(false);
    expect(driver.statements).not.toContain(LEDGER_INSERT_SQL);
    expect(driver.ended).toBe(1);
    expect(t.sink.records.map((r) => r.message)).toContain('database migration plan');
  });

  test('a failed run exits 1 after the runner logged it, and still closes the driver', async () => {
    const locked = io({ env: ENV, directory: await scratch(VALID), driver: { lockHeld: true } });
    expect(await runCli(['migrate'], locked.io)).toBe(1);
    expect(locked.sink.records.map((r) => r.error_code)).toContain('DATABASE_MIGRATION_LOCKED');
    expect(locked.first().ended).toBe(1);

    const invalid = io({
      env: ENV,
      directory: await scratch({
        '0002_two.sql': `${OWNER}CREATE TABLE platform.two (id integer);\n`,
      }),
    });
    expect(await runCli(['migrate'], invalid.io)).toBe(1);
    expect(invalid.sink.records.map((r) => r.error_code)).toContain('DATABASE_MIGRATION_INVALID');
  });

  test('a driver that fails to close is logged as a warning and does not fail a successful run', async () => {
    const t = io({
      env: ENV,
      directory: await scratch(VALID),
      driver: { endError: new Error('pool already ended at db.internal') },
    });
    expect(await runCli(['migrate'], t.io)).toBe(0);
    expect(
      t.sink.records.find((r) => r.message === 'database migration connection close failed'),
    ).toMatchObject({ level: 'warn', error_code: 'DATABASE_UNAVAILABLE' });
    expect(JSON.stringify(t.sink.records)).not.toContain('db.internal');
  });
});
