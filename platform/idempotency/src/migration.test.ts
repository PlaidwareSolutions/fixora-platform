import { migrationSql } from '@fixora/platform-database/testing';
import { describe, expect, test } from 'vitest';

import { CLAIM_PROCESSED_EVENT_SQL, IDEMPOTENCY_TABLE } from './sql.js';

/** Static checks of migration 0004; the real-database behaviour is in the integration suite. */
describe('migration 0004_idempotency-records.sql', () => {
  const sql = migrationSql('0004_idempotency-records.sql');
  const statements = sql.replace(/--[^\n]*/g, '');

  test('creates platform.idempotency_records with the nine Data Architecture section 13 columns and the composite key', () => {
    const table =
      /CREATE TABLE platform\.idempotency_records \(([\s\S]*?)\n\);/.exec(statements)?.[1] ?? '';
    const lines = table
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const columns = lines
      .filter((line) => !line.startsWith('PRIMARY KEY'))
      .map((line) => line.split(/\s+/)[0]);
    expect(columns).toEqual([
      'idempotency_key',
      'operation',
      'actor_id',
      'request_hash',
      'status',
      'result_reference',
      'response_snapshot_or_hash',
      'created_at',
      'expires_at',
    ]);
    expect(lines.at(-1)).toBe('PRIMARY KEY (operation, idempotency_key)');
    expect(table).toContain("CHECK (status IN ('in_progress', 'completed', 'failed'))");
    expect(table).toContain('created_at timestamptz NOT NULL DEFAULT now()');
  });

  test('creates the expiry index and a comment, no trigger', () => {
    expect(statements.match(/CREATE INDEX/g)).toHaveLength(1);
    expect(statements).toContain(
      'ON platform.idempotency_records (expires_at) WHERE expires_at IS NOT NULL',
    );
    expect(statements).toContain('COMMENT ON TABLE platform.idempotency_records');
    expect(statements).not.toContain('CREATE TRIGGER');
  });

  test('contains no destructive or transaction-control statement and targets only the platform schema', () => {
    expect(statements).not.toMatch(/\b(DROP|TRUNCATE|DELETE|BEGIN|COMMIT|ROLLBACK|CONCURRENTLY)\b/);
    for (const target of statements.matchAll(/(?:TABLE|INDEX \w+ ON) (\w+)\./g)) {
      expect(target[1]).toBe('platform');
    }
  });

  test('the statement writes the table of the migration and only the marker columns and their expiry (FIX-ID-004 D13)', () => {
    expect(CLAIM_PROCESSED_EVENT_SQL).toContain(
      `INSERT INTO ${IDEMPOTENCY_TABLE} (operation, idempotency_key, status, expires_at)`,
    );
    expect(CLAIM_PROCESSED_EVENT_SQL).toContain(
      'ON CONFLICT (operation, idempotency_key) DO NOTHING',
    );
  });
});
