import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  boundaryFindings,
  importFindings,
  importFindingsFor,
} from './boundary-scan.test-support.js';

/**
 * Mechanical guards for the rules FIX-INT-001 asks later changes to keep (decision D-19; AC-4;
 * invariant 1): the architecture suite checks imports across the workspace, these check the SQL
 * text it cannot see. They scan ALL of `src/`, not one directory: no source reads or writes another
 * domain's tables, so analytics can never touch transactional truth.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

describe('FIX-INT-001 D-19: the source touches only the intelligence schema', () => {
  test('the whole of src is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(14);
    expect(sources.some((s) => s.name.startsWith('domain/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('infrastructure/'))).toBe(true);
    expect(sources.some((s) => s.name.startsWith('contracts/'))).toBe(true);
  });

  test('no source names another schema, changes the search_path or touches a table outside intelligence', () => {
    for (const { name, text } of sources) expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the sources import only own modules, the platform and node:crypto', () => {
    for (const { name, text } of sources) expect(importFindingsFor(name, text), name).toEqual([]);
  });

  test('FIX-INT-002 D-13: only the application layer may import the audit writer, permissions and telemetry', () => {
    const audit = "import { recordAuditEvent } from '@fixora/platform-audit';";
    expect(importFindingsFor('application/commands/x.ts', audit)).toEqual([]);
    expect(importFindingsFor('contracts/application.ts', audit)).toEqual([]);
    expect(importFindingsFor('infrastructure/repositories/x.ts', audit)).toEqual([
      '@fixora/platform-audit',
    ]);
    expect(importFindingsFor('domain/state-machines/x.ts', audit)).toEqual([
      '@fixora/platform-audit',
    ]);
    expect(importFindingsFor('contracts/public.ts', audit)).toEqual(['@fixora/platform-audit']);
    // FIX-INT-004 D-15: the application layer runs under the outbox, the marker and the scheduler
    const outbox = "import '@fixora/platform-outbox';";
    expect(importFindingsFor('application/commands/x.ts', outbox)).toEqual([]);
    expect(importFindingsFor('infrastructure/repositories/x.ts', outbox)).not.toEqual([]);
    expect(importFindingsFor('domain/state-machines/x.ts', outbox)).not.toEqual([]);
    for (const other of ["import '@fixora/platform-queue';", "import '@fixora/domain-growth';"]) {
      expect(importFindingsFor('application/commands/x.ts', other)).not.toEqual([]);
    }
  });

  test('the scan sees what it must: probes with a quoted identifier, a search_path change and a plain foreign table', () => {
    // the probes are assembled so that this file holds no foreign-schema literal itself
    const asSource = (sql: string) => `const q = \`${sql}\`;`;
    const stmt = (verb: string, schema: string, table: string, quoted = false) =>
      quoted ? `${verb} "${schema}"."${table}"` : `${verb} ${schema}.${table}`;
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'diagnosis', 'ai_analyses', true))),
    ).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('UPDATE', 'identity', 'users', true)))).not.toEqual([]);
    expect(boundaryFindings(asSource(`SET LOCAL search_path TO diagnosis`))).not.toEqual([]);
    expect(boundaryFindings(asSource(stmt('SELECT 1 FROM', 'platform', 'outbox')))).not.toEqual([]);
    expect(boundaryFindings(asSource(`INSERT INTO  growth . campaigns`))).not.toEqual([]);
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'intelligence', 'analytics_facts'))),
    ).toEqual([]);
    expect(
      boundaryFindings(asSource(stmt('SELECT 1 FROM', 'intelligence', 'analytics_facts', true))),
    ).toEqual([]);
    expect(importFindings("import x from 'pg';")).toEqual(['pg']);
    expect(importFindings("import x from '@fixora/domain-diagnosis-ai';")).not.toEqual([]);
    expect(importFindings("import { recordAuditEvent } from '@fixora/platform-audit';")).toEqual([
      '@fixora/platform-audit',
    ]);
    expect(importFindings("import '@fixora/domain-growth';")).toEqual(['@fixora/domain-growth']);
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
