import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-GROW-001 decision D-17 (OD-W9-21 A, FD-14 statement 8): every table the growth migration
 * creates has exactly one retention class, owned by this package and deferred, so nothing in the
 * schema is ever expired by the job until a reviewed registry change activates its class. The
 * person-linked classes name FIX-GROW-004's erasure participant. HONEST LIMIT: this test cannot
 * detect FIX-GROW-002 never activating the idempotency-key class, nor FIX-GROW-004 never building
 * the participant; those obligations are the plan's hand-offs (section 6).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
const file = readdirSync(migrations).find((name) => name.endsWith('_growth-foundation.sql'));
const sql = readFileSync(`${migrations}${file ?? 'missing'}`, 'utf8');
const tables = [...sql.matchAll(/^CREATE TABLE (growth\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const growth = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('growth.'));
const PERSON_LINKED = [
  'growth.campaign_recipients',
  'growth.attributions',
  'growth.lifecycle_states',
];

describe('FIX-GROW-001 D-17: one deferred retention class per growth table', () => {
  test('the migration creates the twelve tables', () => {
    expect(tables).toHaveLength(12);
  });

  test('every table has exactly one class, and every growth class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        growth.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(growth.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every growth class is deferred, owned by this package and blocked by its decision', () => {
    for (const entry of growth) {
      expect(entry.status, entry.id).toBe('deferred');
      expect(entry.owner, entry.id).toBe('@fixora/domain-growth');
      expect(entry.id, entry.id).toMatch(/^growth-/);
      if (entry.status !== 'deferred') continue;
      if (entry.table === 'growth.aggregate_operations') {
        expect(entry.blockedBy, entry.id).toMatch(/FIX-GROW-002/);
        continue;
      }
      expect(entry.blockedBy, entry.id).toMatch(/OD-W9-21/);
      expect(entry.reason, entry.id).toContain(
        'Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts',
      );
    }
  });

  test('the person-linked classes name the FIX-GROW-004 erasure participant; the others hold no person', () => {
    for (const entry of growth) {
      if (entry.status !== 'deferred' || entry.table === 'growth.aggregate_operations') continue;
      if (PERSON_LINKED.includes(entry.table)) {
        expect(entry.reason, entry.id).toMatch(/FIX-GROW-004/);
        expect(entry.classification, entry.id).toBe('CONFIDENTIAL');
      } else {
        expect(entry.reason, entry.id).toMatch(/no person/);
      }
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of growth) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
