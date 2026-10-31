import { migrationSql } from '@fixora/platform-database/testing';
import { describe, expect, test } from 'vitest';

import { INSERT_OUTBOX_EVENT_SQL } from './sql.js';

/**
 * Static checks of migration 0003 (the real-database behaviour is in the integration suite, and
 * `pnpm db:validate` applies the FIX-DATA-002 statement rules to the file in CI).
 */
describe('migration 0003_outbox-events.sql', () => {
  const sql = migrationSql('0003_outbox-events.sql');

  test('creates platform.outbox_events with the fifteen specified columns plus the two actor fields', () => {
    const table = /CREATE TABLE platform\.outbox_events \(([\s\S]*?)\n\);/.exec(sql)?.[1] ?? '';
    const columns = table
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('--'))
      .map((line) => line.split(/\s+/)[0]);
    expect(columns).toEqual([
      'id',
      'event_type',
      'event_version',
      'aggregate_type',
      'aggregate_id',
      'payload_json',
      'metadata_json',
      'occurred_at',
      'recorded_at',
      'published_at',
      'attempt_count',
      'last_error',
      'correlation_id',
      'causation_id',
      'market_id',
      'actor_type',
      'actor_id',
    ]);
    expect(table).toContain('id uuid PRIMARY KEY,');
    expect(table).not.toMatch(/id uuid PRIMARY KEY DEFAULT/);
  });

  test('creates the four indexes of Data Architecture section 12, the immutability trigger and a comment', () => {
    expect(sql.match(/CREATE INDEX/g)).toHaveLength(4);
    expect(sql).toContain('ON platform.outbox_events (recorded_at) WHERE published_at IS NULL');
    expect(sql).toContain('ON platform.outbox_events (aggregate_id)');
    expect(sql).toContain('ON platform.outbox_events (event_type, recorded_at)');
    expect(sql).toContain('ON platform.outbox_events (correlation_id)');
    expect(sql).toContain('CREATE FUNCTION platform.outbox_events_event_immutable()');
    expect(sql).toContain('BEFORE UPDATE ON platform.outbox_events');
    expect(sql).toContain('COMMENT ON TABLE platform.outbox_events');
  });

  test('contains no destructive or transaction-control statement and targets only the platform schema', () => {
    // Comments and the dollar-quoted function body are masked first, as the FIX-DATA-002 validator does.
    const statements = sql.replace(/--[^\n]*/g, '').replace(/\$\$[\s\S]*?\$\$/g, '$$');
    expect(statements).not.toMatch(/\b(DROP|TRUNCATE|DELETE|BEGIN|COMMIT|ROLLBACK|CONCURRENTLY)\b/);
    for (const target of statements.matchAll(/(?:TABLE|INDEX \w+ ON|FUNCTION) (\w+)\./g)) {
      expect(target[1]).toBe('platform');
    }
  });

  test('the insert statement names exactly the columns a writer may set', () => {
    const named = /\(([^)]+)\) VALUES/.exec(INSERT_OUTBOX_EVENT_SQL)?.[1]?.split(', ') ?? [];
    expect(named).toEqual([
      'id',
      'event_type',
      'event_version',
      'aggregate_type',
      'aggregate_id',
      'payload_json',
      'metadata_json',
      'occurred_at',
      'recorded_at',
      'correlation_id',
      'causation_id',
      'market_id',
      'actor_type',
      'actor_id',
    ]);
    expect(named).not.toContain('published_at');
    expect(named).not.toContain('attempt_count');
    expect(named).not.toContain('last_error');
  });
});
