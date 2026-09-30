import { describe, expect, test } from 'vitest';

import type { DriverConnection } from '../driver.js';
import { createFakeDriver } from '../test-support/fake-driver.js';
import {
  LEDGER_BOOTSTRAP_SQL,
  LEDGER_COLUMNS,
  LEDGER_EXISTS_SQL,
  LEDGER_INSERT_SQL,
  LEDGER_SELECT_SQL,
  bootstrapLedger,
  ledgerExists,
  readLedger,
  recordApplied,
} from './ledger.js';

const stubConnection = (rows: readonly Record<string, unknown>[]): DriverConnection => ({
  query: () => Promise.resolve({ rows }),
  release: () => undefined,
});

describe('the migration ledger platform.schema_versions (FIX-DATA-002 S-6)', () => {
  test('bootstrap creates the platform schema and a four-column ledger, nothing else', () => {
    expect(LEDGER_BOOTSTRAP_SQL).toEqual([
      'CREATE SCHEMA IF NOT EXISTS "platform"',
      'CREATE TABLE IF NOT EXISTS "platform"."schema_versions" (version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    ]);
    expect(LEDGER_COLUMNS).toEqual(['version', 'name', 'checksum', 'applied_at']);
    const ddl = LEDGER_BOOTSTRAP_SQL.join('\n');
    for (const excluded of [
      'duration',
      'service',
      'environment',
      'success',
      'dirty',
      'lock',
      'INDEX',
      'TRIGGER',
      'FUNCTION',
      'GRANT',
      'EXTENSION',
      'POLICY',
    ]) {
      expect(ddl).not.toContain(excluded);
    }
    expect(Object.isFrozen(LEDGER_BOOTSTRAP_SQL)).toBe(true);
  });

  test('the existence probe, the select and the insert name the ledger and bind parameters', () => {
    expect(LEDGER_EXISTS_SQL).toBe(
      "SELECT to_regclass('platform.schema_versions') IS NOT NULL AS present",
    );
    expect(LEDGER_SELECT_SQL).toBe(
      'SELECT version, name, checksum FROM "platform"."schema_versions" ORDER BY version',
    );
    expect(LEDGER_INSERT_SQL).toBe(
      'INSERT INTO "platform"."schema_versions" (version, name, checksum) VALUES ($1, $2, $3)',
    );
  });

  test('bootstrapLedger runs inside one transaction and rolls back on failure', async () => {
    const ok = createFakeDriver();
    await bootstrapLedger(await ok.connect());
    expect(ok.statements).toEqual(['BEGIN', ...LEDGER_BOOTSTRAP_SQL, 'COMMIT']);
    expect(ok.ledgerExists).toBe(true);

    const broken = createFakeDriver({
      failOn: {
        statement: /^CREATE TABLE IF NOT EXISTS/,
        error: new Error('permission denied for schema platform'),
      },
    });
    await expect(bootstrapLedger(await broken.connect())).rejects.toThrow('permission denied');
    expect(broken.statements).toEqual([
      'BEGIN',
      LEDGER_BOOTSTRAP_SQL[0],
      LEDGER_BOOTSTRAP_SQL[1],
      'ROLLBACK',
    ]);
    expect(broken.ledgerExists).toBe(false);
  });

  test('ledgerExists reports the probe result', async () => {
    expect(await ledgerExists(await createFakeDriver().connect())).toBe(false);
    expect(await ledgerExists(await createFakeDriver({ ledgerExists: true }).connect())).toBe(true);
  });

  test('readLedger returns frozen rows in version order and accepts a text version', async () => {
    const driver = createFakeDriver({
      ledger: [
        { version: 2, name: 'two', checksum: 'b'.repeat(64) },
        { version: 1, name: 'one', checksum: 'a'.repeat(64) },
      ],
    });
    const rows = await readLedger(await driver.connect());
    expect(rows).toEqual([
      { version: 1, name: 'one', checksum: 'a'.repeat(64) },
      { version: 2, name: 'two', checksum: 'b'.repeat(64) },
    ]);
    expect(Object.isFrozen(rows)).toBe(true);
    expect(Object.isFrozen(rows[0])).toBe(true);
    const text = await readLedger(
      stubConnection([{ version: '3', name: 'three', checksum: 'c'.repeat(64) }]),
    );
    expect(text).toEqual([{ version: 3, name: 'three', checksum: 'c'.repeat(64) }]);
  });

  test('readLedger rejects a malformed row as a programming error', async () => {
    await expect(
      readLedger(stubConnection([{ version: 'x', name: 'one', checksum: 'a' }])),
    ).rejects.toThrow(TypeError);
    await expect(
      readLedger(stubConnection([{ version: 1, name: 1, checksum: 'a' }])),
    ).rejects.toThrow(TypeError);
    await expect(
      readLedger(stubConnection([{ version: 1.5, name: 'one', checksum: 'a' }])),
    ).rejects.toThrow(TypeError);
  });

  test('recordApplied binds version, name and checksum and refuses a duplicate version', async () => {
    const driver = createFakeDriver({ ledgerExists: true });
    const connection = await driver.connect();
    await recordApplied(connection, { version: 1, name: 'one', checksum: 'a'.repeat(64) });
    expect(driver.parameters.at(-1)).toEqual([1, 'one', 'a'.repeat(64)]);
    expect(driver.ledger).toEqual([{ version: 1, name: 'one', checksum: 'a'.repeat(64) }]);
    await expect(
      recordApplied(connection, { version: 1, name: 'again', checksum: 'b'.repeat(64) }),
    ).rejects.toThrow('duplicate key');
  });
});
