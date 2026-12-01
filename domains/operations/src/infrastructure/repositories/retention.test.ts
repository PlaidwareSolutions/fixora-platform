import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-OPS-001 decision D-13 (OD-W8-12 option A, founder round 23): every table the operations
 * migration creates has exactly one retention class, owned by this package and deferred until the
 * founder and counsel name a period, so nothing in the schema is ever expired by the job until a
 * reviewed registry change activates its class.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// FIX-OPS-001 created the eight tables; FIX-OPS-004 Part A1 adds the signal record (0104) and Part
// A2 the timeline projection
const files = readdirSync(migrations).filter(
  (name) =>
    name.endsWith('_operations-foundation.sql') ||
    name.endsWith('_operations-case-signals.sql') ||
    name.endsWith('_operations-timeline.sql'),
);
const sql = files.map((name) => readFileSync(`${migrations}${name}`, 'utf8')).join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (operations\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const operations = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('operations.'));

describe('FIX-OPS-001 D-13: one deferred retention class per operations table', () => {
  test('the migration creates the eight tables of specification section 3', () => {
    expect(tables.sort()).toEqual(
      [
        'operations.internal_notes',
        'operations.manual_actions',
        'operations.ops_assignments',
        'operations.ops_case_signals',
        'operations.ops_cases',
        'operations.ops_escalations',
        'operations.ops_queues',
        'operations.runbook_references',
        'operations.slas',
        'operations.timeline_entries',
      ].sort(),
    );
  });

  test('every table has exactly one class, and every operations class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        operations.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(operations.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every operations class is deferred, owned by this package and blocked by OD-W8-12', () => {
    for (const entry of operations) {
      expect(entry.status, entry.id).toBe('deferred');
      expect(entry.owner, entry.id).toBe('@fixora/domain-operations');
      expect(entry.id, entry.id).toMatch(/^operations-/);
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(/^OD-W8-12 /);
      expect(entry.reason, entry.id).toMatch(/OD-W8-12[\s\S]*never purged automatically/);
    }
  });

  test('each class carries the classification of its table comment; notes are RESTRICTED', () => {
    for (const entry of operations) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
    expect(
      operations.find((entry) => entry.table === 'operations.internal_notes')?.classification,
    ).toBe('RESTRICTED');
  });
});
