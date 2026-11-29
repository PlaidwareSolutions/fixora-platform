import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * G-FUL-DEL-1 (registered 2026-11-29): every table the fulfillment migrations create has exactly one
 * retention class, owned by this package. The idempotency key's class is active (FIX-FUL-004 D-16,
 * FD-14 statement 8); every other class is deferred on OD-FUL-RET-01 (the location and the ETA also on
 * OD-W4-05 and OD-W4-06), so nothing in the schema is expired by the job until a reviewed registry
 * change activates its class. Eleven tables had shipped without a class (migrations 0041, 0042, 0047).
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
const sql = readdirSync(migrations)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => readFileSync(`${migrations}${name}`, 'utf8'))
  .filter((text) => /^-- owner: marketplace-fulfillment$/m.test(text))
  .join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (fulfillment\.[a-z_]+) \(/gm)].map(
  (m) => m[1] ?? '',
);
const fulfillment = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('fulfillment.'));

describe('G-FUL-DEL-1: one retention class per fulfillment table', () => {
  test('the migrations create the twelve tables', () => {
    expect(tables).toHaveLength(12);
  });

  test('every table has exactly one class, and every fulfillment class names a table of the migrations', () => {
    for (const table of tables) {
      expect(
        fulfillment.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(fulfillment.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('the key class is active; every other class is deferred on OD-FUL-RET-01, location and ETA on OD-W4-05 and OD-W4-06 too', () => {
    for (const entry of fulfillment) {
      expect(entry.owner, entry.id).toBe('@fixora/domain-marketplace-fulfillment');
      expect(entry.id, entry.id).toMatch(/^fulfillment-/);
      if (entry.table === 'fulfillment.aggregate_operations') {
        expect(entry).toMatchObject({ status: 'active', window: { days: 30 } });
        continue;
      }
      expect(entry.status, entry.id).toBe('deferred');
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(
        entry.table === 'fulfillment.technician_operational_locations'
          ? /^OD-W4-05 [\s\S]* and OD-FUL-RET-01 /
          : entry.table === 'fulfillment.eta_records'
            ? /^OD-W4-06 [\s\S]* and OD-FUL-RET-01 /
            : /^OD-FUL-RET-01 /,
      );
      expect(entry.reason, entry.id).toMatch(/OD-FUL-RET-01[\s\S]*never purged automatically/);
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of fulfillment) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });

  test("each deferred reason states the schema's own guard on DELETE, exactly", () => {
    for (const entry of fulfillment) {
      if (entry.status !== 'deferred') continue;
      const refusesDelete = new RegExp(
        `BEFORE (?:UPDATE OR )?DELETE ON ${entry.table.replace('.', '\\.')}\\b`,
      ).test(sql);
      expect(entry.reason, entry.id).toMatch(
        refusesDelete
          ? /The schema refuses [^.]*DELETE/
          : /does not refuse DELETE|refuses no change/,
      );
    }
  });
});
