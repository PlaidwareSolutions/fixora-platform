import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-DIAG-008 AC-09 (ADR-0011 S4 and E1; the safety-escalated consumer's precedent): the Trust &
 * Risk deletion consumer, sweep and decision repository read and write only the `risk` schema and
 * import no Diagnosis package. The intent arrives as an event; the answer leaves as an event; no
 * table of the deleting domain is named. A mutation case shows the scan flags an injected foreign
 * statement in each verb, so a pass is not vacuous.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = [
  join(HERE, 'deletion-protocol.ts'),
  join(HERE, '..', '..', 'infrastructure', 'repositories', 'deletion-decision-repository.ts'),
];

const specifiersOf = (source: string): string[] =>
  [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
const reachesDiagnosis = (specifier: string): boolean =>
  /domain-diagnosis(-ai)?(\/|$)/.test(specifier) || /(^|\/)diagnosis-ai(\/|$)/.test(specifier);

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Schema-qualified tables named after a SQL verb, other than `risk`, in code (comments stripped). */
export function foreignTables(source: string): string[] {
  const found: string[] = [];
  for (const match of stripComments(source).matchAll(
    /\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+([a-z_]+)\.([a-z_]+)/gi,
  )) {
    if (match[1]?.toLowerCase() !== 'risk') found.push(`${match[1] ?? ''}.${match[2] ?? ''}`);
  }
  return found;
}

describe('FIX-DIAG-008 AC-09: the deletion protocol of Trust & Risk touches only its own schema', () => {
  test('the scan flags a foreign statement in every verb (it can fail)', () => {
    // built from parts so this file itself holds no literal foreign-schema statement
    const foreign = (schema: string, table: string): string => `${schema}.${table}`;
    const diagnosis = (table: string): string => foreign('diagnosis', table);
    const identity = (table: string): string => foreign('identity', table);
    for (const sql of [
      `SELECT 1 FROM ${diagnosis('media_assets')}`,
      `UPDATE ${diagnosis('deletion_intents')} SET state = 1`,
      `INSERT INTO ${diagnosis('deletion_intents')} (a) VALUES (1)`,
      `DELETE FROM ${diagnosis('media_assets')} JOIN ${identity('users')} ON true`,
      `TRUNCATE TABLE ${identity('users')}`,
    ]) {
      expect(foreignTables(sql).length, sql).toBeGreaterThan(0);
    }
    expect(
      foreignTables('SELECT 1 FROM risk.deletion_decisions JOIN risk.retention_holds ON true'),
    ).toEqual([]);
    expect(
      foreignTables(`// FROM ${diagnosis('media_assets')} in a comment\nconst x = 'risk.y';`),
    ).toEqual([]);
  });

  test('neither file names a table outside risk and neither imports a Diagnosis package', () => {
    for (const file of FILES) {
      const source = readFileSync(file, 'utf8');
      expect(foreignTables(source), file).toEqual([]);
      expect(source, file).toMatch(/risk\./); // the scan reads something
      expect(specifiersOf(source).filter(reachesDiagnosis), file).toEqual([]);
    }
  });

  test('the consumer keeps no state of its own besides the decision rows: every write is to risk.deletion_decisions', () => {
    const repository = readFileSync(FILES[1] ?? '', 'utf8');
    const writes = [
      ...stripComments(repository).matchAll(/\b(?:INSERT INTO|UPDATE)\s+([a-z_.]+)/g),
    ].map((m) => m[1]);
    expect(new Set(writes)).toEqual(new Set(['risk.deletion_decisions']));
  });
});
