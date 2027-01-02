import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import { createDatabaseTestAdmin } from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { RetentionWindow } from './registry.js';
import { readRetentionCutoff } from './window.js';

/**
 * Real PostgreSQL proof of the window reading (FIX-DATA-007 D3, AC-05): the cutoff statement at
 * fixed instants, in a session whose time zone is America/Chicago, so a daylight-saving change and
 * the 29 February of a leap year fall inside the window. It reads no table and creates nothing; it
 * still refuses a database that is not the dedicated test database. Fails closed without
 * `DATABASE_URL`.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-DATA-007 window suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const HOUR = 3_600_000;

describe('FIX-DATA-007 window reading on a real PostgreSQL, in America/Chicago', () => {
  let database: Database | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  /** The cutoff of `window` at the fixed instant `asOf`, in a Chicago session. */
  const cutoffAt = (window: RetentionWindow, asOf: string) =>
    db().transaction(async (tx) => {
      await tx.query("SELECT set_config('TimeZone', 'America/Chicago', true)");
      return readRetentionCutoff(tx, window, new Date(asOf));
    });

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    await createDatabaseTestAdmin(database).assertDedicated();
  });

  afterAll(async () => {
    await database?.close();
  });

  test('30 days is exactly 720 hours across the March and November daylight-saving changes', async () => {
    for (const asOf of [
      '2026-03-20T12:00:00.000Z', // window spans 8 March 2026 (spring forward)
      '2026-11-20T12:00:00.000Z', // window spans 1 November 2026 (fall back)
      '2026-07-01T00:00:00.000Z', // no change inside
    ]) {
      const { asOf: read, cutoff } = await cutoffAt({ days: 30 }, asOf);
      expect(read.toISOString(), asOf).toBe(asOf);
      expect(read.getTime() - cutoff.getTime(), asOf).toBe(720 * HOUR);
    }
  });

  test('one year is the calendar year in UTC: a record resolved on 29 February 2024 is kept until 1 March 2025', async () => {
    const resolved = new Date('2024-02-29T10:00:00.000Z').getTime();
    const before = await cutoffAt({ years: 1 }, '2025-02-28T23:59:00.000Z');
    expect(before.cutoff.toISOString()).toBe('2024-02-28T23:59:00.000Z');
    expect(resolved <= before.cutoff.getTime()).toBe(false); // kept
    const after = await cutoffAt({ years: 1 }, '2025-03-01T00:00:00.000Z');
    expect(after.cutoff.toISOString()).toBe('2024-03-01T00:00:00.000Z');
    expect(resolved <= after.cutoff.getTime()).toBe(true); // deleted: kept 366 days
    // an ordinary year back is 365 days, at the same UTC wall time even across daylight saving
    const ordinary = await cutoffAt({ years: 1 }, '2026-07-01T05:00:00.000Z');
    expect(ordinary.cutoff.toISOString()).toBe('2025-07-01T05:00:00.000Z');
  });

  test('without a fixed instant the cutoff is read at the transaction clock', async () => {
    const result = await db().transaction(async (tx) => {
      const clock = (await tx.query<{ now: Date }>('SELECT now() AS now')).rows[0]?.now;
      return { clock, ...(await readRetentionCutoff(tx, { days: 30 })) };
    });
    expect(result.asOf.getTime()).toBe(result.clock?.getTime());
    expect(result.asOf.getTime() - result.cutoff.getTime()).toBe(720 * HOUR);
  });
});
