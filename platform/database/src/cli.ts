import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { type ConfigSource, ConfigError, loadServerConfig } from '@fixora/platform-config';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type LogSink,
  createLogger,
  createRequestContext,
  createStdoutSink,
  describeError,
  runWithContext,
  serviceIdentityFrom,
} from '@fixora/platform-observability';

import { databaseSection, migrationDatabaseSection } from './config.js';
import type { Driver } from './driver.js';
import { DATABASE_UNAVAILABLE } from './errors.js';
import { formatMigrationFinding, formatVersion } from './migrations/findings.js';
import { runMigrations } from './migrations/runner.js';
import { validateMigrationSet } from './migrations/validate.js';
import { type ConnectionUse, createPgDriver } from './pg-driver.js';
import { leastPrivilegeStatements } from './roles.js';

/**
 * The command-line entry behind the root commands (FIX-DATA-002 approved decisions S-10, S-11,
 * S-16): `node dist/cli.js validate` for `pnpm db:validate` and `node dist/cli.js migrate
 * [--plan]` for `pnpm db:migrate`. Validation is static and needs no configuration; a migration
 * run loads the runtime section plus the `database` section through `@fixora/platform-config`,
 * writes JSON log lines to standard output through `@fixora/platform-observability`, and reveals
 * `DATABASE_URL` only to the driver. Since FIX-DEP-008 (D-2) a migration run connects with
 * `DATABASE_MIGRATION_URL` (the migration login) when it is set, and in Production refuses to run
 * without it or with the application login's URL; `node dist/cli.js roles` prints the two Production
 * logins and their grants and connects to nothing. Exit codes: 0 success or no-op, 1 failure, 2 usage.
 * Internal to the package; nothing here is exported from the entry point (S-18).
 */
export const USAGE = [
  'usage: fixora-database <command>',
  '  validate          static validation of platform/database/migrations (no database needed)',
  '  migrate           apply pending migrations to the database named by DATABASE_URL',
  '  migrate --plan    connected check: report drift and pending migrations, apply nothing',
  '  roles --database <name> --migrator <role> --app <role>',
  '                    print the two Production logins and their grants (FIX-DEP-008); connects to nothing',
];

export interface CliIo {
  readonly env: ConfigSource;
  /** One line of ordinary output. */
  readonly stdout: (line: string) => void;
  /** One line of diagnostic output. */
  readonly stderr: (line: string) => void;
  /** Where JSON log lines go; standard output by default. */
  readonly sink?: LogSink;
  /** The driver factory; `pg` by default. Tests inject a fake. */
  readonly createDriver?: (
    connectionString: string,
    onConnectionLost: (error: unknown, use: ConnectionUse) => void,
  ) => Driver;
  /** The migrations directory; the package's own by default. */
  readonly directory?: string;
}

interface Parsed {
  readonly command: 'validate' | 'migrate' | 'roles';
  readonly plan: boolean;
  readonly roles?: { readonly database: string; readonly migrator: string; readonly app: string };
}

