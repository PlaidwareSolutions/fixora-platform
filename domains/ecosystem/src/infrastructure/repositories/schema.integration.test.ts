import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ATTENTION_KINDS,
  CREDENTIAL_PURPOSES,
  ENTITLEMENT_KEYS,
  EXTERNAL_SUBJECT_TYPES,
  INTEGRATION_STATES,
  OPERATION_AGGREGATES,
  WEBHOOK_DELIVERY_STATES,
} from '../../domain/value-objects/vocabulary.js';
import { createIntegration, refusal, useTestDatabase } from './ecosystem.test-support.js';
import {
  BLOB_TYPE,
  EXPECTED_COLUMN_LINES,
  INFORMATION_SCHEMA_TYPE,
  SECRET_NAME,
  columnLines,
} from './secret-scan.test-support.js';

/**
 * AC-1 to AC-4 and AC-6 of FIX-ECO-001 against a real PostgreSQL: the `_ecosystem-foundation.sql` migration creates the ten
 * entity tables and the idempotency table and nothing else, no foreign key crosses a schema, no
 * column is named or typed to hold a secret and the one column that points at a secret refuses
 * anything but a variable name (invariant 5), no column can name a homeowner, a home or a job
 * (OD-W10-04 A), every vocabulary equals its named CHECK, the indexes of specification section 12
 * exist and every table carries its classification.
 */
const TABLES = [
  'partners',
  'partner_organizations',
  'integrations',
  'integration_credential_refs',
  'webhook_endpoints',
  'webhook_deliveries',
  'partner_entitlements',
  'external_identifiers',
  'external_catalog_refs',
  'sync_checkpoints',
  // FIX-ECO-004 D-14
  'attention_items',
  'aggregate_operations',
];

