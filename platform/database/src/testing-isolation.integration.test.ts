import { Client, escapeLiteral } from 'pg';
import { afterAll, describe, expect, test } from 'vitest';

import setup, {
  ISOLATION_MARKER,
  dropIsolatedDatabase,
  isolatedDatabaseTarget,
  provisionIsolatedDatabase,
} from './testing-isolation.js';

/**
 * Real PostgreSQL proof of the per-package integration database (CI run time, 2026-11). This
 * package's own suites run inside `<base>__platform_database`, which the global setup created; the
 * probes here use a second name beside it, `<base>__platform_database_probe`, and remove it in
 * teardown. Proven: provisioning creates the database empty with the marker, replaces a marked
 * leftover (its schemas gone), refuses an unmarked database of the same name and leaves it alone;
 * dropping removes a marked database and refuses an unmarked one; the global setup returns the
 * teardown that drops what it created. Fails closed without `DATABASE_URL`; nothing is skipped.
 */
const UNSET =
  'DATABASE_URL must name the per-package integration-test database (postgres://...); the integration suite fails closed without it';

function ownUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  return raw;
}

function probeUrl(): string {
  const url = new URL(ownUrl());
  url.pathname = `${url.pathname}_probe`;
  return url.toString();
}

async function onMaintenance<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({
    connectionString: isolatedDatabaseTarget(probeUrl()).maintenanceUrl,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const probeName = (): string => isolatedDatabaseTarget(probeUrl()).name;

async function probeState(): Promise<{ exists: boolean; comment: string | null }> {
  return onMaintenance(async (client) => {
    const result = await client.query<{ comment: string | null }>(
      "SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_catalog.pg_database WHERE datname = $1",
      [probeName()],
    );
    return { exists: result.rows.length > 0, comment: result.rows[0]?.comment ?? null };
  });
}

async function onProbe<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: probeUrl() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

describe('the per-package integration database', () => {
  afterAll(async () => {
    // whatever a failed test left: the probe database only, by exact name
    await onMaintenance((client) => client.query(`DROP DATABASE IF EXISTS "${probeName()}"`));
  });

  test('this suite runs inside its own marked database', async () => {
    const name = isolatedDatabaseTarget(ownUrl()).name;
    expect(name).toMatch(/__platform_database$/);
    const comment = await onMaintenance(async (client) => {
      const result = await client.query<{ comment: string | null }>(
        "SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_catalog.pg_database WHERE datname = $1",
        [name],
      );
      return result.rows[0]?.comment;
    });
    expect(comment).toBe(ISOLATION_MARKER);
  });

  test('provisioning creates the database empty and marked, and replaces a marked leftover', async () => {
    await provisionIsolatedDatabase(probeUrl());
    expect(await probeState()).toEqual({ exists: true, comment: ISOLATION_MARKER });
    await onProbe((client) => client.query('CREATE SCHEMA leftover'));
    await provisionIsolatedDatabase(probeUrl());
    const schemas = await onProbe(async (client) => {
      const result = await client.query<{ name: string }>(
        "SELECT nspname AS name FROM pg_catalog.pg_namespace WHERE nspname = 'leftover'",
      );
      return result.rows.length;
    });
    expect(schemas).toBe(0);
    await dropIsolatedDatabase(probeUrl());
    expect((await probeState()).exists).toBe(false);
  });

  test('an unmarked database of the same name is refused by both and survives', async () => {
    await onMaintenance((client) => client.query(`CREATE DATABASE "${probeName()}"`));
    await onProbe((client) => client.query('CREATE SCHEMA keep_me'));
    await expect(provisionIsolatedDatabase(probeUrl())).rejects.toThrow(/does not carry/);
    await expect(dropIsolatedDatabase(probeUrl())).rejects.toThrow(/does not carry/);
    expect(await probeState()).toEqual({ exists: true, comment: null });
    // a different comment is refused as well
    await onMaintenance((client) =>
      client.query(`COMMENT ON DATABASE "${probeName()}" IS ${escapeLiteral('someone else')}`),
    );
    await expect(provisionIsolatedDatabase(probeUrl())).rejects.toThrow(/does not carry/);
    const kept = await onProbe(async (client) => {
      const result = await client.query(
        "SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'keep_me'",
      );
      return result.rows.length;
    });
    expect(kept).toBe(1);
    await onMaintenance((client) => client.query(`DROP DATABASE "${probeName()}"`));
  });

  test('the global setup provisions what the config names and returns the teardown that drops it', async () => {
    const teardown = await setup({ config: { env: { DATABASE_URL: probeUrl() } } });
    expect(await probeState()).toEqual({ exists: true, comment: ISOLATION_MARKER });
    expect(typeof teardown).toBe('function');
    if (typeof teardown === 'function') await teardown();
    expect((await probeState()).exists).toBe(false);
    expect(await setup({ config: { env: {} } })).toBeUndefined();
  });

  test('a name that is not <base>__<slot> is refused before any connection', () => {
    expect(() => isolatedDatabaseTarget('postgres://u@h/fixora_test')).toThrow(/refusing/);
    expect(() => isolatedDatabaseTarget('postgres://u@h/Fixora__x')).toThrow(/refusing/);
    expect(() => isolatedDatabaseTarget('postgres://u@h/a__b";drop')).toThrow(/refusing/);
    expect(isolatedDatabaseTarget('postgres://u@h:1/fixora_test__api?x=1')).toEqual({
      name: 'fixora_test__api',
      maintenanceUrl: 'postgres://u@h:1/fixora_test?x=1',
    });
  });
});
