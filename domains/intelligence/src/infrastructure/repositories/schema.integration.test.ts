import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  EXPERIMENT_STATES,
  GATED_EXPERIMENT_STATES,
  METRIC_VALUE_KINDS,
  OPERATION_AGGREGATES,
  PROJECTION_STATES,
} from '../../domain/value-objects/vocabulary.js';
import {
  ALLOWED_NAMES,
  ALLOWED_NUMERIC,
  EVALUATION_STAGE_COLUMNS,
  EXPECTED_COLUMNS,
  FORBIDDEN_NAME,
  FORBIDDEN_TYPE,
  INFORMATION_SCHEMA_TYPE,
  columnLines,
} from './column-scan.test-support.js';
import { refusal, useTestDatabase } from './intelligence.test-support.js';

/**
 * AC-1, AC-3 and AC-4 of FIX-INT-001 against a real PostgreSQL (decisions D-1 to D-15; OD-W9-11 A,
 * OD-W9-13 A, OD-W9-14, OD-W9-15, OD-W9-16 A): the `_intelligence-foundation.sql` migration creates
 * the eight entity tables and the idempotency table and nothing else; every column is the pinned
 * one; no column is named or typed to hold media, a transcript, free text, contact data, an
 * address, a location, a household or a threshold; every text column is held to a code or a closed
 * list by a CHECK; no foreign key crosses a schema; every derived row has its source event
 * reference (invariant 2); the four evaluation stages have separate columns (invariant 5); every
 * vocabulary equals its named CHECK; nothing is seeded; and the delete posture of each table is
 * the plan's.
 */
const TABLES = Object.keys(EXPECTED_COLUMNS);
/** Never deleted (DELETE and TRUNCATE refused by `reject_delete` or the append-only guard). */
const ROOTS: Readonly<Record<string, string>> = {
  event_projections: 'event_projections_no_delete',
  metric_definitions: 'metric_definitions_append_only',
  experiments: 'experiments_no_delete',
};
/** Deleted one row at a time by a named path; TRUNCATE refused by `reject_truncate`. */
const PATH_DELETED = [
  'analytics_facts',
  'metric_values',
  'metric_value_sources',
  'experiment_assignments',
  'model_evaluations',
  'evaluation_links',
  // FIX-INT-004 D-13: a tombstone is never deleted (`erasure_intents_no_delete`), nor truncated
  'erasure_intents',
];
/** Deletable row by row (withdrawal, erasure): no delete guard. FIX-INT-004 adds the links. */
const PERSON_LINKED = ['experiment_assignments', 'model_evaluations', 'evaluation_links'];
/** FIX-INT-004 D-13: names a person, and is kept as the evidence of the erasure (ADR-0017). */
const TOMBSTONES = ['erasure_intents'];
/** Review M-1: no person column, but each row names a canonical event that names a person. */
const PSEUDONYMOUS = ['analytics_facts', 'metric_value_sources'];

