import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Per-package isolation of the integration suites (CI run time, 2026-11; the design and the
 * isolation argument are in `docs/implementation/ci-run-time-2026-11.md`).
 *
 * Until 2026-11 every package's integration suite used the ONE database `DATABASE_URL` named and
 * dropped the schemas it owns in teardown (FIX-SEC-003 S-11, D-11), so the packages had to run one
 * at a time (`turbo run test:integration --concurrency=1`). Here each package gets its own database
 * on the same server, named after the one `DATABASE_URL` names plus the package
 * (`fixora_test` -> `fixora_test__domain_commerce`), created empty before the package's files run
 * and dropped after them by `@fixora/platform-database/testing-isolation` (the Vitest global setup;
 * only that package holds the driver). Every guard of the suites stays as it was: the schema marker,
 * no `CASCADE`, nothing outside the approved schemas; a package simply never sees another package's
 * schemas, so two packages can run at the same time.
 *
 * Redis: the suites that use Redis write keys under run-specific prefixes, but one suite clears every
 * key under the default queue prefix of its environment, so two such packages at once are not
 * isolated by prefixes alone. When `FIXORA_INTEGRATION_REDIS_ISOLATION=1` (set by CI, whose Redis is a
 * throwaway service with the sixteen default logical databases), each Redis-using package gets its
 * own logical database from `REDIS_DATABASES` (one per worker for a package that runs on several
 * workers). Without the variable `REDIS_URL` is passed through unchanged, which is safe only when
 * the Redis-using suites run one file at a time machine-wide for that URL: packages one at a time
 * (`--concurrency=1`, the local default of the lane rules) and a Redis-using package on ONE worker,
 * which `effectiveWorkers` enforces (its `workers` setting falls back to 1). On a shared developer
 * machine the logical database numbers belong to the lanes, so they are never rewritten there.
 *
 * One base database per lane: two runs of the same package against the same base database at once
 * use the same per-package database, and each run's setup drops and recreates it under the other;
 * concurrent runs must name different base databases.
 *
 * Test-time only; pure (reads the package's own `package.json`, never the network).
 */

/** The separator between the base database name and the package slot. */
export const DATABASE_SEPARATOR = '__';

/** PostgreSQL's identifier limit (NAMEDATALEN - 1). */
export const MAX_DATABASE_NAME_LENGTH = 63;

/**
 * The logical Redis database of each package whose integration suites use Redis. Distinct numbers,
 * none of them 0 (the database a hand-run `REDIS_URL` usually names). A package that uses Redis and
 * is missing here is refused when Redis isolation is on, so it cannot share a database by accident.
 */
export const REDIS_DATABASES: Readonly<Record<string, readonly number[]>> = Object.freeze({
  '@fixora/platform-queues': [1],
  '@fixora/platform-security': [2],
  // one per Vitest worker of the package (`workers` in its integration config)
  '@fixora/api': [3, 6],
  '@fixora/worker': [4],
  '@fixora/ai-worker': [5],
});

export interface IntegrationIsolationOptions {
  /** The package's suites use PostgreSQL through `DATABASE_URL`. */
  readonly database: boolean;
  /** The package's suites use Redis through `REDIS_URL`. */
  readonly redis: boolean;
}

/** The package slot of a workspace package name: `@fixora/domain-commerce` -> `domain_commerce`. */
export function packageSlot(packageName: string): string {
  const slot = packageName
    .replace(/^@fixora\//, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (slot === '') throw new Error(`no database slot for package "${packageName}"`);
  return slot;
}

/**
 * The package's own database URL: the base URL with the database name suffixed by the slot, and by
 * `_w<worker>` when the package runs its files on several Vitest workers (one database each).
 */
export function isolatedDatabaseUrl(baseUrl: string, packageName: string, worker?: number): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a structurally valid URL; integration isolation refuses');
  }
  const base = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[a-z][a-z0-9_]*$/.test(base)) {
    throw new Error(
      `DATABASE_URL must name a test database whose name is lower-case letters, digits and "_" (found "${base}")`,
    );
  }
  if (base.includes(DATABASE_SEPARATOR)) {
    throw new Error(
      `DATABASE_URL already names a per-package database ("${base}"); give the base test database`,
    );
  }
  const suffix = worker === undefined ? '' : `_w${String(worker)}`;
  const name = `${base}${DATABASE_SEPARATOR}${packageSlot(packageName)}${suffix}`;
  if (name.length > MAX_DATABASE_NAME_LENGTH) {
    throw new Error(
      `the per-package database name "${name}" is longer than ${String(MAX_DATABASE_NAME_LENGTH)} characters`,
    );
  }
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * The package's own Redis URL: the base URL with the logical database of `REDIS_DATABASES` for the
 * package's worker (1-based; the first when the package runs on one worker).
 */
