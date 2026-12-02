import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  ALLOWED_NAMES,
  EXPECTED_COLUMN_LINES,
  FORBIDDEN_NAME,
  FORBIDDEN_TYPE,
  columnLines,
} from './column-scan.test-support.js';

/**
 * FIX-GROW-001 decision D-16, the static half: the migration text declares exactly the pinned
 * columns, none named or typed to hold a contact address, a consent or preference record (FD-14
 * statement 1), money (OD-W9-08 A), message content (OD-W9-20 A) or a score (OD-W9-26 A), and no
 * offers, promotions or experiment table (OD-W9-08 A, OD-W9-11 A). The live half, over
 * `information_schema`, is `schema.integration.test.ts`.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
// the foundation and FIX-GROW-004's erasure tombstones (`_growth-events-and-erasure.sql`)
const sql = readdirSync(migrations)
  .filter(
    (name) =>
      name.endsWith('_growth-foundation.sql') || name.endsWith('_growth-events-and-erasure.sql'),
  )
  .map((name) => readFileSync(`${migrations}${name}`, 'utf8'))
  .join('\n');

/** Every `CREATE TABLE growth.<t> ( ... );` body, comments removed. */
const bodies = [...sql.matchAll(/^CREATE TABLE (growth\.[a-z_]+) \(\n([\s\S]*?)\n\);/gm)].map(
  (m) => ({ table: m[1] ?? '', body: (m[2] ?? '').replace(/--.*$/gm, '') }),
);
/**
 * FIX-GROW-002 D-4, D-5: the columns the `_growth-campaign-approval.sql` expand migration adds, one
 * `ALTER TABLE growth.<t> ADD COLUMN <name> <type>;` per line.
 */
const approval = readdirSync(migrations).find((name) =>
  name.endsWith('_growth-campaign-approval.sql'),
);
const added = [
  ...readFileSync(`${migrations}${approval ?? 'missing'}`, 'utf8').matchAll(
    /^ALTER TABLE growth\.([a-z_]+) ADD COLUMN ([a-z_]+) ([a-z ]+);$/gm,
  ),
].map((m) => ({ table: m[1] ?? '', name: m[2] ?? '', type: m[3] ?? '' }));
/** The first word and type of each column line (constraint lines start with CONSTRAINT or PRIMARY). */
const created = bodies.flatMap(({ table, body }) =>
  [...body.matchAll(/^ {2}([a-z_]+) ([a-z ]+?)(?: NOT NULL| PRIMARY| DEFAULT| CONSTRAINT|,|$)/gm)]
    .filter((m) => m[1] !== undefined)
    .map((m) => ({
      table: table.replace('growth.', ''),
      name: m[1] ?? '',
      type: (m[2] ?? '').trim(),
    })),
);
const columns = [...created, ...added];

describe('FIX-GROW-001 D-16 (static): exactly the pinned columns; no contact, consent, money, content or score column', () => {
  test('the scan reads every column of the thirteen tables', () => {
    expect(bodies).toHaveLength(13);
    expect(added).toHaveLength(10);
    expect(columns.length).toBeGreaterThanOrEqual(70);
    expect(columns.some((c) => c.name === 'recipient_user_id' && c.type === 'uuid')).toBe(true);
  });

  test('the migration declares exactly the pinned columns and types, and nothing else', () => {
    expect(columnLines(columns.map((c) => [c.table, c.name, c.type] as const))).toEqual(
      EXPECTED_COLUMN_LINES,
    );
  });

  test('no column name says contact, consent, preference, money, content, score, offer or experiment', () => {
    expect(
      columns.filter(
        (c) => FORBIDDEN_NAME.test(c.name) && !ALLOWED_NAMES.has(`${c.table}.${c.name}`),
      ),
    ).toEqual([]);
  });

  test('no column is numeric, money, bigint, json, jsonb or bytea', () => {
    expect(columns.filter((c) => FORBIDDEN_TYPE.test(c.type))).toEqual([]);
  });

  test('no offers, promotions or experiment table is created (OD-W9-08 A, OD-W9-11 A)', () => {
    expect(bodies.map((b) => b.table)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/offer|promotion|experiment|variant/)]),
    );
  });

  test('the scan sees what it must: probes are reported', () => {
    for (const probe of [
      'email',
      'contact_address',
      'marketing_consent',
      'communication_preference',
      'discount_minor',
      'amount',
      'lifecycle_score',
      'message_body',
      'offer_id',
      'experiment_variant_id',
    ]) {
      expect(FORBIDDEN_NAME.test(probe), probe).toBe(true);
    }
    for (const allowed of ['recipient_user_id', 'reason_code', 'attribute_value', 'rule_code']) {
      expect(FORBIDDEN_NAME.test(allowed), allowed).toBe(false);
    }
    expect(FORBIDDEN_TYPE.test('numeric(12,2)')).toBe(true);
    expect(FORBIDDEN_TYPE.test('jsonb')).toBe(true);
    expect(FORBIDDEN_TYPE.test('integer')).toBe(false);
  });
});
