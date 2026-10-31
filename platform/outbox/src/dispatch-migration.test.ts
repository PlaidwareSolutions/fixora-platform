import { migrationSql } from '@fixora/platform-database/testing';
import { describe, expect, test } from 'vitest';

/** Static checks of migration 0005; the real-database behaviour is in the dispatch integration suite. */
describe('migration 0005_outbox-dispatch.sql', () => {
  const sql = migrationSql('0005_outbox-dispatch.sql');
  const statements = sql.replace(/--[^\n]*/g, '').replace(/\$\$[\s\S]*?\$\$/g, '$$');

  test('adds the two delivery columns and re-creates the immutability trigger function; the claim keeps the FIX-EVT-002 index', () => {
    expect(statements).toContain(
      'ALTER TABLE platform.outbox_events ADD COLUMN next_attempt_at timestamptz;',
    );
    expect(statements).toContain(
      'ALTER TABLE platform.outbox_events ADD COLUMN parked_at timestamptz;',
    );
    expect(statements.match(/CREATE INDEX/g)).toHaveLength(1); // the FIX-EVT-002 partial index serves the claim; only job_failures gains one
    expect(statements).toContain(
      'CREATE OR REPLACE FUNCTION platform.outbox_events_event_immutable()',
    );
    expect(sql).toContain(
      'only the delivery columns (published_at, attempt_count, last_error, next_attempt_at, parked_at) may change',
    );
  });

  test('creates platform.job_failures with the eleven specified columns plus id, the unique job key and the status check', () => {
    const table =
      /CREATE TABLE platform\.job_failures \(([\s\S]*?)\n\);/.exec(statements)?.[1] ?? '';
    const lines = table
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '');
    const columns = lines.filter((l) => !l.startsWith('UNIQUE')).map((l) => l.split(/\s+/)[0]);
    expect(columns).toEqual([
      'id',
      'job_type',
      'job_id',
      'entity_type',
      'entity_id',
      'last_error_code',
      'attempt_count',
      'first_failed_at',
      'last_failed_at',
      'correlation_id',
      'status',
      'ops_case_id',
    ]);
    expect(lines.at(-1)).toBe('UNIQUE (job_type, job_id)');
    expect(table).toContain("CHECK (status IN ('open', 'resolved'))");
  });

  test('contains no destructive or transaction-control statement and targets only the platform schema', () => {
    expect(statements).not.toMatch(/\b(DROP|TRUNCATE|DELETE|BEGIN|COMMIT|ROLLBACK|CONCURRENTLY)\b/);
    for (const target of statements.matchAll(/(?:TABLE|INDEX \w+ ON|FUNCTION) (\w+)\./g)) {
      expect(target[1]).toBe('platform');
    }
  });
});