describe('FIX-INT-001 AC-1, AC-3, AC-4: the intelligence schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'intelligence'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [
      ...new Set([...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '')),
    ].sort();
  };
  const columns = () =>
    rows<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
      `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema = 'intelligence'`,
    );
  /** Every CHECK of the schema with the columns it reads. */
  const checks = () =>
    rows<{ table_name: string; name: string; def: string; columns: string[] }>(
      `SELECT c.relname AS table_name, k.conname AS name, pg_get_constraintdef(k.oid) AS def,
              array_agg(a.attname::text ORDER BY a.attname) AS columns
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
       WHERE k.connamespace = 'intelligence'::regnamespace AND k.contype = 'c'
       GROUP BY c.relname, k.conname, k.oid`,
    );

  test('the eleven tables exist and nothing else: no forecast, geospatial-cell or feature table (OD-W9-16 A)', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'intelligence'`,
      )
    ).map((r) => r.table_name);
    expect(TABLES).toHaveLength(11);
    expect(tables.sort()).toEqual([...TABLES].sort());
    expect(tables.filter((t) => /forecast|geospatial|cell|feature|warehouse/.test(t))).toEqual([]);
  });

  test('every table has exactly the pinned columns and types, and nothing else (D-14, live)', async () => {
    const live = (await columns()).map((c) => [c.table_name, c.column_name, c.data_type] as const);
    const expected = columnLines(
      Object.entries(EXPECTED_COLUMNS).flatMap(([table, cols]) =>
        cols.map(
          ([name, type]) => [table, name, INFORMATION_SCHEMA_TYPE[type] ?? 'unknown'] as const,
        ),
      ),
    );
    expect(columnLines(live)).toEqual(expected);
  });

  test('AC-3: no column is named or typed to hold media, a transcript, free text, contact data, an address, a location or a threshold (OD-W9-14, OD-W9-15; D-14, live)', async () => {
    const all = await columns();
    expect(all.length).toBeGreaterThanOrEqual(75);
    expect(
      all.filter(
        (c) =>
          FORBIDDEN_NAME.test(c.column_name) &&
          !ALLOWED_NAMES.has(`${c.table_name}.${c.column_name}`),
      ),
    ).toEqual([]);
    expect(
      all.filter(
        (c) =>
          FORBIDDEN_TYPE.test(c.data_type) &&
          !ALLOWED_NUMERIC.has(`${c.table_name}.${c.column_name}`),
      ),
    ).toEqual([]);
  });

  test('AC-3: every text column is held to an upper-case code or a closed list by a CHECK: no free text can be stored (OD-W9-14)', async () => {
    const text = (await columns()).filter((c) => c.data_type === 'text');
    expect(text.length).toBeGreaterThanOrEqual(15);
    const all = await checks();
    const CLOSED =
      /~ '\^\[A-Z\]\[A-Z0-9_\]\{0,63\}\$'|~ '\^\[A-Za-z\]\[A-Za-z0-9\]\{0,63\}\$'|= ANY \(ARRAY\[/;
    const loose = text
      .filter(
        (c) =>
          !all.some(
            (k) =>
              k.table_name === c.table_name &&
              k.columns.length === 1 &&
              k.columns[0] === c.column_name &&
              CLOSED.test(k.def),
          ),
      )
      .map((c) => `${c.table_name}.${c.column_name}`);
    expect(loose).toEqual([]);
    // and the database refuses free text where a code belongs
    const refused = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.experiments (experiment_key, experiment_version)
           VALUES ('the furnace is noisy', 1)`,
        ),
      ),
    );
    expect(refused.constraint).toBe('experiments_experiment_key_check');
  });

  test('no foreign key leaves the intelligence schema, and no other schema points into it (D-12)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'intelligence'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'intelligence'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('the references into other domains are bare uuids, and only these (D-12)', async () => {
    const keyed = await rows<{ name: string }>(
      `SELECT c.relname || '.' || a.attname AS name
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
       WHERE k.connamespace = 'intelligence'::regnamespace AND k.contype = 'f'`,
    );
    const inSchema = new Set(keyed.map((r) => r.name));
    const bare = (await columns())
      .filter(
        (c) =>
          c.data_type === 'uuid' &&
          c.column_name !== 'id' &&
          c.table_name !== 'aggregate_operations' &&
          !inSchema.has(`${c.table_name}.${c.column_name}`),
      )
      .map((c) => `${c.table_name}.${c.column_name}`)
      .sort();
    expect(bare).toEqual([
      'analytics_facts.market_id',
      'analytics_facts.service_region_id',
      'analytics_facts.source_event_id',
      'erasure_intents.account_intent_id',
      'erasure_intents.user_id',
      'evaluation_links.diagnostic_case_id',
      'evaluation_links.reference_id',
      'evaluation_links.source_event_id',
      'evaluation_links.subject_user_id',
      'event_projections.last_source_event_id',
      'experiment_assignments.subject_user_id',
      'metric_value_sources.source_event_id',
      'metric_values.market_id',
      'metric_values.service_region_id',
      'model_evaluations.diagnostic_case_id',
      'model_evaluations.model_version_id',
      'model_evaluations.outcome_source_event_id',
      'model_evaluations.prediction_source_event_id',
      'model_evaluations.prompt_version_id',
      'model_evaluations.review_source_event_id',
      'model_evaluations.rule_version_id',
      'model_evaluations.subject_user_id',
      'model_evaluations.technician_source_event_id',
    ]);
    // a person is referenced on the person-linked tables and the erasure tombstone only
    expect(bare.filter((name) => name.endsWith('user_id'))).toEqual([
      'erasure_intents.user_id',
      'evaluation_links.subject_user_id',
      'experiment_assignments.subject_user_id',
      'model_evaluations.subject_user_id',
    ]);
  });

  test('invariant 2: every derived row names its source canonical event, required where the row is one event', async () => {
    const all = await columns();
    const required = (table: string, column: string) =>
      all.find((c) => c.table_name === table && c.column_name === column)?.is_nullable;
    expect(required('analytics_facts', 'source_event_id')).toBe('NO');
    expect(required('analytics_facts', 'source_event_type')).toBe('NO');
    expect(required('metric_value_sources', 'source_event_id')).toBe('NO');
    expect(required('model_evaluations', 'prediction_source_event_id')).toBe('NO');
    // the projection's watermark and each later stage name their event whenever they are present
    const defs = new Map((await checks()).map((k) => [k.name, k]));
    expect(defs.get('event_projections_source_check')?.columns).toEqual([
      'last_source_event_id',
      'last_source_occurred_at',
    ]);
    for (const [stage, constraint] of [
      ['HUMAN_REVIEW', 'model_evaluations_review_stage_check'],
      ['TECHNICIAN_CONFIRMATION', 'model_evaluations_technician_stage_check'],
      ['FINAL_OUTCOME', 'model_evaluations_outcome_stage_check'],
    ] as const) {
      expect(defs.get(constraint)?.columns, constraint).toEqual(
        [...(EVALUATION_STAGE_COLUMNS[stage] ?? [])].sort(),
      );
    }
  });

  test('invariant 5: the four evaluation stages have separate columns, and no column belongs to two', async () => {
    const stageColumns = Object.values(EVALUATION_STAGE_COLUMNS).flat();
    expect(new Set(stageColumns).size).toBe(stageColumns.length);
    const evaluation = (await columns())
      .filter((c) => c.table_name === 'model_evaluations')
      .map((c) => c.column_name);
    const identity = [
      'id',
      'diagnostic_case_id',
      'subject_user_id',
      'consent_checked_at',
      'created_at',
      'updated_at',
    ];
    expect(evaluation.filter((c) => !identity.includes(c)).sort()).toEqual(
      [...stageColumns].sort(),
    );
    expect(Object.keys(EVALUATION_STAGE_COLUMNS)).toHaveLength(4);
  });

  test('a version column exists on projections, experiments and erasure tombstones and nowhere else (D-1; FIX-INT-004 D-13)', async () => {
    const withVersion = (await columns())
      .filter((c) => c.column_name === 'version')
      .map((c) => c.table_name);
    expect(withVersion.sort()).toEqual(['erasure_intents', 'event_projections', 'experiments']);
  });

  test('nothing is seeded: no projection, no metric defined (OD-W9-13 placeholder), no experiment, no evaluation', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT (${TABLES.map((t) => `(SELECT count(*) FROM intelligence.${t})`).join(' + ')})::text AS total`,
    );
    expect(counts[0]?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK; the gate holds exactly RUNNING (OD-W9-11 A)', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['event_projections_state_check', PROJECTION_STATES],
      ['experiments_state_check', EXPERIMENT_STATES],
      ['experiments_running_gated_check', GATED_EXPERIMENT_STATES],
      ['metric_definitions_value_kind_check', METRIC_VALUE_KINDS],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('state, time and reference fields used by operational queries are indexed (specification section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'intelligence'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'event_projections_projection_key_key ON intelligence.event_projections USING btree (projection_key)',
      'event_projections USING btree (state, state_changed_at)',
      'analytics_facts_source_key ON intelligence.analytics_facts USING btree (event_projection_id, fact_type, source_event_id)',
      'analytics_facts USING btree (event_projection_id, fact_type, occurred_at)',
      'analytics_facts USING btree (source_event_id)',
      'metric_definitions_version_key ON intelligence.metric_definitions USING btree (metric_key, definition_version)',
      'metric_values_period_key ON intelligence.metric_values USING btree (metric_definition_id, period_start, period_end, market_id, service_region_id) NULLS NOT DISTINCT',
      'metric_values USING btree (event_projection_id)',
      'metric_values USING btree (metric_definition_id, period_start)',
      'metric_value_sources USING btree (source_event_id)',
      'experiments_key_version_key ON intelligence.experiments USING btree (experiment_key, experiment_version)',
      'experiments USING btree (state, state_changed_at)',
      'experiment_assignments_subject_key ON intelligence.experiment_assignments USING btree (experiment_id, subject_user_id)',
      'experiment_assignments USING btree (subject_user_id)',
      'model_evaluations_prediction_key ON intelligence.model_evaluations USING btree (prediction_source_event_id)',
      'model_evaluations USING btree (diagnostic_case_id)',
      'model_evaluations USING btree (subject_user_id)',
      'model_evaluations USING btree (predicted_at)',
      'aggregate_operations USING btree (recorded_at)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('every table carries its classification; the person-linked and pseudonymous tables are CONFIDENTIAL and their person and event columns are marked never logged (Data Architecture section 9; review M-1)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'intelligence'::regnamespace AND c.relkind = 'r'`,
    );
    expect(comments).toHaveLength(11);
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED):/);
    }
    const level = (name: string) => comments.find((r) => r.name === name)?.comment?.split(':')[0];
    for (const name of TABLES) {
      expect(level(name), name).toBe(
        PERSON_LINKED.includes(name) || PSEUDONYMOUS.includes(name) || TOMBSTONES.includes(name)
          ? 'CONFIDENTIAL'
          : 'INTERNAL',
      );
    }
    const columnComments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0
       WHERE c.relnamespace = 'intelligence'::regnamespace AND c.relkind = 'r'`,
    );
    for (const marked of [
      'experiment_assignments.subject_user_id',
      'model_evaluations.subject_user_id',
      'model_evaluations.diagnostic_case_id',
      'analytics_facts.source_event_id',
      'metric_value_sources.source_event_id',
      'evaluation_links.subject_user_id',
      'evaluation_links.source_event_id',
      'erasure_intents.user_id',
    ]) {
      expect(columnComments.find((r) => r.name === marked)?.comment, marked).toMatch(
        /^CONFIDENTIAL: .*never logged/,
      );
    }
  });

  test('the delete posture of each table (D-15): roots never; derived rows by their path; person-linked rows deletable; the keys free', async () => {
    const triggers = await rows<{ table: string; name: string }>(
      `SELECT c.relname AS table, t.tgname AS name FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       WHERE c.relnamespace = 'intelligence'::regnamespace AND NOT t.tgisinternal`,
    );
    const of = (table: string) => triggers.filter((t) => t.table === table).map((t) => t.name);
    for (const [table, guard] of Object.entries(ROOTS)) {
      expect(of(table), table).toContain(guard);
      expect(of(table), table).toContain(`${table}_no_truncate`);
    }
    for (const table of ['analytics_facts', 'metric_values']) {
      expect(of(table), table).toContain(`${table}_guard_delete`);
    }
    expect(of('metric_value_sources')).toContain('metric_value_sources_guard_delete');
    // review m-1: a committed value gains no source outside a rebuild
    expect(of('metric_value_sources')).toContain('metric_value_sources_guard_insert');
    // OD-W9-14 and OD-W9-21: the person-linked tables have no delete guard, only TRUNCATE refused
    for (const table of PERSON_LINKED) {
      expect(
        of(table).filter((name) => name.includes('delete')),
        table,
      ).toEqual([]);
      expect(of(table), table).toContain(`${table}_no_truncate`);
    }
    // FIX-INT-004: a link is append only; a tombstone moves only by its guard and is never deleted
    expect(of('evaluation_links')).toContain('evaluation_links_no_update');
    expect(of('erasure_intents')).toEqual(
      expect.arrayContaining([
        'erasure_intents_guard_insert',
        'erasure_intents_guard_update',
        'erasure_intents_no_delete',
        'erasure_intents_no_truncate',
      ]),
    );
    expect(of('aggregate_operations')).toEqual([]);
  });

  test('each entity table refuses TRUNCATE with its own named guard (D-15)', async () => {
    for (const table of TABLES.filter((t) => t !== 'aggregate_operations')) {
      const truncated = await refusal(
        inTx((tx) => tx.query(`TRUNCATE intelligence.${table} CASCADE`)),
      );
      expect(truncated.constraint, table).toBe(
        ROOTS[table] ?? (PATH_DELETED.includes(table) ? `${table}_no_truncate` : 'unexpected'),
      );
    }
  });
});
