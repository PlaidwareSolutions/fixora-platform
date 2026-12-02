import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  CAMPAIGN_STATES,
  CAMPAIGN_TYPES,
  CONSENT_CHECKED_RECIPIENT_STATES,
  GATED_SEGMENT_ATTRIBUTES,
  LIFECYCLE_STATES,
  OPERATION_AGGREGATES,
  RECIPIENT_STATES,
  REFUSED_RECIPIENT_STATES,
  SEGMENT_ATTRIBUTES,
  TRIGGER_TYPES,
} from '../../domain/value-objects/vocabulary.js';
import {
  ALLOWED_NAMES,
  EXPECTED_COLUMNS,
  FORBIDDEN_NAME,
  FORBIDDEN_TYPE,
  INFORMATION_SCHEMA_TYPE,
  columnLines,
} from './column-scan.test-support.js';
import { refusal, useTestDatabase } from './growth.test-support.js';

/**
 * AC-1, AC-3 and AC-4 of FIX-GROW-001 against a real PostgreSQL (decisions D-1 to D-17; FD-14
 * statement 1; OD-W9-08 A, OD-W9-11 A, OD-W9-26 A): the `_growth-foundation.sql` migration creates
 * the eleven entity tables and the idempotency table and nothing else, every column is the pinned
 * one, no column is named or typed to hold a contact address, a consent record, money, content or
 * a score, no foreign key crosses a schema, every vocabulary equals its named CHECK, the indexes of
 * specification section 12 exist, every table carries its classification and every entity table
 * refuses DELETE and TRUNCATE by name.
 */
const TABLES = Object.keys(EXPECTED_COLUMNS);
const APPEND_ONLY = [
  'audience_definitions',
  'segments',
  'campaign_triggers',
  'eligibility_rules',
  'suppression_rules',
  'attributions',
];