function parse(argv: readonly string[], io: CliIo): Parsed | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        plan: { type: 'boolean', default: false },
        database: { type: 'string' },
        migrator: { type: 'string' },
        app: { type: 'string' },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    io.stderr(`fixora-database: ${error instanceof Error ? error.message : 'invalid arguments'}`);
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  const [command, ...rest] = parsed.positionals;
  if ((command !== 'validate' && command !== 'migrate' && command !== 'roles') || rest.length > 0) {
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  const { database, migrator, app } = parsed.values;
  if (command === 'roles') {
    if (
      parsed.values.plan ||
      database === undefined ||
      migrator === undefined ||
      app === undefined
    ) {
      io.stderr('fixora-database: roles needs --database, --migrator and --app, and no --plan');
      for (const line of USAGE) io.stderr(line);
      return null;
    }
    return { command, plan: false, roles: { database, migrator, app } };
  }
  if (database !== undefined || migrator !== undefined || app !== undefined) {
    io.stderr('fixora-database: --database, --migrator and --app apply to roles only');
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  if (command === 'validate' && parsed.values.plan) {
    io.stderr('fixora-database: --plan applies to migrate only');
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  return { command, plan: parsed.values.plan };
}

async function validate(io: CliIo): Promise<number> {
  const set = await validateMigrationSet(io.directory);
  const where = relative(process.cwd(), set.directory) || '.';
  for (const item of set.findings) io.stderr(formatMigrationFinding(item));
  if (!set.ok) {
    const noun = set.findings.length === 1 ? 'finding' : 'findings';
    io.stderr(`db:validate FAIL: ${String(set.findings.length)} ${noun} in ${where}`);
    return 1;
  }
  const count = set.migrations.length;
  const first = set.migrations[0];
  const last = set.migrations[count - 1];
  const range =
    first === undefined || last === undefined
      ? 'none'
      : `${formatVersion(first.version)}..${formatVersion(last.version)}`;
  io.stdout(
    `db:validate OK: ${String(count)} migration${count === 1 ? '' : 's'} (${range}) in ${where}`,
  );
  return 0;
}

/**
 * FIX-DEP-008 D-2: prints the statements of `leastPrivilegeStatements` for the owner to run once as
 * the database's administrator. Connects to nothing and reads no configuration; a name that is not
 * a plain lower-case identifier, or one role for both logins, is a usage error.
 */
function roles(io: CliIo, names: NonNullable<Parsed['roles']>): number {
  let statements: readonly string[];
  try {
    statements = leastPrivilegeStatements(names);
  } catch (error) {
    io.stderr(`fixora-database: ${error instanceof TypeError ? error.message : 'invalid names'}`);
    return 2;
  }
  io.stdout('-- FIX-DEP-008 D-2: the Production migration and application logins.');
  io.stdout(
    '-- Run once, as the database administrator, on the empty Production database, before the',
  );
  io.stdout(
    '-- first release, in one transaction: psql -v ON_ERROR_STOP=1 --single-transaction -f <file>',
  );
  io.stdout('-- Then set each password with \\password <role>; never write a password here.');
  for (const statement of statements) io.stdout(`${statement};`);
  return 0;
}

/** Whether two connection URLs name the same login (review finding 4: compare the user, not the text). */
function sameLogin(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return decodeURIComponent(new URL(a).username) === decodeURIComponent(new URL(b).username);
  } catch {
    return true; // unparseable: fail closed
  }
}

/**
 * The URL `db:migrate` connects with (FIX-DEP-008 D-2): the migration login's when set; in
 * Production it must be set and differ from the application login's, or the run is refused before
 * any connection.
 */
function migrationUrl(
  io: CliIo,
  appEnv: string,
  databaseUrl: string,
  migrationDatabaseUrl: string | undefined,
): string | null {
  if (appEnv === 'production') {
    if (migrationDatabaseUrl === undefined) {
      io.stderr(
        'db:migrate: production migrates with the migration login only: DATABASE_MIGRATION_URL is not set (FIX-DEP-008 D-2)',
      );
      return null;
    }
    if (sameLogin(migrationDatabaseUrl, databaseUrl)) {
      io.stderr(
        'db:migrate: DATABASE_MIGRATION_URL names the same login as DATABASE_URL; production needs the migration login (FIX-DEP-008 D-2)',
      );
      return null;
    }
  }
  return migrationDatabaseUrl ?? databaseUrl;
}

async function migrate(io: CliIo, plan: boolean): Promise<number> {
  let loaded;
  try {
    loaded = loadServerConfig({
      source: io.env,
      sections: [databaseSection, migrationDatabaseSection],
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      // Value-free by construction: findings name keys and expected shapes, never a value.
      io.stderr(`db:migrate: ${error.message}`);
      return 1;
    }
    throw error;
  }
  const { config } = loaded;
  const logger = createLogger({
    identity: serviceIdentityFrom(config.runtime),
    sink: io.sink ?? createStdoutSink(),
  });
  const log = logger.child({ component: 'platform-database' });
  const connectionUrl = migrationUrl(
    io,
    config.runtime.APP_ENV,
    config.database.DATABASE_URL.reveal(),
    config.migrationDatabase.DATABASE_MIGRATION_URL?.reveal(),
  );
  if (connectionUrl === null) return 1;
  const createDriver = io.createDriver ?? createPgDriver;
  const driver = createDriver(connectionUrl, (error, use) => {
    log.warn(
      use === 'idle' ? 'database idle connection failed' : 'database connection lost while in use',
      describeError(new AppError(DATABASE_UNAVAILABLE, { cause: error })),
    );
  });
  const { context } = createRequestContext({});
  try {
    await runWithContext(context, () =>
      runMigrations({ driver, log, mode: plan ? 'plan' : 'apply', directory: io.directory }),
    );
    return 0;
  } catch (error) {
    if (isAppError(error)) return 1; // already logged by the runner
    log.error('database migration run failed unexpectedly', {
      operation: 'database.migrate.run',
      result: 'failed',
      ...describeError(error),
    });
    return 1;
  } finally {
    try {
      await driver.end();
    } catch (error) {
      log.warn(
        'database migration connection close failed',
        describeError(new AppError(DATABASE_UNAVAILABLE, { cause: error })),
      );
    }
  }
}

/** Runs one command; returns the exit code and never throws for a command's own failure. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parse(argv, io);
  if (parsed === null) return 2;
  if (parsed.command === 'roles' && parsed.roles !== undefined) return roles(io, parsed.roles);
  return parsed.command === 'validate' ? validate(io) : migrate(io, parsed.plan);
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const io: CliIo = {
    env: process.env,
    stdout: (line) => {
      process.stdout.write(`${line}\n`);
    },
    stderr: (line) => {
      process.stderr.write(`${line}\n`);
    },
  };
  runCli(process.argv.slice(2), io).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      // A programming error, never a provider or configuration message: the message is Fixora's own.
      io.stderr(
        `fixora-database: ${error instanceof TypeError ? error.message : 'unexpected failure'}`,
      );
      process.exitCode = 1;
    },
  );
}
