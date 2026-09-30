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

import { databaseSection } from './config.js';
import type { Driver } from './driver.js';
import { DATABASE_UNAVAILABLE } from './errors.js';
import { formatMigrationFinding, formatVersion } from './migrations/findings.js';
import { runMigrations } from './migrations/runner.js';
import { validateMigrationSet } from './migrations/validate.js';
import { createPgDriver } from './pg-driver.js';

/**
 * The command-line entry behind the root commands (FIX-DATA-002 approved decisions S-10, S-11,
 * S-16): `node dist/cli.js validate` for `pnpm db:validate` and `node dist/cli.js migrate
 * [--plan]` for `pnpm db:migrate`. Validation is static and needs no configuration; a migration
 * run loads the runtime section plus the `database` section through `@fixora/platform-config`,
 * writes JSON log lines to standard output through `@fixora/platform-observability`, and reveals
 * `DATABASE_URL` only to the driver. Exit codes: 0 success or no-op, 1 failure, 2 usage.
 * Internal to the package; nothing here is exported from the entry point (S-18).
 */
export const USAGE = [
  'usage: fixora-database <command>',
  '  validate          static validation of platform/database/migrations (no database needed)',
  '  migrate           apply pending migrations to the database named by DATABASE_URL',
  '  migrate --plan    connected check: report drift and pending migrations, apply nothing',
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
    onIdleError: (error: unknown) => void,
  ) => Driver;
  /** The migrations directory; the package's own by default. */
  readonly directory?: string;
}

interface Parsed {
  readonly command: 'validate' | 'migrate';
  readonly plan: boolean;
}

function parse(argv: readonly string[], io: CliIo): Parsed | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { plan: { type: 'boolean', default: false } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    io.stderr(`fixora-database: ${error instanceof Error ? error.message : 'invalid arguments'}`);
    for (const line of USAGE) io.stderr(line);
    return null;
  }
  const [command, ...rest] = parsed.positionals;
  if ((command !== 'validate' && command !== 'migrate') || rest.length > 0) {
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

async function migrate(io: CliIo, plan: boolean): Promise<number> {
  let loaded;
  try {
    loaded = loadServerConfig({ source: io.env, sections: [databaseSection] });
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
  const createDriver = io.createDriver ?? createPgDriver;
  const driver = createDriver(config.database.DATABASE_URL.reveal(), (error) => {
    log.warn(
      'database idle connection failed',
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
