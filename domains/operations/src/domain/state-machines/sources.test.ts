import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { stripComments } from '../../infrastructure/repositories/boundary-scan.test-support.js';

/**
 * FIX-OPS-003 plan D-1 and D-11: the machine, duty and invariant modules are pure. They import only
 * `@fixora/platform-errors` and modules of the domain layer (no `node:` module, no database, no
 * repository, no application code, no other domain, no vendor), read no clock and name no timeline
 * (invariant 4). And no non-test source outside the machines writes a state literal: every state a
 * command saves comes from a machine operation (section 5: controllers MUST NOT set status fields).
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const PURE = [
  'domain/state-machines/machine.ts',
  'domain/state-machines/case-machine.ts',
  'domain/state-machines/manual-action-machine.ts',
  'domain/state-machines/separation-of-duties.ts',
  'domain/state-machines/invariants.ts',
  'domain/errors/operations-rule-errors.ts',
];
const read = (file: string): string => readFileSync(`${SRC}${file}`, 'utf8');

/** Every module specifier of a source: static, side-effect, dynamic, re-export and `require`. */
function specifiers(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?[^'"`;]*?\bfrom\s*['"`]([^'"`]+)['"`]/g,
    /\bimport\s*['"`]([^'"`]+)['"`]/g,
    /\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /\bexport\s+[^'"`;]*?\bfrom\s*['"`]([^'"`]+)['"`]/g,
    /\brequire\s*\(\s*['"`]([^'"`]+)['"`]/g,
  ];
  for (const pattern of patterns) for (const m of code.matchAll(pattern)) found.push(m[1] ?? '');
  return found;
}

/** The specifiers of `file` a pure module may not use. */
function impureFindings(source: string, file: string): string[] {
  const directory = file.split('/').slice(0, -1);
  return specifiers(source).filter((spec) => {
    if (spec === '@fixora/platform-errors') return false;
    if (!spec.startsWith('.')) return true;
    const parts = [...directory];
    for (const segment of spec.split('/')) {
      if (segment === '..') parts.pop();
      else if (segment !== '.') parts.push(segment);
    }
    return parts[0] !== 'domain';
  });
}

describe('the pure modules have no IO', () => {
  test('every pure module exists and is scanned', () => {
    for (const file of PURE) expect(read(file).length, file).toBeGreaterThan(0);
  });

  test.each(PURE)('%s imports only @fixora/platform-errors and the domain layer', (file) => {
    expect(impureFindings(read(file), file)).toEqual([]);
  });

  test.each(PURE)('%s reads no clock, no randomness, no environment and no timeline', (file) => {
    const code = stripComments(read(file));
    expect(code).not.toMatch(
      /\bnew Date\(\s*\)|Date\.now\(|Math\.random\(|process\.|performance\./,
    );
    expect(code).not.toMatch(/timeline/i);
  });

  test('the scan sees what it must: probes of every import form and of a clock', () => {
    const file = 'domain/state-machines/x.ts';
    expect(impureFindings("import { Pool } from 'pg';", file)).toEqual(['pg']);
    expect(impureFindings("import 'node:fs';", file)).toEqual(['node:fs']);
    expect(impureFindings("const m = await import('node:crypto');", file)).toEqual(['node:crypto']);
    expect(impureFindings("export { x } from '@fixora/platform-database';", file)).toEqual([
      '@fixora/platform-database',
    ]);
    expect(
      impureFindings("const r = require('../../infrastructure/repositories/sql.js');", file),
    ).toEqual(['../../infrastructure/repositories/sql.js']);
    expect(
      impureFindings("import { a } from '../../application/commands/runtime.js';", file),
    ).toEqual(['../../application/commands/runtime.js']);
    expect(impureFindings("import type { T } from '../aggregates/model.js';", file)).toEqual([]);
    expect(impureFindings("import { AppError } from '@fixora/platform-errors';", file)).toEqual([]);
    // a comment hides nothing and reveals nothing
    expect(impureFindings("// import x from 'pg';\nconst a = 1;", file)).toEqual([]);
  });
});

describe('section 5: no source outside the machines writes a state literal', () => {
  const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((name) => name.replaceAll('\\', '/'))
    .filter(
      (name) =>
        name.endsWith('.ts') &&
        !/\.(test|test-support)\.ts$/.test(name) &&
        !name.startsWith('domain/state-machines/'),
    );
  const WRITE = /\bstate\s*[:=]\s*['"`][A-Z][A-Z_]+['"`]/;

  test('the whole of src outside the machines is scanned', () => {
    expect(sources.length).toBeGreaterThanOrEqual(20);
    expect(sources).toContain('application/commands/case-commands.ts');
  });

  test.each(sources.map((s) => [s]))('%s', (name) => {
    expect(stripComments(readFileSync(`${SRC}${name}`, 'utf8'))).not.toMatch(WRITE);
  });

  test('the probe sees a literal state write', () => {
    expect("runtime.cases.saveCase(tx, { id, version, state: 'CLOSED' })").toMatch(WRITE);
    expect("change.state = 'SUCCEEDED'").toMatch(WRITE);
    expect("c.state !== 'CLOSED'").not.toMatch(WRITE);
  });
});
