import { migrationSql } from '@fixora/platform-database/testing';
import { describe, expect, test } from 'vitest';

/** Static checks of migration 0022; the real-database behaviour is in the worker's redispatch integration suite. */
describe('migration 0022_outbox-redispatch.sql', () => {
  const sql = migrationSql('0022_outbox-redispatch.sql');
  const statements = sql.replace(/--[^\n]*/g, '');

  test('adds one nullable delivery column and one partial index over the watched rows, and drops or rewrites nothing', () => {
    expect(statements).toContain(
      'ALTER TABLE platform.outbox_events ADD COLUMN redispatch_settled_at timestamptz;',
    );
    expect(statements).toContain(
      'CREATE INDEX outbox_events_redispatch_idx ON platform.outbox_events (published_at, id)',
    );
    expect(statements).toContain(
      'WHERE published_at IS NOT NULL AND redispatch_settled_at IS NULL',
    );
    expect(statements).not.toMatch(/DROP|DELETE|TRUNCATE|ADD COLUMN \w+ \w+ NOT NULL/);
  });

  test('settles the rows published before the sweep existed with their own publication time, and leaves the event columns and their trigger alone', () => {
    expect(statements).toContain(
      'UPDATE platform.outbox_events SET redispatch_settled_at = published_at WHERE published_at IS NOT NULL;',
    );
    expect(statements).not.toContain('outbox_events_event_immutable');
  });
});
