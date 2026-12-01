import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  BLOB_TYPE,
  EXPECTED_COLUMN_LINES,
  SECRET_NAME,
  columnLines,
} from './secret-scan.test-support.js';

/**
 * AC-3 of FIX-ECO-001 (invariant 5; OD-W10-06 A; decision D-16), the static half: the migration
 * text declares no column named or typed to hold a secret value. The live half, over
 * `information_schema` and the shape CHECKs, is `schema.integration.test.ts`.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
const file = readdirSync(migrations).find((name) => name.endsWith('_ecosystem-foundation.sql'));
const sql = readFileSync(`${migrations}${file ?? 'missing'}`, 'utf8');
/** FIX-ECO-002 (D-5, D-14): the expand migration that adds columns to two of the tables. */
const added = readdirSync(migrations).find((name) =>
  name.endsWith('_ecosystem-application-columns.sql'),
);
/** FIX-ECO-004 (D-7, D-9, D-14): the expand migration of the delivery columns and the attention items. */
const deliveries = readdirSync(migrations).find((name) =>
  name.endsWith('_ecosystem-deliveries-and-attention.sql'),
);
/** FIX-ECO-005 (D-3): the expand migration of the attention item's resolution. */
const resolution = readdirSync(migrations).find((name) =>
  name.endsWith('_ecosystem-attention-resolution.sql'),
);
const addedSql = [added, deliveries, resolution]
  .map((name) => readFileSync(`${migrations}${name ?? 'missing'}`, 'utf8').replace(/--.*$/gm, ''))
  .join('\n');
const deliveriesSql = readFileSync(`${migrations}${deliveries ?? 'missing'}`, 'utf8');

/** Every `CREATE TABLE ecosystem.<t> ( ... );` body, comments removed. */
const bodies = [
  ...`${sql}\n${deliveriesSql}`.matchAll(
    /^CREATE TABLE (ecosystem\.[a-z_]+) \(\n([\s\S]*?)\n\);/gm,
  ),
].map((m) => ({ table: m[1] ?? '', body: (m[2] ?? '').replace(/--.*$/gm, '') }));
/** The first word and type of each column line (constraint lines start with CONSTRAINT or PRIMARY). */
const columns = bodies.flatMap(({ table, body }) =>
  [...body.matchAll(/^ {2}([a-z_]+) ([a-z ]+?)(?: NOT NULL| PRIMARY| DEFAULT| CONSTRAINT|,|$)/gm)]
    .filter((m) => m[1] !== undefined)
    .map((m) => ({ table, name: m[1] ?? '', type: (m[2] ?? '').trim() })),
);
/** Every `ALTER TABLE ecosystem.<t> ... ADD COLUMN <name> <type>` of the expand migration. */
const addedColumns = [
  ...addedSql.matchAll(/^ALTER TABLE (ecosystem\.[a-z_]+)\n([\s\S]*?);/gm),
].flatMap((m) =>
  [
    ...(m[2] ?? '').matchAll(
      /ADD COLUMN ([a-z_]+) ([a-z ]+?)(?: NOT NULL| DEFAULT| CONSTRAINT|,|$)/gm,
    ),
  ].map((c) => ({ table: m[1] ?? '', name: c[1] ?? '', type: (c[2] ?? '').trim() })),
);

describe('FIX-ECO-001 AC-3 (static): no column is named or typed to hold a secret', () => {
  test('the scan reads every column of the twelve tables', () => {
    expect(bodies).toHaveLength(12);
    expect(columns.length).toBeGreaterThanOrEqual(70);
    expect(columns.some((c) => c.name === 'variable_name' && c.type === 'text')).toBe(true);
    expect(columns.some((c) => c.name === 'url' && c.type === 'text')).toBe(true);
    // FIX-ECO-002 added three columns, FIX-ECO-004 five, FIX-ECO-005 three
    expect(addedColumns).toHaveLength(11);
  });

  test('the migration declares exactly the pinned columns and types, and nothing else (review D1)', () => {
    expect(
      columnLines(
        [...columns, ...addedColumns].map(
          (c) => [c.table.replace('ecosystem.', ''), c.name, c.type] as const,
        ),
      ),
    ).toEqual(EXPECTED_COLUMN_LINES);
  });

  test('no column name says secret, password, token, credential, key material or signature', () => {
    expect([...columns, ...addedColumns].filter((c) => SECRET_NAME.test(c.name))).toEqual([]);
  });

  test('no column is bytea, json or jsonb', () => {
    expect([...columns, ...addedColumns].filter((c) => BLOB_TYPE.test(c.type))).toEqual([]);
  });

  test('the scan sees what it must: probes are reported', () => {
    for (const probe of ['signing_secret', 'api_key', 'access_token', 'password_hash', 'hmac']) {
      expect(SECRET_NAME.test(probe), probe).toBe(true);
    }
    for (const allowed of ['variable_name', 'partner_key', 'entitlement_key', 'adapter_key']) {
      expect(SECRET_NAME.test(allowed), allowed).toBe(false);
    }
    expect(BLOB_TYPE.test('jsonb')).toBe(true);
    expect(BLOB_TYPE.test('bytea')).toBe(true);
  });
});
