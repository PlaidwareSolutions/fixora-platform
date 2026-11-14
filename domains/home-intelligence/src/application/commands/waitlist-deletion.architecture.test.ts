import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-HOME-007 AC-05 (ADR-0011 S4 and E1; Constitution: no cross-domain table access or
 * repository/infrastructure import): the Home waitlist deletion protocol reads and writes only the
 * `home` schema and imports no other domain's package. Trust & Risk's answer arrives as an event
 * (typed from `@fixora/event-types`); the hold check is Trust & Risk's own consumer. A mutation case
 * shows the scan flags an injected foreign statement in each verb and an injected domain import, so a
 * pass is not vacuous.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = [
  join(HERE, 'waitlist-deletion-operations.ts'),
  join(HERE, 'waitlist-deletion-consumers.ts'),
  join(HERE, 'waitlist-deletion-events.ts'),
  join(HERE, '..', '..', 'infrastructure', 'repositories', 'waitlist-deletion-repository.ts'),
  join(HERE, '..', '..', 'domain', 'value-objects', 'waitlist-deletion.ts'),
];

const specifiersOf = (source: string): string[] =>
  [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
/** Another domain's package (or a path into one), by any spelling. */
const reachesOtherDomain = (specifier: string): boolean =>
  (specifier.includes('@fixora/domain-') && !specifier.includes('domain-home-intelligence')) ||
  /(^|\/)(customer-identity|trust-risk|diagnosis-ai|marketplace-[a-z]+)(\/|$)/.test(specifier);

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Schema-qualified tables named after a SQL verb, other than `home`, in code (comments stripped). */
export function foreignTables(source: string): string[] {
  const found: string[] = [];
  for (const match of stripComments(source).matchAll(
    /\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+"?([a-z_]+)"?\."?([a-z_]+)"?/gi,
  )) {
    if (match[1]?.toLowerCase() !== 'home') found.push(`${match[1] ?? ''}.${match[2] ?? ''}`);
  }
  return found;
}

describe('FIX-HOME-007 AC-05: the waitlist deletion protocol touches only the home schema', () => {
  test('the scan flags a foreign statement in every verb and a foreign domain import (it can fail)', () => {
    // built from parts so this file itself holds no literal foreign-schema statement
    const foreign = (schema: string, table: string): string => `${schema}.${table}`;
    for (const sql of [
      `SELECT 1 FROM ${foreign('risk', 'retention_holds')}`,
      `UPDATE ${foreign('identity', 'users')} SET a = 1`,
      `INSERT INTO ${foreign('diagnosis', 'deletion_intents')} (a) VALUES (1)`,
      `DELETE FROM home.waitlist_entries JOIN ${foreign('identity', 'consents')} ON true`,
      `TRUNCATE TABLE ${foreign('risk', 'deletion_decisions')}`,
      // the quoted forms of a schema-qualified reference
      `SELECT 1 FROM ${foreign('"risk"', '"retention_holds"')}`,
      `UPDATE ${foreign('"identity"', 'users')} SET a = 1`,
      `DELETE FROM ${foreign('risk', '"deletion_decisions"')}`,
    ]) {
      expect(foreignTables(sql).length, sql).toBeGreaterThan(0);
    }
    expect(
      foreignTables(
        'SELECT 1 FROM home.waitlist_deletion_intents JOIN home.waitlist_entries ON true',
      ),
    ).toEqual([]);
    expect(
      foreignTables(`// FROM ${foreign('risk', 'x')} in a comment\nconst x = 'home.y';`),
    ).toEqual([]);
    // built from parts so this file itself names no other domain's package
    const scope = '@fixora/';
    const trust = 'trust';
    const customer = 'customer';
    for (const specifier of [
      `${scope}domain-${trust}-risk/application`,
      `${scope}domain-${customer}-identity`,
      `../../../${trust}-risk/src/infrastructure/repositories/x.js`,
    ]) {
      expect(reachesOtherDomain(specifier), specifier).toBe(true);
    }
    expect(reachesOtherDomain('@fixora/platform-events')).toBe(false);
    expect(reachesOtherDomain('@fixora/event-types')).toBe(false);
  });

  test('no file names a table outside home and none imports another domain', () => {
    for (const file of FILES) {
      const source = readFileSync(file, 'utf8');
      expect(foreignTables(source), file).toEqual([]);
      expect(specifiersOf(source).filter(reachesOtherDomain), file).toEqual([]);
    }
    expect(readFileSync(FILES[3] ?? '', 'utf8')).toMatch(/home\./); // the scan reads something
  });

  test('the repository writes only home.waitlist_deletion_intents and deletes only home.waitlist_entries', () => {
    const repository = stripComments(readFileSync(FILES[3] ?? '', 'utf8'));
    const writes = [...repository.matchAll(/\b(?:INSERT INTO|UPDATE)\s+([a-z_.]+)/g)].map(
      (m) => m[1],
    );
    expect(new Set(writes)).toEqual(new Set(['home.waitlist_deletion_intents']));
    const deletes = [...repository.matchAll(/\bDELETE FROM\s+([a-z_.]+)/g)].map((m) => m[1]);
    expect(deletes).toEqual(['home.waitlist_entries']);
  });
});
