import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { boundaryFindings, importFindings } from './boundary-scan.test-support.js';

/**
 * Mechanical guards for the rules FIX-SVC-001 asks later changes to keep (decision D-21; AC-3): the
 * architecture suite checks imports across the workspace, these check the SQL text it cannot see.
 * They scan ALL of `src/`, not one directory.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

describe('FIX-SVC-001 D-21: the source touches only the service schema', () => {
  test('the whole of src is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(14);
    expect(sources.some((s) => s.name.startsWith('domain/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('infrastructure/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('contracts/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('application/'))).toBe(true);
  });

  test('no source names another schema, changes the search_path or touches a table outside service', () => {
    for (const { name, text } of sources) expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the sources import only own modules, the allowed platform packages and node:crypto', () => {
    for (const { name, text } of sources) expect(importFindings(text), name).toEqual([]);
  });

  test('the scan sees what it must: probes with a quoted identifier, a search_path change and a plain foreign table', () => {
    // the probes are assembled so that this file holds no foreign-schema literal itself
    const asSource = (sql: string) => `const q = \`${sql}\`;`;
    const stmt = (verb: string, schema: string, table: string, quoted = false) =>
      quoted ? `${verb} "${schema}"."${table}"` : `${verb} ${schema}.${table}`;
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'fulfillment', 'assignments', true))),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('UPDATE', 'identity', 'users', true)))).not.toEqual([]);
    expect(boundaryFindings(asSource(`SET LOCAL search_path TO fulfillment`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'supply', 'technicians')))).not.toEqual(
      [],
    );
    expect(boundaryFindings(asSource(`INSERT INTO  platform . audit_events`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'service', 'work_orders')))).toEqual([]);
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'service', 'work_orders', true))),
    ).toEqual([]);
    expect(importFindings("import x from 'pg';")).toEqual(['pg']);
    expect(importFindings("import x from '@fixora/domain-marketplace-fulfillment';")).not.toEqual(
      [],
    );
  });
});
