import { migrationSql } from '@fixora/platform-database/testing';
import { describe, expect, test } from 'vitest';

/**
 * Static checks of migration 0011 (FIX-DATA-007 D5, D6, D7, D13); the real-database behaviour is in
 * the owner packages' retention suites and the migration-gate suite.
 */
describe('migration 0011_platform-retention.sql', () => {
  const sql = migrationSql('0011_platform-retention.sql');
  const statements = sql
    .replace(/--[^\n]*/g, '')
    .replace(/'(?:[^']|'')*'/g, (literal) =>
      literal.startsWith("'http:") || literal.length < 20 ? literal : "''",
    );
  const order = (fragment: string): number => {
    const at = statements.indexOf(fragment);
    expect(at, fragment).toBeGreaterThanOrEqual(0);
    return at;
  };

  test('declares the platform owner and touches the tables in the order running code locks them', () => {
    expect(
      sql.startsWith('-- 0011_platform-retention.sql (FIX-DATA-007)\n-- owner: platform\n'),
    ).toBe(true);
    const idempotency = order('ON platform.idempotency_records');
    const outbox = order('ON platform.outbox_events');
    const failures = order('ALTER TABLE platform.job_failures');
    const jobs = order('CREATE TABLE platform.scheduled_jobs');
    expect(idempotency).toBeLessThan(outbox);
    expect(outbox).toBeLessThan(failures);
    expect(failures).toBeLessThan(jobs);
  });

  test('creates the three partial indexes that bound the expiry scans', () => {
    expect(statements.match(/CREATE INDEX/g)).toHaveLength(3);
    expect(statements.replace(/\s+/g, ' ')).toContain(
      "CREATE INDEX idempotency_records_http_unexpired_idx ON platform.idempotency_records (created_at) WHERE expires_at IS NULL AND operation LIKE 'http:%';",
    );
    expect(statements.replace(/\s+/g, ' ')).toContain(
      'CREATE INDEX outbox_events_published_idx ON platform.outbox_events (published_at) WHERE published_at IS NOT NULL;',
    );
    expect(statements.replace(/\s+/g, ' ')).toContain(
      "CREATE INDEX job_failures_resolved_idx ON platform.job_failures (resolved_at) WHERE status = 'resolved';",
    );
  });

  test('adds resolved_at with a backfill of resolved rows and no CHECK tying it to status (D6)', () => {
    expect(statements).toContain(
      'ALTER TABLE platform.job_failures ADD COLUMN resolved_at timestamptz;',
    );
    expect(statements).toContain(
      "UPDATE platform.job_failures SET resolved_at = now() WHERE status = 'resolved' AND resolved_at IS NULL;",
    );
    expect(statements).not.toMatch(/resolved_at[^;]*CHECK|CHECK[^;]*resolved_at/);
  });

  test('creates platform.scheduled_jobs with the D7 columns, the outcome set and the lease pair check', () => {
    const table =
      /CREATE TABLE platform\.scheduled_jobs \(([\s\S]*?)\n\);/.exec(statements)?.[1] ?? '';
    const lines = table
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    expect(
      lines.filter((line) => !line.startsWith('CHECK')).map((line) => line.split(/\s+/)[0]),
    ).toEqual([
      'job_name',
      'lease_token',
      'lease_expires_at',
      'last_started_at',
      'last_finished_at',
      'last_succeeded_at',
      'last_outcome',
      'last_summary',
      'last_correlation_id',
    ]);
    expect(table).toContain('job_name text PRIMARY KEY CHECK');
    expect(table).toContain(
      "last_outcome text CHECK (last_outcome IN ('running', 'succeeded', 'partial', 'failed', 'interrupted'))",
    );
    expect(lines.at(-1)).toBe('CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))');
    expect(statements).toContain('COMMENT ON TABLE platform.scheduled_jobs');
  });

  test('is expand only: no destructive or transaction-control statement, no window in SQL, platform only', () => {
    expect(statements).not.toMatch(
      /\b(DROP|TRUNCATE|DELETE|BEGIN|COMMIT|ROLLBACK|CONCURRENTLY|CREATE TRIGGER)\b/,
    );
    expect(sql).not.toMatch(/interval\s*'|make_interval|30 days'|1 year'/i);
    for (const target of statements.matchAll(/(?:TABLE|INDEX \w+ ON|COLUMN|UPDATE) (\w+)\./g)) {
      expect(target[1]).toBe('platform');
    }
  });
});