export function isolatedRedisUrl(baseUrl: string, packageName: string, worker = 1): string {
  const index = REDIS_DATABASES[packageName]?.[worker - 1];
  if (index === undefined) {
    throw new Error(
      `package "${packageName}" has no logical Redis database for worker ${String(worker)} in REDIS_DATABASES; add one before its suites use Redis`,
    );
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('REDIS_URL is not a structurally valid URL; integration isolation refuses');
  }
  url.pathname = `/${String(index)}`;
  return url.toString();
}

/** The name in the `package.json` beside a config file (`import.meta.url` of the config). */
export function packageNameAt(configUrl: string): string {
  const path = join(dirname(fileURLToPath(configUrl)), 'package.json');
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const name = (parsed as { name?: unknown }).name;
  if (typeof name !== 'string' || name === '') throw new Error(`no package name in ${path}`);
  return name;
}

/**
 * The environment a package's integration suites run with: its own `DATABASE_URL` and, when Redis
 * isolation is on, its own `REDIS_URL`. A variable that is unset stays unset, so each suite still
 * fails closed with its own message.
 */
export function isolatedIntegrationEnv(
  packageName: string,
  options: IntegrationIsolationOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
  worker?: number,
): Record<string, string> {
  const out: Record<string, string> = {};
  const database = env.DATABASE_URL;
  if (options.database && database !== undefined && database !== '') {
    out.DATABASE_URL = isolatedDatabaseUrl(database, packageName, worker);
  }
  const redis = env.REDIS_URL;
  if (
    options.redis &&
    env.FIXORA_INTEGRATION_REDIS_ISOLATION === '1' &&
    redis !== undefined &&
    redis !== ''
  ) {
    out.REDIS_URL = isolatedRedisUrl(redis, packageName, worker);
  }
  return out;
}

/** The variable that carries each worker's environment (a JSON array, worker 1 first) to the workers. */
export const WORKER_ENV_VARIABLE = 'FIXORA_INTEGRATION_WORKER_ENV';

/** The variable that lists every database the global setup provisions (a JSON array of URLs). */
export const DATABASE_URLS_VARIABLE = 'FIXORA_INTEGRATION_DATABASE_URLS';

/**
 * The number of workers a package actually runs on. Several workers need a Redis database each when
 * the package uses Redis: without Redis isolation they would share one Redis, and suites that start
 * a real worker process on the default queue prefix could take each other's jobs. So a Redis-using
 * package falls back to one worker unless `FIXORA_INTEGRATION_REDIS_ISOLATION=1`; `reason` says why.
 */
export function effectiveWorkers(
  requested: number,
  options: IntegrationIsolationOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { readonly workers: number; readonly reason?: string } {
  if (!Number.isInteger(requested) || requested < 1) {
    throw new Error(`workers must be a whole number of at least 1 (found ${String(requested)})`);
  }
  if (requested > 1 && options.redis && env.FIXORA_INTEGRATION_REDIS_ISOLATION !== '1') {
    return {
      workers: 1,
      reason: `integration isolation: ${String(requested)} workers need FIXORA_INTEGRATION_REDIS_ISOLATION=1 (one Redis database each); running on 1 worker so the workers cannot share Redis`,
    };
  }
  return { workers: requested };
}

/** One isolated environment per Vitest worker of the package (`workers` >= 2). */
export function isolatedWorkerEnvs(
  packageName: string,
  options: IntegrationIsolationOptions,
  workers: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string>[] {
  if (!Number.isInteger(workers) || workers < 2) {
    throw new Error('isolatedWorkerEnvs is for a package that runs on two or more workers');
  }
  return Array.from({ length: workers }, (_, i) =>
    isolatedIntegrationEnv(packageName, options, env, i + 1),
  );
}

/**
 * Applies this worker's environment inside a Vitest worker (`VITEST_POOL_ID`, 1-based, at most
 * `maxWorkers`): run as a setup file, before each test file is imported, so the file's suites see
 * only their worker's database and Redis database. Refuses a pool id it has no environment for.
 */
export function applyWorkerEnv(env: Record<string, string | undefined> = process.env): void {
  const raw = env[WORKER_ENV_VARIABLE];
  if (raw === undefined || raw === '') return;
  const all = JSON.parse(raw) as Record<string, string>[];
  const pool = Number(env.VITEST_POOL_ID);
  const own = all[pool - 1];
  if (!Number.isInteger(pool) || own === undefined) {
    throw new Error(
      `no isolated integration environment for Vitest worker ${String(env.VITEST_POOL_ID)} (${String(all.length)} configured)`,
    );
  }
  Object.assign(env, own);
}
