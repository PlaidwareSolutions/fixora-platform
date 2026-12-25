/**
 * @fixora/platform-database/testing-isolation (CI run time, 2026-11): the Vitest global setup that
 * gives one package's integration suites their own database on the test server.
 *
 * The package's integration config computes its own `DATABASE_URL` with
 * `isolatedIntegrationEnv` of `@fixora/test-utils/integration` (the base test database's name plus
 * `__<package slot>`) and passes it to its suites as `test.env`; this setup, run once in the Vitest
 * main process before any file, creates that database empty, and its teardown drops it after the
 * last file. The suites then apply the bundled migrations and drop the schemas they own exactly as
 * before, under the same schema-marker guard (`./testing.ts`), inside a database no other package
 * uses; packages can therefore run at the same time (`turbo run test:integration --concurrency=N`).
 *
 * The guard mirrors the schema guard: a database is created or dropped only on this machine
 * (`isLocalDatabaseHost`; no override), only when its name is the base name plus the `__` separator
 * and a slot (lower-case letters, digits and `_`, so the quoted identifier needs no escaping), and
 * dropped only when it carries exactly `ISOLATION_MARKER` as its PostgreSQL comment, which only this
 * setup writes, or is the unconnectable, unmarked leftover of a provision interrupted before its
 * marking (see `provisionIsolatedDatabase`). Any other database of that name is refused and left
 * alone. The maintenance connection is the base test database itself, which `DATABASE_URL` named and
 * which must already exist. One base database per lane: two runs of one package on one base would
 * replace each other's database. Test-only by contract: imported by no runtime code (a Vitest
 * `globalSetup` path in the integration configs, and the E2E and load guards' address check).
 */
import { Client, escapeLiteral } from 'pg';

/** The comment a per-package test database carries; only this setup writes it. */
export const ISOLATION_MARKER =
  'Fixora per-package integration test database: created by the Vitest global setup of platform-database; safe to drop';

const SEPARATOR = '__';
const NAME = /^([a-z][a-z0-9_]*?)__([a-z0-9_]+)$/;

const STATE_SQL = `
  SELECT shobj_description(d.oid, 'pg_database') AS comment, d.datallowconn AS connectable
  FROM pg_catalog.pg_database d WHERE d.datname = $1`;

/** This machine only. CI's PostgreSQL service is reached as `localhost`. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Query parameters a driver may connect to instead of the address's own host. */
const HOST_PARAMETERS: ReadonlySet<string> = new Set(['host', 'hostaddr']);

/**
 * Whether an address can only reach this machine: the one rule of this setup, of the E2E
 * composition's guard and of the load runner. It names a local host and nothing that could replace
 * it. The PostgreSQL driver lets `?host=` win over the address's host and fills an empty host from
 * `PGHOST`, so both are refused, whatever they name. There is deliberately no override: a deployed
 * service is never a target. A tunnel from this machine to another looks local and is not seen here.
 */
export function isLocalAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  return (
    LOCAL_HOSTS.has(url.hostname.toLowerCase()) &&
    ![...url.searchParams.keys()].some((key) => HOST_PARAMETERS.has(key.toLowerCase()))
  );
}

/**
 * Whether a connection URL names a database on this machine. Only a PostgreSQL URL: the driver takes
 * the host of a `socket:` address from its path, and from `PGHOST` when there is none.
 */
export function isLocalDatabaseHost(databaseUrl: string): boolean {
  return /^postgres(?:ql)?:\/\//i.test(databaseUrl) && isLocalAddress(databaseUrl);
}

export interface IsolatedDatabaseTarget {
  /** The per-package database the suites use. */
  readonly name: string;
  /** The base test database, used as the maintenance connection. */
  readonly maintenanceUrl: string;
}

/** The per-package database a `DATABASE_URL` names, or a refusal when it is not one. */
export function isolatedDatabaseTarget(databaseUrl: string): IsolatedDatabaseTarget {
  if (!isLocalDatabaseHost(databaseUrl)) {
    throw new Error(
      'refusing to provision or drop a per-package test database on a server that is not on this machine (the host is localhost, 127.0.0.1 or [::1], and the query names no other)',
    );
  }
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const match = NAME.exec(name);
  if (match?.[1] === undefined || name.length > 63 || match[1].includes(SEPARATOR)) {
    throw new Error(
      `refusing to provision "${name}": a per-package test database is named <base>__<package slot>`,
    );
  }
  url.pathname = `/${match[1]}`;
  return { name, maintenanceUrl: url.toString() };
}

