import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  ALLOWED_NAMES,
  ALLOWED_NUMERIC,
  EXPECTED_COLUMN_LINES,
  FORBIDDEN_NAME,
  FORBIDDEN_TYPE,
  columnLines,
} from './column-scan.test-support.js';

/**
 * FIX-INT-001 decision D-14, the static half (AC-3): the migration text declares exactly the
 * pinned columns, none named or typed to hold media, a transcript, free text, contact data, an
 * address or location, a household, a target, threshold or minimum group size (OD-W9-13, OD-W9-14,
 * OD-W9-15), and no forecast, geospatial-cell or feature table (OD-W9-16 A). The live half, over
 * `information_schema`, is `schema.integration.test.ts`.
 */
const migrations = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);
/** The migrations that create an `intelligence` table: FIX-INT-001's and FIX-INT-004's. */
const files = [
  '_intelligence-foundation.sql',
  '_intelligence-evaluation-links-and-erasure.sql',
].map((suffix) => readdirSync(migrations).find((name) => name.endsWith(suffix)) ?? 'missing');
const sql = files.map((file) => readFileSync(`${migrations}${file}`, 'utf8')).join('\n');

/** Every `CREATE TABLE intelligence.<t> ( ... );` body, comments removed. */
const bodies = [...sql.matchAll(/^CREATE TABLE (intelligence\.[a-z_]+) \(\n([\s\S]*?)\n\);/gm)].map(
  (m) => ({ table: m[1] ?? '', body: (m[2] ?? '').replace(/--.*$/gm, '') }),
);
/**
 * The first word, type and type modifier of each column line (constraint lines start with
 * CONSTRAINT or PRIMARY). The modifier, as in `numeric(5, 4)`, is kept apart so the pinned type is
 * the one `information_schema` reports.
 */
const columns = bodies.flatMap(({ table, body }) =>
  [
    ...body.matchAll(
      /^ {2}([a-z_]+) ([a-z ]+?)(\(\d+(?:, ?\d+)?\))?(?: NOT NULL| PRIMARY| DEFAULT| CONSTRAINT|,|$)/gm,
    ),
  ]
    .filter((m) => m[1] !== undefined)
    .map((m) => ({
      table: table.replace('intelligence.', ''),
      name: m[1] ?? '',
      type: (m[2] ?? '').trim(),
      modifier: m[3] ?? '',
    })),
);

describe('FIX-INT-001 D-14 (static): exactly the pinned columns; no media, free-text, contact, location or threshold column', () => {
  test('the scan reads every column of the eleven tables', () => {
    expect(bodies).toHaveLength(11);
    expect(columns.length).toBeGreaterThanOrEqual(75);
    expect(columns.some((c) => c.name === 'subject_user_id' && c.type === 'uuid')).toBe(true);
  });

  test('the migration declares exactly the pinned columns and types, and nothing else', () => {
    expect(columnLines(columns.map((c) => [c.table, c.name, c.type] as const))).toEqual(
      EXPECTED_COLUMN_LINES,
    );
  });

  test('no column name says media, transcript, text, note, contact, address, location, household, target, threshold or minimum', () => {
    expect(
      columns.filter(
        (c) => FORBIDDEN_NAME.test(c.name) && !ALLOWED_NAMES.has(`${c.table}.${c.name}`),
      ),
    ).toEqual([]);
  });

  test('no column is json, jsonb, bytea, an array, varchar, money or bigint; numeric only for the confidence', () => {
    expect(
      columns.filter(
        (c) => FORBIDDEN_TYPE.test(c.type) && !ALLOWED_NUMERIC.has(`${c.table}.${c.name}`),
      ),
    ).toEqual([]);
  });

  test('review m-2: the confidence is numeric(5, 4), and no other column carries a type modifier', () => {
    expect(
      columns.filter((c) => c.modifier !== '').map((c) => [c.table, c.name, c.modifier]),
    ).toEqual([['model_evaluations', 'prediction_confidence', '(5, 4)']]);
  });

  test('no forecast, geospatial-cell or feature-projection table is created (OD-W9-16 A)', () => {
    expect(bodies.map((b) => b.table)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/forecast|geospatial|cell|feature/)]),
    );
  });

  test('the scan sees what it must: probes are reported', () => {
    for (const probe of [
      'media_ref',
      'transcript',
      'review_note',
      'free_text',
      'description',
      'contact_email',
      'phone',
      'street_address',
      'postal_code',
      'household_id',
      'property_id',
      'latitude',
      'geo_cell',
      'target_value',
      'band',
      'colour',
      'threshold',
      'min_group_size',
      'suppressed',
      'marketing_consent',
      'demand_forecast_id',
      'feature_vector',
    ]) {
      expect(FORBIDDEN_NAME.test(probe), probe).toBe(true);
    }
    for (const allowed of [
      'subject_user_id',
      'market_id',
      'service_region_id',
      'source_event_id',
      'technician_finding_code',
      'prediction_classification',
      'numerator',
    ]) {
      expect(FORBIDDEN_NAME.test(allowed), allowed).toBe(false);
    }
    expect(FORBIDDEN_TYPE.test('numeric(12,2)')).toBe(true);
    expect(FORBIDDEN_TYPE.test('jsonb')).toBe(true);
    expect(FORBIDDEN_TYPE.test('text[]')).toBe(true);
    expect(FORBIDDEN_TYPE.test('ARRAY')).toBe(true);
    expect(FORBIDDEN_TYPE.test('character varying')).toBe(true);
    expect(FORBIDDEN_TYPE.test('integer')).toBe(false);
    expect(FORBIDDEN_TYPE.test('text')).toBe(false);
  });
});