describe('FIX-GROW-001 AC-1, AC-3, AC-4: the growth schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'growth'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [
      ...new Set([...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '')),
    ].sort();
  };
  const columns = () =>
    rows<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'growth'`,
    );

  test('the thirteen tables exist and nothing else: no offers, promotions or experiment table (OD-W9-08 A, OD-W9-11 A)', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'growth'`,
      )
    ).map((r) => r.table_name);
    // twelve of FIX-GROW-001 and FIX-GROW-004's erasure tombstones (D-7)
    expect(TABLES).toHaveLength(13);
    expect(tables.sort()).toEqual([...TABLES].sort());
    expect(tables.filter((t) => /offer|promotion|experiment|variant/.test(t))).toEqual([]);
  });

  test('every table has exactly the pinned columns and types, and nothing else (D-16, live)', async () => {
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

  test('no column is named or typed to hold a contact address, a consent record, money, content or a score (FD-14 statement 1; D-16, live)', async () => {
    const all = await columns();
    expect(all.length).toBeGreaterThanOrEqual(70);
    expect(
      all.filter(
        (c) =>
          FORBIDDEN_NAME.test(c.column_name) &&
          !ALLOWED_NAMES.has(`${c.table_name}.${c.column_name}`),
      ),
    ).toEqual([]);
    expect(all.filter((c) => FORBIDDEN_TYPE.test(c.data_type))).toEqual([]);
  });

  test('no foreign key leaves the growth schema, and no other schema points into it (D-15)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'growth'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'growth'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('the references into other domains are exactly the person, the property and the event, as bare uuids (D-15)', async () => {
    const keyed = await rows<{ name: string }>(
      `SELECT c.relname || '.' || a.attname AS name
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
       WHERE k.connamespace = 'growth'::regnamespace AND k.contype IN ('f', 'p')`,
    );
    const inSchema = new Set(keyed.map((r) => r.name));
    const bare = (await columns())
      .filter(
        (c) =>
          c.data_type === 'uuid' &&
          c.table_name !== 'aggregate_operations' &&
          !inSchema.has(`${c.table_name}.${c.column_name}`),
      )
      .map((c) => `${c.table_name}.${c.column_name}`)
      .sort();
    // FIX-GROW-002 D-4, D-5: the staff users who drafted, validated and approved, by reference, and
    // the decided versions, held to this campaign by the approval guard (a foreign key back to
    // campaign_versions would close a reference cycle)
    expect(bare).toEqual([
      'attributions.source_event_id',
      'audience_definitions.created_by_user_id',
      'campaign_recipients.property_id',
      'campaign_recipients.recipient_user_id',
      'campaign_versions.created_by_user_id',
      'campaigns.approved_by_user_id',
      'campaigns.approved_version_id',
      'campaigns.created_by_user_id',
      'campaigns.validated_by_user_id',
      'campaigns.validated_version_id',
      // FIX-GROW-004 D-7: the person and the account intent the tombstone follows, by reference
      'erasure_intents.account_intent_id',
      'erasure_intents.user_id',
      'lifecycle_states.user_id',
      'segments.created_by_user_id',
    ]);
  });

  test('a version column exists on campaigns, campaign runs and erasure intents and nowhere else (D-1; FIX-GROW-004 D-7)', async () => {
    const withVersion = (await columns())
      .filter((c) => c.column_name === 'version')
      .map((c) => c.table_name);
    expect(withVersion.sort()).toEqual(['campaign_runs', 'campaigns', 'erasure_intents']);
  });

  test('no row is seeded: no audience, campaign, run, recipient or lifecycle row', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT (${TABLES.map((t) => `(SELECT count(*) FROM growth.${t})`).join(' + ')})::text AS total`,
    );
    expect(counts[0]?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK; the gate holds exactly the gated attributes (OD-W9-04, OD-W9-07, OD-W9-26 A)', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['campaigns_state_check', CAMPAIGN_STATES],
      ['campaigns_campaign_type_check', CAMPAIGN_TYPES],
      ['campaign_triggers_trigger_type_check', TRIGGER_TYPES],
      ['segments_attribute_check', SEGMENT_ATTRIBUTES],
      ['segments_attribute_gated_check', GATED_SEGMENT_ATTRIBUTES],
      ['segments_value_presence_check', ['MARKETING_CONSENT']],
      ['campaign_recipients_state_check', RECIPIENT_STATES],
      ['campaign_recipients_reason_check', REFUSED_RECIPIENT_STATES],
      ['campaign_recipients_consent_check', CONSENT_CHECKED_RECIPIENT_STATES],
      ['lifecycle_states_state_check', LIFECYCLE_STATES],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('state, time and reference fields used by operational queries are indexed (specification section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'growth'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'segments USING btree (audience_definition_id)',
      'campaigns USING btree (state, state_changed_at)',
      'campaign_versions_number_key ON growth.campaign_versions USING btree (campaign_id, version_number)',
      'campaign_versions USING btree (audience_definition_id)',
      'campaign_triggers_version_key ON growth.campaign_triggers USING btree (campaign_version_id)',
      'eligibility_rules_version_rule_key ON growth.eligibility_rules USING btree (campaign_version_id, rule_code)',
      'suppression_rules_version_rule_key ON growth.suppression_rules USING btree (campaign_version_id, rule_code)',
      'campaign_runs USING btree (campaign_id)',
      'campaign_runs USING btree (campaign_version_id)',
      'campaign_runs USING btree (scheduled_for) WHERE (started_at IS NULL)',
      'campaign_recipients_run_user_key ON growth.campaign_recipients USING btree (campaign_run_id, recipient_user_id)',
      'campaign_recipients USING btree (campaign_run_id, state, state_changed_at)',
      'campaign_recipients USING btree (recipient_user_id)',
      'attributions_event_key ON growth.attributions USING btree (campaign_recipient_id, source_event_id)',
      'lifecycle_states_user_key ON growth.lifecycle_states USING btree (user_id)',
      'lifecycle_states USING btree (state, state_changed_at)',
      'aggregate_operations USING btree (recorded_at)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('every table carries its classification; the person-linked tables are CONFIDENTIAL and their person columns are marked never logged (Data Architecture section 9)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'growth'::regnamespace AND c.relkind = 'r'`,
    );
    expect(comments).toHaveLength(13);
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED):/);
    }
    const level = (name: string) => comments.find((r) => r.name === name)?.comment?.split(':')[0];
    for (const name of [
      'campaign_recipients',
      'attributions',
      'lifecycle_states',
      'erasure_intents',
    ]) {
      expect(level(name), name).toBe('CONFIDENTIAL');
    }
    const columnComments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0
       WHERE c.relnamespace = 'growth'::regnamespace AND c.relkind = 'r'`,
    );
    for (const marked of [
      'campaign_recipients.recipient_user_id',
      'campaign_recipients.property_id',
      'lifecycle_states.user_id',
      'erasure_intents.user_id',
    ]) {
      expect(columnComments.find((r) => r.name === marked)?.comment, marked).toMatch(
        /^CONFIDENTIAL: .*never logged/,
      );
    }
  });

  test('every entity table refuses DELETE and TRUNCATE; the idempotency keys do not (D-17)', async () => {
    const triggers = await rows<{ table: string; name: string }>(
      `SELECT c.relname AS table, t.tgname AS name FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       WHERE c.relnamespace = 'growth'::regnamespace AND NOT t.tgisinternal`,
    );
    for (const table of TABLES.filter((t) => t !== 'aggregate_operations')) {
      const names = triggers.filter((t) => t.table === table).map((t) => t.name);
      expect(names, table).toContain(`${table}_no_truncate`);
      expect(names, table).toContain(
        APPEND_ONLY.includes(table) ? `${table}_append_only` : `${table}_no_delete`,
      );
    }
    expect(triggers.filter((t) => t.table === 'aggregate_operations')).toEqual([]);
  });

  test('each entity table refuses TRUNCATE with its own named guard (D-17)', async () => {
    for (const table of TABLES.filter((t) => t !== 'aggregate_operations')) {
      const truncated = await refusal(inTx((tx) => tx.query(`TRUNCATE growth.${table} CASCADE`)));
      expect(truncated.constraint, table).toBe(
        APPEND_ONLY.includes(table) ? `${table}_append_only` : `${table}_no_delete`,
      );
    }
  });
});
