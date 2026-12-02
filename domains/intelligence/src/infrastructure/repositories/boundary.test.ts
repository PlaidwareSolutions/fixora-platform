import { readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  boundaryFindings,
  importFindings,
  importFindingsFor,
  stripComments,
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

/**
 * FIX-INT-005 (invariant 1, "analytics cannot mutate transactional domain truth"): no Intelligence
 * module, the application layer and the tests' support included, imports another domain: not its
 * command surface (`/application`), not any other entry, and not by a relative path that leaves
 * this package. The package declares no other domain as a dependency either, so no such import
 * could resolve.
 */
const everySource = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts'))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));
// an import, a dynamic import, a `require(...)` and a mocked module (`vi.mock('...')`)
const SPECIFIER =
  /(?:(?<![\w$.])(?:from\s*|import\s*(?:\(\s*)?)|\b(?:require|mock|doMock|importActual)\s*\(\s*)(['"`])([^'"`\n$]+)\1/g;
/** Imports of `source` at `name` that name another domain or leave `src/`. */
function foreignDomainImports(name: string, source: string): string[] {
  return [...stripComments(source).matchAll(SPECIFIER)]
    .map((m) => m[2] ?? '')
    .filter((specifier) =>
      specifier.startsWith('.')
        ? posix.normalize(posix.join(posix.dirname(name), specifier)).startsWith('..')
        : specifier.startsWith('@fixora/domain-') || /(^|\/)domains\//.test(specifier),
    );
}

describe('FIX-INT-005 invariant 1: no Intelligence module imports another domain', () => {
  test('every source and test file of the package is scanned', () => {
    expect(everySource.length).toBeGreaterThan(sources.length);
    expect(everySource.some((s) => s.name.startsWith('application/commands/'))).toBe(true);
  });

  test('no file imports a domain package or reaches out of the package by a relative path', () => {
    for (const { name, text } of everySource) {
      // this file holds the probes of the scans as sample text, and imports only what is above
      if (name === 'infrastructure/repositories/boundary.test.ts') continue;
      expect(foreignDomainImports(name, text), name).toEqual([]);
    }
  });

  test('the package depends on no other domain', () => {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
    ) as Record<string, Record<string, string> | undefined>;
    const declared = ['dependencies', 'devDependencies', 'peerDependencies'].flatMap((field) =>
      Object.keys(manifest[field] ?? {}),
    );
    expect(declared.length).toBeGreaterThan(5);
    expect(declared.filter((d) => d.startsWith('@fixora/domain-'))).toEqual([]);
  });

  test('the scan sees what it must: a command surface, a bare domain entry, a relative escape and a dynamic import', () => {
    const scope = '@fixora/';
    const from = (specifier: string) => `import { x } from '${specifier}';`;
    const at = 'application/commands/x.ts';
    for (const specifier of [
      `${scope}domain-diagnosis-ai/application`,
      `${scope}domain-marketplace-fulfillment`,
      `${scope}domain-commerce/events`,
      '../../../../commerce/src/contracts/application.js',
      '../../../../../domains/growth/src/index.js',
    ]) {
      expect(foreignDomainImports(at, from(specifier)), specifier).toEqual([specifier]);
    }
    expect(
      foreignDomainImports(at, `const m = await import('${scope}domain-growth/application');`),
    ).toHaveLength(1);
    expect(foreignDomainImports(at, `const m = require('${scope}domain-growth');`)).toHaveLength(1);
    expect(
      foreignDomainImports(at, `vi.mock('${scope}domain-commerce/application');`),
    ).toHaveLength(1);
    // own modules and the platform are not findings
    expect(foreignDomainImports(at, from('../../contracts/events.js'))).toEqual([]);
    expect(foreignDomainImports(at, from('./runtime.js'))).toEqual([]);
    expect(foreignDomainImports(at, from(`${scope}platform-outbox`))).toEqual([]);
    expect(foreignDomainImports('contracts/application.ts', from('../domain/x.js'))).toEqual([]);
  });
});
