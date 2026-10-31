import { describe, expect, test } from 'vitest';

import { provisioningStatements } from '../provision.js';
import { APPROVED_SCHEMAS, SCHEMA_NAMES } from '../schemas.js';
import { checksumOf } from './files.js';
import { statementsOf } from './sql-scan.js';
import { validateMigrationSet } from './validate.js';

/**
 * The baseline migration and the schema registry cannot drift apart (FIX-DATA-002 S-4): the file
 * is the production baseline, the registry is what FIX-DATA-001 provisions and verifies.
 */
describe('0001_approved-schema-baseline.sql', () => {
  test('is the first migration of the package, and the package set passes static validation', async () => {
    const set = await validateMigrationSet();
    expect(set.ok).toBe(true);
    expect(set.findings).toEqual([]);
    // 0002 is the platform.audit_events table of FIX-SEC-003, 0003 the platform.outbox_events table
    // of FIX-EVT-002, 0004 the platform.idempotency_records table of FIX-EVT-004, 0005 the dispatch columns and
    // platform.job_failures of FIX-EVT-003; later platform tables follow.
    expect(set.migrations.map((m) => [m.version, m.fileName])).toEqual([
      [1, '0001_approved-schema-baseline.sql'],
      [2, '0002_audit-events.sql'],
      [3, '0003_outbox-events.sql'],
      [4, '0004_idempotency-records.sql'],
      [5, '0005_outbox-dispatch.sql'],
    ]);
  });

  test('contains exactly the fourteen approved CREATE SCHEMA IF NOT EXISTS statements in registry order', async () => {
    const [file] = (await validateMigrationSet()).migrations;
    const statements = statementsOf(file?.content ?? '');
    expect(statements).toEqual([...provisioningStatements()]);
    expect(statements).toEqual(SCHEMA_NAMES.map((name) => `CREATE SCHEMA IF NOT EXISTS "${name}"`));
    expect(statements).toHaveLength(14);
    expect(APPROVED_SCHEMAS.map((schema) => schema.name)).toEqual([...SCHEMA_NAMES]);
    for (const statement of statements ?? [])
      expect(statement.startsWith('CREATE SCHEMA IF NOT EXISTS "')).toBe(true);
  });

  test('declares the platform owner in its header and records a stable checksum', async () => {
    const [file] = (await validateMigrationSet()).migrations;
    expect(
      file?.content.startsWith(
        '-- 0001_approved-schema-baseline.sql (FIX-DATA-002)\n-- owner: platform\n',
      ),
    ).toBe(true);
    expect(file?.checksum).toBe(checksumOf(file?.content ?? ''));
    expect(file?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});
