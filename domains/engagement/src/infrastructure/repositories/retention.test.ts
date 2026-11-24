import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-ENG-001 decision D-13 (OD-W7-14, FD-14 statement 8): every table the engagement migration
 * creates has exactly one retention class, owned by this package and deferred, so nothing in the
 * schema is ever expired by the job until a reviewed registry change activates its class. The
 * idempotency key's 30 days are decided but dark until FIX-ENG-004 binds its operation. HONEST
 * LIMIT: this test cannot detect FIX-ENG-004 never activating that class; the obligation is the
 * FIX-ENG-004 hand-off of the plan (section 7).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
const file = readdirSync(migrations).find((name) => name.endsWith('_engagement-foundation.sql'));
const sql = readFileSync(`${migrations}${file ?? 'missing'}`, 'utf8');
const tables = [...sql.matchAll(/^CREATE TABLE (engagement\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const engagement = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('engagement.'));

describe('FIX-ENG-001 D-13: one deferred retention class per engagement table', () => {
  test('the migration creates the eight tables', () => {
    expect(tables).toHaveLength(8);
  });

  test('every table has exactly one class, and every engagement class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        engagement.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(engagement.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every engagement class is deferred, owned by this package and blocked by its decision', () => {
    for (const entry of engagement) {
      expect(entry.status, entry.id).toBe('deferred');
      expect(entry.owner, entry.id).toBe('@fixora/domain-engagement');
      expect(entry.id, entry.id).toMatch(/^engagement-/);
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(
        entry.table === 'engagement.aggregate_operations' ? /FIX-ENG-004/ : /OD-W7-14/,
      );
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of engagement) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