describe('FIX-ECO-001 AC-1 to AC-4, AC-6: the ecosystem schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'ecosystem'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
  };
  const columns = () =>
    rows<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'ecosystem'`,
    );

  test('the ten entities have their tables, the idempotency table exists, and nothing else (D-3)', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'ecosystem'`,
      )
    ).map((r) => r.table_name);
    expect(tables.sort()).toEqual([...TABLES].sort());
    expect(tables).not.toContain('integration_credentials');
  });

  test('every table has exactly the pinned columns and types, and nothing else (plan section 4; review D1)', async () => {
    const live = (await columns()).map((c) => [c.table_name, c.column_name, c.data_type] as const);
    const expected = EXPECTED_COLUMN_LINES.map((line) => {
      const [name = '', type = ''] = line.split(' ');
      return `${name} ${INFORMATION_SCHEMA_TYPE[type] ?? 'unknown'}`;
    }).sort();
    expect(columnLines(live)).toEqual(expected);
  });

  test('no foreign key leaves the ecosystem schema, and no other schema points into it (D-15)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'ecosystem'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'ecosystem'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('AC-3 (live): no column is named or typed to hold a secret (invariant 5; D-16)', async () => {
    const all = await columns();
    expect(all.length).toBeGreaterThanOrEqual(70);
    expect(all.filter((c) => SECRET_NAME.test(c.column_name))).toEqual([]);
    expect(all.filter((c) => BLOB_TYPE.test(c.data_type))).toEqual([]);
  });

  test('AC-3 (live): the credential reference refuses a secret-shaped value; the URL refuses user information, a query and a fragment', async () => {
    const insertRef = (variableName: string) =>
      refusal(
        inTx(async (tx) => {
          const { integration } = await createIntegration(tx);
          await tx.query(
            `INSERT INTO ecosystem.integration_credential_refs
               (integration_id, purpose, variable_name, registered_at)
             VALUES ($1, 'INBOUND_VERIFICATION', $2, now())`,
            [integration.id, variableName],
          );
        }),
      );
    for (const value of [
      'DATABASE_URL',
      'c3VwZXItc2VjcmV0LXZhbHVl',
      'INTEGRATION_SECRET_dGhpcyBpcyBhIHNlY3JldA==',
      'INTEGRATION_SECRET_ABC/DEF+GHI',
      `INTEGRATION_SECRET_${'A'.repeat(46)}`,
    ]) {
      expect((await insertRef(value)).constraint, value).toBe(
        'integration_credential_refs_variable_name_check',
      );
    }
    for (const url of [
      'https://user:pass@receiver.example/hooks',
      'https://receiver.example/hooks?api_key=abc',
      'https://receiver.example/hooks#token',
      'http://receiver.example/hooks',
    ]) {
      const refused = await refusal(
        inTx(async (tx) => {
          const { integration } = await createIntegration(tx);
          await tx.query(
            'INSERT INTO ecosystem.webhook_endpoints (integration_id, url) VALUES ($1, $2)',
            [integration.id, url],
          );
        }),
      );
      expect(refused.constraint, url).toBe('webhook_endpoints_url_check');
    }
  });

  test('no column can name a homeowner, a household, a property, equipment or a job; the only user columns are the two staff columns (OD-W10-04 A; D-11, D-17)', async () => {
    const names = (await columns()).map((c) => `${c.table_name}.${c.column_name}`);
    const foreign =
      /\.(?:[a-z_]*_)?(user|household|property|home|equipment|work_order|service_request|homeowner|customer|technician|contractor|email|phone|address|payload|body|content|description|make|model|serial|price|amount)(_id)?$/;
    const staff = [
      'partner_entitlements.granted_by_user_id',
      'partner_entitlements.revoked_by_user_id',
    ];
    expect(names.filter((name) => foreign.test(name) && !staff.includes(name))).toEqual([]);
    expect(names.filter((name) => name.endsWith('user_id')).sort()).toEqual(staff);
  });

  test('a version column exists on the three concurrency-sensitive roots and nowhere else (D-1)', async () => {
    const withVersion = (await columns())
      .filter((c) => c.column_name === 'version')
      .map((c) => c.table_name);
    expect(withVersion.sort()).toEqual([
      'integrations',
      'partner_entitlements',
      'webhook_deliveries',
    ]);
  });

  test('no row is seeded: no partner, integration, credential reference or entitlement (OD-W10-03 A, OD-W10-12 A)', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT (${TABLES.map((t) => `(SELECT count(*) FROM ecosystem.${t})`).join(' + ')})::text AS total`,
    );
    expect(counts[0]?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['integrations_state_check', INTEGRATION_STATES],
      ['webhook_deliveries_state_check', WEBHOOK_DELIVERY_STATES],
      ['integration_credential_refs_purpose_check', CREDENTIAL_PURPOSES],
      ['partner_entitlements_entitlement_key_check', ENTITLEMENT_KEYS],
      ['webhook_deliveries_event_type_check', ENTITLEMENT_KEYS],
      ['external_identifiers_subject_type_check', EXTERNAL_SUBJECT_TYPES],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
      // FIX-ECO-004 D-14
      ['attention_items_kind_check', ATTENTION_KINDS],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('partner-specific ids are never a key on their own: no primary key, unique-alone or foreign key holds them (Constitution section 14; D-15)', async () => {
    const keyed = await rows<{ name: string; columns: string }>(
      `SELECT c.conname AS name, array_to_string(array_agg(a.attname ORDER BY a.attname), ',') AS columns
       FROM pg_constraint c
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.connamespace = 'ecosystem'::regnamespace AND c.contype IN ('p', 'u', 'f')
       GROUP BY c.conname`,
    );
    const partnerSpecific = ['external_id', 'source_version', 'cursor_position', 'adapter_key'];
    for (const row of keyed) {
      const cols = row.columns.split(',');
      if (!cols.some((c) => partnerSpecific.includes(c))) continue;
      // only the "maps once per source" keys, together with the partner and the source
      expect(row.name, row.name).toMatch(/_source_key$/);
      expect(cols.sort()).toEqual(['external_id', 'external_source', 'partner_id']);
    }
  });

  test('state, time and external-reference fields used by operational queries are indexed (specification section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'ecosystem'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'partners_partner_key_key ON ecosystem.partners USING btree (partner_key)',
      'partner_organizations USING btree (partner_id)',
      'integrations USING btree (partner_id)',
      'integrations USING btree (state, state_changed_at)',
      'webhook_endpoints USING btree (integration_id)',
      'integration_credential_refs USING btree (integration_id, purpose) WHERE (retired_at IS NULL)',
      'integration_credential_refs_variable_name_key ON ecosystem.integration_credential_refs USING btree (variable_name)',
      'partner_entitlements_current_key ON ecosystem.partner_entitlements USING btree (partner_id, entitlement_key) WHERE (revoked_at IS NULL)',
      'webhook_deliveries_event_key ON ecosystem.webhook_deliveries USING btree (webhook_endpoint_id, source_event_id)',
      'webhook_deliveries USING btree (state, state_changed_at)',
      'webhook_deliveries USING btree (partner_entitlement_id)',
      'external_identifiers_source_key ON ecosystem.external_identifiers USING btree (partner_id, external_source, external_id)',
      'external_identifiers USING btree (partner_id, last_synced_at)',
      'external_catalog_refs_source_key ON ecosystem.external_catalog_refs USING btree (partner_id, external_source, external_id)',
      'external_catalog_refs USING btree (partner_id, last_synced_at)',
      'sync_checkpoints_feed_key ON ecosystem.sync_checkpoints USING btree (integration_id, sync_key)',
      'aggregate_operations USING btree (recorded_at)',
      // FIX-ECO-004: the due attempts and the open attention items
      "webhook_deliveries_due_idx ON ecosystem.webhook_deliveries USING btree (next_attempt_at) WHERE (state = 'RETRYING'::text)",
      "webhook_deliveries_pending_idx ON ecosystem.webhook_deliveries USING btree (created_at) WHERE (state = 'PENDING'::text)",
      'attention_items USING btree (raised_at)',
      // FIX-ECO-005 plan D-4: at most one OPEN item per kind, subject and reason; the open list
      'attention_items_open_key ON ecosystem.attention_items USING btree (kind, subject_id, reason_code) WHERE (resolved_at IS NULL)',
      'attention_items_open_list_idx ON ecosystem.attention_items USING btree (created_at, id) WHERE (resolved_at IS NULL)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('every table carries its classification comment; the credential reference is at least CONFIDENTIAL; sensitive columns are marked (Data Architecture section 9)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'ecosystem'::regnamespace AND c.relkind = 'r'`,
    );
    expect(comments).toHaveLength(12);
    const level = (name: string) => comments.find((r) => r.name === name)?.comment?.split(':')[0];
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED):/);
    }
    expect(['CONFIDENTIAL', 'RESTRICTED']).toContain(level('integration_credential_refs'));
    for (const name of ['sync_checkpoints', 'attention_items', 'aggregate_operations']) {
      expect(level(name), name).toBe('INTERNAL');
    }
    const columnComments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0
       WHERE c.relnamespace = 'ecosystem'::regnamespace AND c.relkind = 'r'`,
    );
    for (const marked of [
      'integration_credential_refs.variable_name',
      'webhook_endpoints.url',
      'partner_entitlements.granted_by_user_id',
      'partner_entitlements.revoked_by_user_id',
      'external_identifiers.external_id',
      'external_catalog_refs.external_id',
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
       WHERE c.relnamespace = 'ecosystem'::regnamespace AND NOT t.tgisinternal`,
    );
    for (const table of TABLES.filter((t) => t !== 'aggregate_operations')) {
      const names = triggers.filter((t) => t.table === table).map((t) => t.name);
      expect(names, table).toContain(`${table}_no_truncate`);
      expect(
        names.some((n) => n === `${table}_no_delete` || n === `${table}_append_only`),
        table,
      ).toBe(true);
    }
    expect(triggers.filter((t) => t.table === 'aggregate_operations')).toEqual([]);
  });

  test('each entity table refuses TRUNCATE with its own named guard (D-17)', async () => {
    const appendOnly = [
      'partners',
      'partner_organizations',
      'webhook_endpoints',
      'attention_items',
    ];
    for (const table of TABLES.filter((t) => t !== 'aggregate_operations')) {
      const truncated = await refusal(
        inTx((tx) => tx.query(`TRUNCATE ecosystem.${table} CASCADE`)),
      );
      expect(truncated.constraint, table).toBe(
        appendOnly.includes(table) ? `${table}_append_only` : `${table}_no_delete`,
      );
    }
  });
});
