import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { boundaryFindings, importFindings } from './boundary-scan.test-support.js';

/**
 * Mechanical guards for the rules FIX-OPS-001 asks later changes to keep (decision D-20; AC-4): the
 * architecture suite checks imports across the workspace, these check the SQL text it cannot see.
 * They scan ALL of `src/`, not one directory.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

describe('FIX-OPS-001 D-20: the source touches only the operations schema', () => {
  test('the whole of src is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(13);
    expect(sources.some((s) => s.name.startsWith('domain/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('infrastructure/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('contracts/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('application/'))).toBe(true);
  });

  test('no source names another schema, changes the search_path or touches a table outside operations', () => {
    for (const { name, text } of sources) expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the sources import only own modules, the platform and node:crypto', () => {
    for (const { name, text } of sources) expect(importFindings(text, name), name).toEqual([]);
  });

  test('the scan sees what it must: probes with a quoted identifier, a search_path change and a plain foreign table', () => {
    // the probes are assembled so that this file holds no foreign-schema literal itself
    const asSource = (sql: string) => `const q = \`${sql}\`;`;
    const stmt = (verb: string, schema: string, table: string, quoted = false) =>
      quoted ? `${verb} "${schema}"."${table}"` : `${verb} ${schema}.${table}`;
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'identity', 'users', true))),
    ).not.toEqual([]);
    expect(
      boundaryFindings(asSource(stmt('UPDATE', 'fulfillment', 'service_requests'))),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(`SET LOCAL search_path TO identity`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'service', 'work_orders')))).not.toEqual(
      [],
    );
    expect(boundaryFindings(asSource(`INSERT INTO  platform . audit_events`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'operations', 'ops_cases')))).toEqual(
      [],
    );
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'operations', 'ops_cases', true))),
    ).toEqual([]);
    expect(importFindings("import x from 'pg';")).toEqual(['pg']);
    // G-OPS-001-1: the held report's platform packages are allowed in the application layer and
    // its composition entry only; the domain model and the repositories stay refused
    const audit = "import { recordAuditEvent } from '@fixora/platform-audit';";
    expect(importFindings(audit, 'infrastructure/repositories/ops-case-repository.ts')).toEqual([
      '@fixora/platform-audit',
    ]);
    expect(importFindings(audit, 'domain/aggregates/model.ts')).toEqual(['@fixora/platform-audit']);
    expect(importFindings(audit, 'contracts/public.ts')).toEqual(['@fixora/platform-audit']);
    expect(importFindings(audit)).toEqual(['@fixora/platform-audit']);
    expect(importFindings(audit, 'application/commands/erasure-held-report.ts')).toEqual([]);
    expect(importFindings(audit, 'contracts/application.ts')).toEqual([]);
    expect(
      importFindings("import x from '@fixora/domain-fulfillment';", 'application/commands/x.ts'),
    ).toEqual(['@fixora/domain-fulfillment']);
    expect(importFindings("import x from '@fixora/domain-fulfillment';")).not.toEqual([]);
    expect(importFindings("import '@fixora/domain-fulfillment';")).toEqual([
      '@fixora/domain-fulfillment',
    ]);
    expect(importFindings("const m = await import('@fixora/domain-fulfillment');")).toEqual([
      '@fixora/domain-fulfillment',
    ]);
    // template-literal and double-quoted specifiers are seen too
    expect(importFindings('const m = await import(`pg`);')).toEqual(['pg']);
    expect(importFindings('import x from "pg";')).toEqual(['pg']);
    expect(importFindings('import "@fixora/domain-engagement";')).toEqual([
      '@fixora/domain-engagement',
    ]);
    expect(
      importFindings(
        'const m = await import("@fixora/platform-audit");',
        'infrastructure/repositories/ops-case-repository.ts',
      ),
    ).toEqual(['@fixora/platform-audit']);
    expect(
      importFindings('import x from "@fixora/platform-audit";', 'contracts/application.ts'),
    ).toEqual([]);
    expect(
      importFindings(
        'import x from "@fixora/platform-audit";',
        'application/commands/erasure-held-report.ts',
      ),
    ).toEqual([]);
    // no over-match: a method named from or import, a word in a string, a computed specifier
    expect(importFindings("const a = Array.from('abc'); const b = loader.import('pg');")).toEqual(
      [],
    );
    expect(importFindings("const reimport = 1; const s = 'imported';")).toEqual([]);
    expect(importFindings('const m = await import(`${name}`);')).toEqual([]);
    expect(importFindings("import { a } from './own.js';")).toEqual([]);
  });
});
