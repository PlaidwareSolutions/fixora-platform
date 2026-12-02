import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * FIX-INT-001 decision D-15 (OD-W9-21 A, OD-W9-14, FD-14 statement 8): every table the
 * intelligence migration creates has exactly one retention class, owned by this package and
 * deferred, so nothing in the schema is ever expired by the job until a reviewed registry change
 * activates its class. The person-linked classes name FIX-INT-004's deletion paths. HONEST LIMIT:
 * this test cannot detect the idempotency-key class never being activated; the withdrawal and
 * erasure paths the reasons name are FIX-INT-004's, proved by `evaluation-consumers` and
 * `erasure` integration suites.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// the foundation and the FIX-INT-004 tables; found by name, so a renumbering does not break this
const files = readdirSync(migrations).filter((name) => /^\d{4}_intelligence-.*\.sql$/.test(name));
const sql = files.map((name) => readFileSync(`${migrations}${name}`, 'utf8')).join('\n');
const tables = [...sql.matchAll(/^CREATE TABLE (intelligence\.[a-z_]+) \(/gm)].map(
  (m) => m[1] ?? '',
);
const intelligence = RETENTION_CLASSES.filter((entry) => entry.table.startsWith('intelligence.'));
const PERSON_LINKED = [
  'intelligence.model_evaluations',
  'intelligence.experiment_assignments',
  'intelligence.evaluation_links',
];
/** FIX-INT-004 D-13: the record that a person was erased; kept, as the other domains' tombstones. */
const TOMBSTONES = ['intelligence.erasure_intents'];
/** Review M-1: no person column, but each row names a canonical event that names a person. */
const PSEUDONYMOUS = ['intelligence.analytics_facts', 'intelligence.metric_value_sources'];

describe('FIX-INT-001 D-15: one deferred retention class per intelligence table', () => {
  test('the migrations create the eleven tables', () => {
    expect(files).toHaveLength(2);
    expect(tables).toHaveLength(11);
  });

  test('every table has exactly one class, and every intelligence class names a table of the migration', () => {
    for (const table of tables) {
      expect(
        intelligence.filter((entry) => entry.table === table),
        table,
      ).toHaveLength(1);
    }
    expect(intelligence.map((entry) => entry.table).sort()).toEqual([...tables].sort());
  });

  test('every intelligence class is deferred, owned by this package and blocked by its decision', () => {
    for (const entry of intelligence) {
      expect(entry.status, entry.id).toBe('deferred');
      expect(entry.owner, entry.id).toBe('@fixora/domain-intelligence');
      expect(entry.id, entry.id).toMatch(/^intelligence-/);
      if (entry.status !== 'deferred') continue;
      if (entry.table === 'intelligence.aggregate_operations') {
        expect(entry.blockedBy, entry.id).toMatch(/FIX-INT-002/);
        continue;
      }
      expect(entry.blockedBy, entry.id).toMatch(/OD-W9-21/);
      expect(entry.reason, entry.id).toContain(
        'Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts',
      );
    }
  });

  test('the person-linked and pseudonymous classes name the FIX-INT-004 deletion paths; the others hold no person', () => {
    for (const entry of intelligence) {
      if (entry.status !== 'deferred' || entry.table === 'intelligence.aggregate_operations') {
        continue;
      }
      if (PERSON_LINKED.includes(entry.table)) {
        expect(entry.reason, entry.id).toMatch(
          /Person-linked[\s\S]*erasure pass \(ADR-0017 phase 3/,
        );
        expect(entry.classification, entry.id).toBe('CONFIDENTIAL');
      } else if (TOMBSTONES.includes(entry.table)) {
        expect(entry.reason, entry.id).toMatch(/tombstone[\s\S]*erased[\s\S]*kept/);
        expect(entry.classification, entry.id).toBe('CONFIDENTIAL');
      } else if (PSEUDONYMOUS.includes(entry.table)) {
        expect(entry.reason, entry.id).toMatch(
          /Pseudonymous[\s\S]*FIX-INT-004[\s\S]*ADR-0017[\s\S]*CONSENT_WITHDRAWN[\s\S]*deleteBySourceEvents/,
        );
        expect(entry.classification, entry.id).toBe('CONFIDENTIAL');
      } else {
        expect(entry.reason, entry.id).toMatch(/holds no person/);
      }
    }
    const evaluation = intelligence.find((e) => e.table === 'intelligence.model_evaluations');
    for (const table of ['intelligence.model_evaluations', 'intelligence.evaluation_links']) {
      const entry = intelligence.find((e) => e.table === table);
      expect(entry?.status === 'deferred' ? entry.reason : '', table).toMatch(
        /withdrawal consumer \(CONSENT_WITHDRAWN\) deletes them at once/,
      );
    }
    expect(evaluation?.status === 'deferred' ? evaluation.reason : '').toMatch(/OD-W9-14/);
  });

  test('each class carries the classification of its table comment', () => {
    for (const entry of intelligence) {
      const comment = new RegExp(
        `COMMENT ON TABLE ${entry.table.replace('.', '\\.')} IS '([A-Z]+):`,
      ).exec(sql)?.[1];
      expect(entry.classification, entry.id).toBe(comment);
    }
  });
});
