import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { boundaryFindings, importFindings } from './boundary-scan.test-support.js';

/**
 * Mechanical guards for the rules FIX-COM-001 asks later changes to keep (decision D-21; AC-5): the
 * architecture suite checks imports across the workspace, these check the SQL text it cannot see.
 * They scan ALL of `src/`, not one directory.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

describe('FIX-COM-001 D-21: the source touches only the commerce schema', () => {
  test('the whole of src is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(13);
    expect(sources.some((s) => s.name.startsWith('domain/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('infrastructure/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('contracts/'))).toBe(true);
  });

  test('no source names another schema, changes the search_path or touches a table outside commerce', () => {
    for (const { name, text } of sources) expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the sources import only own modules, @fixora/money, the platform (payments root entry included) and node:crypto', () => {
    for (const { name, text } of sources) expect(importFindings(text), name).toEqual([]);
  });

  test('the scan sees what it must: probes with a quoted identifier, a search_path change and a plain foreign table', () => {
    // the probes are assembled so that this file holds no foreign-schema literal itself
    const asSource = (sql: string) => `const q = \`${sql}\`;`;
    const stmt = (verb: string, schema: string, table: string, quoted = false) =>
      quoted ? `${verb} "${schema}"."${table}"` : `${verb} ${schema}.${table}`;
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'service', 'scope_versions', true))),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('UPDATE', 'identity', 'users', true)))).not.toEqual([]);
    expect(boundaryFindings(asSource(`SET LOCAL search_path TO service`))).not.toEqual([]);
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'supply', 'organizations'))),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(`INSERT INTO  platform . audit_events`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'commerce', 'payments')))).toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'commerce', 'payments', true)))).toEqual(
      [],
    );
    expect(importFindings("import x from 'pg';")).toEqual(['pg']);
    expect(importFindings("import x from '@fixora/domain-service-execution';")).not.toEqual([]);
    expect(importFindings("import { money } from '@fixora/money';")).toEqual([]);
    // FIX-COM-006: the payments port's root entry, never its test-only entry
    expect(
      importFindings("import { isPaymentProviderFact } from '@fixora/platform-payments';"),
    ).toEqual([]);
    expect(
      importFindings("import { testPaymentFact } from '@fixora/platform-payments/testing';"),
    ).not.toEqual([]);
  });
});
