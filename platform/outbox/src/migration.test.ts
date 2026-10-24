import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { INSERT_OUTBOX_EVENT_SQL } from './append.js';

/**
 * Drift guard between envelope v1, migration `0003` and the insert statement: every envelope field
 * has exactly one column (`event_id` -> `id`, `payload` -> `payload_json`, `metadata` ->
 * `metadata_json`, every other field the column of the same name), the only other columns are the
 * three dispatch columns, the insert writes exactly the event columns, and the immutability
 * trigger covers exactly them. A change to the envelope or the table fails here first.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
// Line endings are normalised so a CRLF checkout (core.autocrlf on Windows) reads the same text.
const migration = readFileSync(
  resolve(repoRoot, 'platform/database/migrations/0003_outbox-events.sql'),
  'utf8',
).replaceAll('\r\n', '\n');
const envelope = JSON.parse(
  readFileSync(resolve(repoRoot, 'contracts/events/envelope.v1.schema.json'), 'utf8'),
) as { required: string[]; properties: Record<string, unknown> };

const RENAMED: Readonly<Record<string, string>> = {
  event_id: 'id',
  payload: 'payload_json',
  metadata: 'metadata_json',
};
const DISPATCH_COLUMNS = ['published_at', 'attempt_count', 'last_error'];

const eventColumns = (): string[] =>
  Object.keys(envelope.properties).map((field) => RENAMED[field] ?? field);

function tableColumns(): string[] {
  const body = /CREATE TABLE platform\.outbox_events \(([\s\S]*?)\n\);/.exec(migration)?.[1] ?? '';
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => line.split(/\s+/)[0] ?? '');
}

function rowList(prefix: 'NEW' | 'OLD'): string[] {
  const list = new RegExp(String.raw`ROW\((${prefix}\.[\s\S]*?)\)`).exec(migration)?.[1] ?? '';
  return list.split(',').map((item) => item.trim().replace(`${prefix}.`, ''));
}

describe('migration 0003_outbox-events.sql', () => {
  test('declares FIX-EVT-002 and the platform owner in its header', () => {
    expect(
      migration.startsWith('-- 0003_outbox-events.sql (FIX-EVT-002)\n-- owner: platform\n'),
    ).toBe(true);
  });

  test('every envelope v1 field maps to exactly one column; the rest are the three dispatch columns', () => {
    expect([...envelope.required].sort()).toEqual(Object.keys(envelope.properties).sort());
    expect(eventColumns()).toHaveLength(14);
    expect([...tableColumns()].sort()).toEqual([...eventColumns(), ...DISPATCH_COLUMNS].sort());
    expect(new Set(tableColumns()).size).toBe(tableColumns().length);
  });

  test('the insert writes exactly the event columns, one placeholder each', () => {
    const match = /^INSERT INTO platform\.outbox_events \(([^)]*)\) VALUES \(([^)]*)\)$/.exec(
      INSERT_OUTBOX_EVENT_SQL,
    );
    const columns = (match?.[1] ?? '').split(', ');
    expect([...columns].sort()).toEqual([...eventColumns()].sort());
    expect((match?.[2] ?? '').split(', ')).toEqual(columns.map((_, i) => `$${String(i + 1)}`));
  });

  test('the immutability trigger covers exactly the event columns, NEW against OLD in the same order', () => {
    expect([...rowList('NEW')].sort()).toEqual([...eventColumns()].sort());
    expect(rowList('OLD')).toEqual(rowList('NEW'));
    for (const column of DISPATCH_COLUMNS) expect(rowList('NEW')).not.toContain(column);
    expect(migration).toContain('BEFORE UPDATE ON platform.outbox_events');
  });

  test('has the four specified indexes and no default for id or recorded_at', () => {
    for (const index of [
      'ON platform.outbox_events (recorded_at)\n  WHERE published_at IS NULL',
      'ON platform.outbox_events (aggregate_id)',
      'ON platform.outbox_events (event_type, recorded_at)',
      'ON platform.outbox_events (correlation_id)',
    ]) {
      expect(migration).toContain(index);
    }
    expect(migration).toContain('  id uuid PRIMARY KEY,\n');
    expect(migration).toContain('  recorded_at timestamptz NOT NULL,\n');
  });
});
