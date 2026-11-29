import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * G-SUP-DEL-1 (found 2026-11-29): every table the Marketplace Supply migrations create has exactly
 * one retention class, owned by this package. Twenty-one tables shipped since Wave 3 without one;
 * they are deferred: the licence, insurance and background-check records on OD-W3-09, every other
 * record on OD-SUP-RET-01. The idempotency key's class is active since FIX-SUP-004 (D-12).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// every migration this domain owns (FIX-SUP-001's foundation, FIX-SUP-002, FIX-SUP-004, FIX-CON-002, ...)
const sql = readdirSync(migrations)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => readFileSync(`${migrations}${name}`, 'utf8'))
  .filter((text) => /^-- owner: marketplace-supply$/m.test(text))
  .join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (supply\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const supply = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('supply.'));
const DOCUMENT_TABLES = [
  'supply.background_checks',
  'supply.credentials',
  'supply.evidence_objects',
  'supply.insurance_policies',
  'supply.licenses',
];

describe('G-SUP-DEL-1: one retention class per supply table', () => {
  test('the migrations create the twenty-two supply tables', () => {
    expect(tables).toHaveLength(22);
  });

  test('every table has exactly one class, and every supply class names a table of the migrations', () => {
    for (const table of tables) {
      expect(
        supply.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(supply.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every record class is deferred (documents on OD-W3-09, the rest on OD-SUP-RET-01); the key class is active (FIX-SUP-004 D-12)', () => {
    for (const entry of supply) {
      expect(entry.owner, entry.id).toBe('@fixora/domain-marketplace-supply');
      expect(entry.id, entry.id).toMatch(/^supply-/);
      if (entry.table === 'supply.aggregate_operations') {
        expect(entry).toMatchObject({
          status: 'active',
          window: { days: 30 },
          source: 'FD-14 statement 8',
          operation: 'SUPPLY_AGGREGATE_OPERATION_RETENTION',
        });
        continue;
      }
      expect(entry.status, entry.id).toBe('deferred');
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(
        DOCUMENT_TABLES.includes(entry.table) ? /^OD-W3-09 / : /^OD-SUP-RET-01 /,
      );
      expect(entry.reason, entry.id).toMatch(/never purged by a retention job/);
      expect(entry.reason, entry.id).not.toMatch(/\b\d+ (days?|months?|years?)\b/);
    }
  });
});
