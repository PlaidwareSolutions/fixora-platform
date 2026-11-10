import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

/**
 * Mechanical guards for the rules FIX-FUL-001 asks later changes to keep (decisions D-11, D-12,
 * D-13): the architecture suite checks imports across the workspace, these check the SQL text and
 * the retention hand-off, which it cannot see.
 */
const directory = fileURLToPath(new URL('.', import.meta.url));
const sources = readdirSync(directory)
  .filter((name) => name.endsWith('.ts') && !name.includes('.test'))
  .map((name) => ({ name, text: readFileSync(`${directory}${name}`, 'utf8') }));

describe('FIX-FUL-001 D-11: the repositories touch only the fulfillment schema', () => {
  test('the repository sources are all present', () => {
    expect(sources.length).toBeGreaterThanOrEqual(11);
  });

  test('no repository SQL names a table of another schema', () => {
    const other =
      /\b(identity|home|diagnosis|supply|risk|platform|commerce|service|engagement|growth|operations|intelligence|ecosystem)\.[a-z_]+/;
    for (const { name, text } of sources) {
      const sql = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const sqlLiterals = [...sql.matchAll(/`([^`]*)`|'([^'\n]*)'/g)].map(
        (m) => m[1] ?? m[2] ?? '',
      );
      for (const literal of sqlLiterals) {
        if (/\b(FROM|INTO|UPDATE|JOIN|DELETE)\b/i.test(literal)) {
          expect(literal, name).not.toMatch(other);
        }
      }
    }
  });

  test('every table a statement names is in the fulfillment schema', () => {
    for (const { name, text } of sources) {
      for (const match of text.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+([a-z_]+\.[a-z_]+)/g)) {
        expect(match[1], name).toMatch(/^fulfillment\./);
      }
    }
  });

  test('the sources import only own modules, the platform and node:crypto', () => {
    for (const { name, text } of sources) {
      for (const match of text.matchAll(/from '([^']+)'/g)) {
        const specifier = match[1] ?? '';
        expect(
          specifier.startsWith('.') ||
            specifier === 'node:crypto' ||
            /^@fixora\/(platform-database|platform-errors|shared-types)$/.test(specifier),
          `${name}: ${specifier}`,
        ).toBe(true);
      }
    }
  });
});

describe('FIX-FUL-001 D-13: the idempotency key expires after 30 days (FD-14 statement 8)', () => {
  /**
   * The expiry class of `fulfillment.aggregate_operations` is FIX-FUL-004's. Until it lands, the
   * table is named here as pending; the day the retention registry registers it, this test fails
   * until the pending entry is removed, and a registered table can never also be pending.
   */
  const PENDING_EXPIRY = ['fulfillment.aggregate_operations'] as const;
  const registered = new Set(RETENTION_CLASSES.map((entry) => entry.table));

  test('a pending table is not yet registered, and a registered one is not pending', () => {
    for (const table of PENDING_EXPIRY) {
      expect(registered.has(table), `${table} is registered: delete it from PENDING_EXPIRY`).toBe(
        false,
      );
    }
  });

  test('every aggregate_operations table in the registry or here is accounted for', () => {
    const supply = RETENTION_CLASSES.filter(
      (entry) => entry.table === 'supply.aggregate_operations',
    );
    expect(supply).toHaveLength(1);
    expect(PENDING_EXPIRY).toEqual(['fulfillment.aggregate_operations']);
  });
});
