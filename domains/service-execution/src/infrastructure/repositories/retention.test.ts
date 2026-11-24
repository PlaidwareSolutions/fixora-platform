import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-SVC-001 decision D-14 (OD-W5-11, FD-14 statement 8): every table the service migration creates
 * has exactly one retention class, owned by this package and deferred, so nothing in the schema is
 * ever expired by the job until a reviewed registry change activates its class. The idempotency
 * key's 30 days are decided but dark until FIX-SVC-004 binds its operation. HONEST LIMIT: this test
 * cannot detect FIX-SVC-004 never activating that class; the obligation is the FIX-SVC-004 hand-off
 * of the plan (section 7).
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

describe('FIX-SVC-001 D-14: one deferred retention class per service table', () => {
  test('the migrations create the thirteen tables (the rejection-path migration adds the choices)', () => {
    expect(tables).toHaveLength(13);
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

  test('every service class is deferred, owned by this package and blocked by its decision', () => {
    for (const entry of service) {
      expect(entry.status, entry.id).toBe('deferred');
      expect(entry.owner, entry.id).toBe('@fixora/domain-service-execution');
      expect(entry.id, entry.id).toMatch(/^service-/);
      if (entry.status !== 'deferred') continue;
      expect(entry.blockedBy, entry.id).toMatch(
        entry.table === 'service.aggregate_operations' ? /FIX-SVC-004/ : /OD-W5-11/,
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
