import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-SVC-001 decision D-14 (OD-W5-11, FD-14 statement 8): every table the service migration creates
 * has exactly one retention class, owned by this package, so nothing in the schema is ever expired by
 * the job until a reviewed registry change activates its class. The work-order classes stay deferred
 * (OD-W5-11); the idempotency key's class is active since FIX-SVC-004 (D-12), with FD-14 statement
 * 8's 30 days and the operation this package exports.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// every migration this domain owns (FIX-SVC-001's foundation, FIX-SVC-002's rejection path, ...)
const sql = readdirSync(migrations)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => readFileSync(`${migrations}${name}`, 'utf8'))
  .filter((text) => /^-- owner: service-execution$/m.test(text))
  .join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (service\.[a-z_]+) \(/gm)].map((m) => m[1] ?? '');
const service = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('service.'));

describe('FIX-SVC-001 D-14: one retention class per service table', () => {
  test('the migrations create the eighteen tables (the rejection-path migration adds the choices, the scope-price migration the price and its lines, FIX-SVC-007 the two exception records, FIX-HO-014 Part 3 the customer concerns)', () => {
    expect(tables).toHaveLength(18);
  });

  test('every table has exactly one class, and every service class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        service.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(service.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every work-order class is deferred and blocked by OD-W5-11 (the FIX-SVC-007 records by OD-W8-12); the key class is active (FIX-SVC-004 D-12)', () => {
    for (const entry of service) {
      expect(entry.owner, entry.id).toBe('@fixora/domain-service-execution');
      expect(entry.id, entry.id).toMatch(/^service-/);
      if (entry.table === 'service.aggregate_operations') {
        expect(entry).toMatchObject({
          status: 'active',
          window: { days: 30 },
          source: 'FD-14 statement 8',
          operation: 'SERVICE_AGGREGATE_OPERATION_RETENTION',
        });
        continue;
      }
      expect(entry.status, entry.id).toBe('deferred');
      if (entry.status !== 'deferred') continue;
      // FIX-SVC-007 D-10: the needs-person and refused-completion records wait for OD-W8-12
      expect(entry.blockedBy, entry.id).toMatch(
        entry.table === 'service.needs_person_records' ||
          entry.table === 'service.refused_completions'
          ? /OD-W8-12/
          : /OD-W5-11/,
      );
    }
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of service) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
