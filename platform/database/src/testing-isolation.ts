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
 * The guard mirrors the schema guard: a database is created or dropped only when its name is the
 * base name plus the `__` separator and a slot (lower-case letters, digits and `_`, so the quoted
 * identifier needs no escaping), and dropped only when it carries exactly `ISOLATION_MARKER` as its
 * PostgreSQL comment, which only this setup writes. An existing database of that name without the
 * marker is refused and left alone. The maintenance connection is the base test database itself,
 * which `DATABASE_URL` named and which must already exist. Test-only by contract: imported by no
 * runtime code (a Vitest `globalSetup` path in the integration configs only).
 */
import { Client, escapeLiteral } from 'pg';

/** The comment a per-package test database carries; only this setup writes it. */
export const ISOLATION_MARKER =
  'Fixora per-package integration test database: created by the Vitest global setup of platform-database; safe to drop';

const SEPARATOR = '__';
const NAME = /^([a-z][a-z0-9_]*?)__([a-z0-9_]+)$/;

const COMMENT_SQL = `
  SELECT shobj_description(d.oid, 'pg_database') AS comment
  FROM pg_catalog.pg_database d WHERE d.datname = $1`;

export interface IsolatedDatabaseTarget {
  /** The per-package database the suites use. */
  readonly name: string;
  /** The base test database, used as the maintenance connection. */
  readonly maintenanceUrl: string;
}

/** The per-package database a `DATABASE_URL` names, or a refusal when it is not one. */
export function isolatedDatabaseTarget(databaseUrl: string): IsolatedDatabaseTarget {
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

/** The comment of the database, `null` when it has none, `undefined` when it does not exist. */
async function commentOf(client: Client, name: string): Promise<string | null | undefined> {
  const result = await client.query<{ comment: string | null }>(COMMENT_SQL, [name]);
  return result.rows.length === 0 ? undefined : (result.rows[0]?.comment ?? null);
}

/** Drops the database when it carries the marker; nothing when absent; refuses an unmarked one. */
async function dropMarked(client: Client, name: string): Promise<void> {
  const comment = await commentOf(client, name);
  if (comment === undefined) return;
  if (comment !== ISOLATION_MARKER) {
    throw new Error(
      `refusing to drop database "${name}": it does not carry the per-package integration test marker`,
    );
  }
  // FORCE ends sessions a crashed earlier run left behind; the marker proves the database is ours
  await client.query(`DROP DATABASE "${name}" WITH (FORCE)`);
}

/** Creates the per-package database empty (after dropping a marked leftover). */
export async function provisionIsolatedDatabase(databaseUrl: string): Promise<void> {
  const target = isolatedDatabaseTarget(databaseUrl);
  await withMaintenance(target, async (client) => {
    await dropMarked(client, target.name);
    await client.query(`CREATE DATABASE "${target.name}" TEMPLATE template0`);
    await client.query(
      `COMMENT ON DATABASE "${target.name}" IS ${escapeLiteral(ISOLATION_MARKER)}`,
    );
  });
}

/** Drops the per-package database when it carries the marker. */
export async function dropIsolatedDatabase(databaseUrl: string): Promise<void> {
  const target = isolatedDatabaseTarget(databaseUrl);
  await withMaintenance(target, (client) => dropMarked(client, target.name));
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
