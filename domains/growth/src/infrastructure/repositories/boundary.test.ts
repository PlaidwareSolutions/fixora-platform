import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { boundaryFindings, importFindings } from './boundary-scan.test-support.js';

/**
 * Mechanical guards for the rules FIX-GROW-001 asks later changes to keep (decision D-20; AC-4):
 * the architecture suite checks imports across the workspace, these check the SQL text it cannot
 * see. They scan ALL of `src/`, not one directory.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

describe('FIX-GROW-001 D-20: the source touches only the growth schema', () => {
  test('the whole of src is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(15);
    expect(sources.some((s) => s.name.startsWith('domain/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('infrastructure/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('contracts/'))).toBe(true);
  });

  test('no source names another schema, changes the search_path or touches a table outside growth', () => {
    for (const { name, text } of sources) expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the sources import only own modules, the platform and node:crypto', () => {
    for (const { name, text } of sources) expect(importFindings(text), name).toEqual([]);
  });

  test('the scan sees what it must: probes with a quoted identifier, a search_path change and a plain foreign table', () => {
    // the probes are assembled so that this file holds no foreign-schema literal itself
    const asSource = (sql: string) => `const q = \`${sql}\`;`;
    const stmt = (verb: string, schema: string, table: string, quoted = false) =>
      quoted ? `${verb} "${schema}"."${table}"` : `${verb} ${schema}.${table}`;
    expect(
      boundaryFindings(
        asSource(stmt('SELECT 1 FROM', 'identity', 'communication_preferences', true)),
      ),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('UPDATE', 'identity', 'users', true)))).not.toEqual([]);
    expect(boundaryFindings(asSource(`SET LOCAL search_path TO identity`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'home', 'properties')))).not.toEqual([]);
    expect(boundaryFindings(asSource(`INSERT INTO  engagement . notifications`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'growth', 'campaigns')))).toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'growth', 'campaigns', true)))).toEqual(
      [],
    );
    expect(importFindings("import x from 'pg';")).toEqual(['pg']);
    expect(importFindings("import x from '@fixora/domain-customer-identity';")).not.toEqual([]);
    expect(importFindings("import { enqueue } from '@fixora/platform-outbox';")).toEqual([
      '@fixora/platform-outbox',
    ]);
    expect(importFindings("import { recordAuditEvent } from '@fixora/platform-audit';")).toEqual(
      [],
    );
    expect(importFindings("import '@fixora/domain-engagement';")).toEqual([
      '@fixora/domain-engagement',
    ]);
    expect(importFindings("const m = await import('pg');")).toEqual(['pg']);
    expect(importFindings('const m = await import(`pg`);')).toEqual(['pg']);
    expect(importFindings('import x from "pg";')).toEqual(['pg']);
    // no over-match: a method named from or import, a word in a string, a computed specifier
    expect(importFindings("const a = Array.from('abc'); const b = loader.import('pg');")).toEqual(
      [],
    );
    expect(importFindings("const reimport = 1; const s = 'imported';")).toEqual([]);
    expect(importFindings('const m = await import(`${name}`);')).toEqual([]);
    expect(importFindings("import { a } from './own.js';")).toEqual([]);
  });
});