async function withMaintenance<T>(
  target: IsolatedDatabaseTarget,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: target.maintenanceUrl });
  client.on('error', () => undefined);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The database's comment and whether it accepts connections; `undefined` when it does not exist. */
async function stateOf(
  client: Client,
  name: string,
): Promise<{ readonly comment: string | null; readonly connectable: boolean } | undefined> {
  const result = await client.query<{ comment: string | null; connectable: boolean }>(STATE_SQL, [
    name,
  ]);
  const row = result.rows[0];
  return row === undefined ? undefined : { comment: row.comment, connectable: row.connectable };
}

/**
 * Drops the database when it is ours: it carries the marker, or it is the leftover of a provision
 * interrupted between CREATE and COMMENT (created by this setup with connections refused, so nobody
 * can have written to it). Nothing when absent. Any other database of that name is refused, and the
 * refusal names the exact statement to run by hand once a person has checked it.
 */
async function dropOwned(client: Client, name: string): Promise<void> {
  const state = await stateOf(client, name);
  if (state === undefined) return;
  const interrupted = state.comment === null && !state.connectable;
  if (state.comment !== ISOLATION_MARKER && !interrupted) {
    throw new Error(
      `refusing to drop database "${name}": it does not carry the per-package integration test marker. If it is a leftover of an interrupted run, check it and drop it by hand on the server DATABASE_URL names: DROP DATABASE "${name}";`,
    );
  }
  // FORCE ends sessions a crashed earlier run left behind; the marker proves the database is ours
  await client.query(`DROP DATABASE "${name}" WITH (FORCE)`);
}

/**
 * Creates the per-package database empty (after dropping a leftover of ours). PostgreSQL cannot
 * create a database inside a transaction, so creation and marking are separate statements; the gap is
 * closed by creating it with connections refused, marking it, and only then allowing connections. A
 * run killed in between leaves an unconnectable, unmarked database, which only this setup makes and
 * which the next run recognises and replaces. A statement that fails after the CREATE drops it at once.
 */
export async function provisionIsolatedDatabase(databaseUrl: string): Promise<void> {
  const target = isolatedDatabaseTarget(databaseUrl);
  await withMaintenance(target, async (client) => {
    await dropOwned(client, target.name);
    await client.query(
      `CREATE DATABASE "${target.name}" TEMPLATE template0 ALLOW_CONNECTIONS false`,
    );
    try {
      await client.query(
        `COMMENT ON DATABASE "${target.name}" IS ${escapeLiteral(ISOLATION_MARKER)}`,
      );
      await client.query(`ALTER DATABASE "${target.name}" WITH ALLOW_CONNECTIONS true`);
    } catch (error) {
      await client.query(`DROP DATABASE IF EXISTS "${target.name}"`).catch(() => undefined);
      throw error;
    }
  });
}

/** Drops the per-package database when it carries the marker. */
export async function dropIsolatedDatabase(databaseUrl: string): Promise<void> {
  const target = isolatedDatabaseTarget(databaseUrl);
  await withMaintenance(target, (client) => dropOwned(client, target.name));
}

/** The part of Vitest's `TestProject` this setup reads. */
interface ProjectLike {
  readonly config: { readonly env?: Readonly<Record<string, unknown>> };
}

/**
 * The databases a config asks for: every URL of `FIXORA_INTEGRATION_DATABASE_URLS` (a package whose
 * files run on several workers, one database each), otherwise its `DATABASE_URL`.
 */
export function requestedDatabases(env: Readonly<Record<string, unknown>> = {}): string[] {
  const list = env.FIXORA_INTEGRATION_DATABASE_URLS;
  if (typeof list === 'string' && list !== '') {
    const parsed: unknown = JSON.parse(list);
    if (!Array.isArray(parsed) || !parsed.every((url) => typeof url === 'string' && url !== '')) {
      throw new Error('FIXORA_INTEGRATION_DATABASE_URLS must be a JSON array of database URLs');
    }
    return parsed as string[];
  }
  const single = env.DATABASE_URL;
  return typeof single === 'string' && single !== '' ? [single] : [];
}

/**
 * The Vitest global setup: provisions the database(s) the config's `test.env` names and returns the
 * teardown that drops them. Without them it does nothing, so each suite still fails closed with its
 * own message.
 */
export default async function setup(
  project: ProjectLike,
): Promise<(() => Promise<void>) | undefined> {
  const databases = requestedDatabases(project.config.env);
  if (databases.length === 0) return undefined;
  for (const url of databases) await provisionIsolatedDatabase(url);
  return async () => {
    for (const url of databases) await dropIsolatedDatabase(url);
  };
}
