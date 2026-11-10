import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import {
  boundaryFindings,
  captureSwitchFindings,
  gatedCallFindings,
  importFindings,
} from './boundary-scan.test-support.js';

/**
 * Mechanical guards for the rules FIX-FUL-001 asks later changes to keep (decisions D-11, D-13, D-9):
 * the architecture suite checks imports across the workspace, these check the SQL text and the
 * retention hand-offs, which it cannot see. They scan ALL of `src/`, not one directory.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

describe('FIX-FUL-001 D-11: the source touches only the fulfillment schema', () => {
  test('the whole of src is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(20);
    expect(sources.some((s) => s.name.startsWith('domain/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('infrastructure/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('contracts/'))).toBe(true);
  });

  test('no source names another schema, changes the search_path or touches a table outside fulfillment', () => {
    for (const { name, text } of sources) expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the sources import only own modules, the platform and node:crypto', () => {
    for (const { name, text } of sources) {
      const layer = /^(application|contracts|policies)\//.test(name) ? 'application' : 'inner';
      expect(importFindings(text, layer), name).toEqual([]);
    }
  });

  test('the scan sees what it must: probes with a quoted identifier, a search_path change and a plain foreign table', () => {
    // the probes are assembled so that this file holds no foreign-schema literal itself
    const asSource = (sql: string) => `const q = \`${sql}\`;`;
    const stmt = (verb: string, schema: string, table: string, quoted = false) =>
      quoted ? `${verb} "${schema}"."${table}"` : `${verb} ${schema}.${table}`;
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'identity', 'users', true))),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('UPDATE', 'supply', 'technicians', true)))).not.toEqual(
      [],
    );
    expect(boundaryFindings(asSource(`SET LOCAL search_path TO identity`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'supply', 'technicians')))).not.toEqual(
      [],
    );
    expect(boundaryFindings(asSource(`DELETE FROM  platform . audit_events`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'fulfillment', 'assignments')))).toEqual(
      [],
    );
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'fulfillment', 'assignments', true))),
    ).toEqual([]);
    expect(importFindings("import x from 'pg';")).toEqual(['pg']);
    expect(importFindings("import x from '@fixora/domain-marketplace-supply';")).not.toEqual([]);
  });
});

describe('FIX-FUL-001 D-9: nothing writes a position or an ETA before OD-W4-05 and OD-W4-06', () => {
  const callers = sources.filter(
    (s) =>
      !/(operational-location-repository|eta-record-repository|aggregates\/model)\.ts$/.test(
        s.name,
      ),
  );

  test('no non-test source calls upsertLocation or appendEta, and none passes the capture switch', () => {
    for (const { name, text } of callers) {
      expect(gatedCallFindings(text), name).toEqual([]);
      if (!name.endsWith('operational-location-repository.ts')) {
        expect(captureSwitchFindings(text), name).toEqual([]);
      }
    }
  });

  test('the scan sees a caller', () => {
    expect(gatedCallFindings('await repo.upsertLocation(tx, input);')).toEqual(['upsertLocation']);
    expect(gatedCallFindings('await etaRecordRepository.appendEta (tx, x);')).toEqual([
      'appendEta',
    ]);
    expect(
      captureSwitchFindings('createOperationalLocationRepository({ captureDecided: true })'),
    ).toEqual(['captureDecided']);
    expect(gatedCallFindings('const { upsertLocation } = repo;')).toEqual(['upsertLocation']);
    expect(gatedCallFindings('const f = repo.appendEta;')).toEqual(['appendEta']);
    expect(gatedCallFindings('// upsertLocation( is mentioned in a comment')).toEqual([]);
  });
});

describe('FIX-FUL-001 D-13: expiry of the idempotency key and of the position', () => {
  /**
   * Both tables need a retention class (FD-14 statement 8 for the key; OD-W4-05 for the position).
   * Registering them is FIX-FUL-004's (the key) and the requirement that decides OD-W4-05 (the
   * position). Until then they are named here as pending; the day the retention registry
   * registers one, this test fails until its entry is removed, and a registered table cannot also
   * be pending. HONEST LIMIT: this list cannot detect FIX-FUL-004 never registering. That
   * obligation is carried by the FIX-FUL-004 hand-off in the plan, not by this test.
   */
  const PENDING_EXPIRY = [
    'fulfillment.aggregate_operations',
    'fulfillment.technician_operational_locations',
  ] as const;
  const registered = new Set(RETENTION_CLASSES.map((entry) => entry.table));

  test('a pending table is not yet registered, and a registered one is not pending', () => {
    for (const table of PENDING_EXPIRY) {
      expect(registered.has(table), `${table} is registered: delete it from PENDING_EXPIRY`).toBe(
        false,
      );
    }
  });

  test('the precedent is registered and the pending list is exactly the two tables', () => {
    expect(RETENTION_CLASSES.filter((e) => e.table === 'supply.aggregate_operations')).toHaveLength(
      1,
    );
    expect([...PENDING_EXPIRY]).toEqual([
      'fulfillment.aggregate_operations',
      'fulfillment.technician_operational_locations',
    ]);
  });
});
