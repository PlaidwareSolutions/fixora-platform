import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-ECO-001 decision D-17 (OD-W10-07 B, FD-14 statement 8): every table the ecosystem migration
 * creates has exactly one retention class, owned by this package and deferred, so nothing in the
 * schema is ever expired by the job until a reviewed registry change activates its class. The
 * idempotency key's 30 days are decided but dark until FIX-ECO-002 binds its operation. HONEST
 * LIMIT: this test cannot detect FIX-ECO-002 never activating that class; the obligation is the
 * FIX-ECO-002 hand-off of the plan (section 7).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
const file = readdirSync(migrations).find((name) => name.endsWith('_ecosystem-foundation.sql'));
/** FIX-ECO-004 D-14: the expand migration that creates the attention items. */
const deliveries = readdirSync(migrations).find((name) =>
  name.endsWith('_ecosystem-deliveries-and-attention.sql'),
);
const sql = [file, deliveries]
  .map((name) => readFileSync(`${migrations}${name ?? 'missing'}`, 'utf8'))
  .join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (ecosystem\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const ecosystem = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('ecosystem.'));

describe('FIX-ECO-001 D-17: one deferred retention class per ecosystem table', () => {
  test('the migrations create the twelve tables', () => {
    expect(tables).toHaveLength(12);
  });

  test('every table has exactly one class, and every ecosystem class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        ecosystem.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(ecosystem.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every ecosystem record class is deferred, owned by this package and blocked by its decision; the operation keys expire (FIX-ECO-002 D-16)', () => {
    for (const entry of ecosystem) {
      expect(entry.status, entry.id).toBe(
        entry.table === 'ecosystem.aggregate_operations' ? 'active' : 'deferred',
      );
      expect(entry.owner, entry.id).toBe('@fixora/domain-ecosystem');
      expect(entry.id, entry.id).toMatch(/^ecosystem-/);
      if (entry.status !== 'deferred') {
        expect(entry.window, entry.id).toEqual({ days: 30 });
        expect(entry.operation, entry.id).toBe('ECOSYSTEM_AGGREGATE_OPERATION_RETENTION');
        continue;
      }
      expect(entry.blockedBy, entry.id).toMatch(/OD-W10-07/);
      expect(entry.reason, entry.id).toContain(
        'never purged by a job, deleted only through the ADR-0017 erasure path',
      );
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of ecosystem) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
