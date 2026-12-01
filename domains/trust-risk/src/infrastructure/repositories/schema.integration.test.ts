import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDraft, registerPolicy } from './policy-fixtures.test-support.js';
import { appRejection, connectTestDatabase, constraintOf, newId } from './risk.test-support.js';
import { write } from './sql.js';

/**
 * AC-01, AC-02 and the schema half of AC-11 against a real PostgreSQL (FIX-RISK-001 decisions D1
 * to D10, D15 and D16): the `risk` schema holds exactly the six tables, their trigger functions
 * and indexes, with no foreign key leaving `risk` and no object of `0010` elsewhere; each closed
 * column refuses a value outside its set with its own named constraint, through the repositories'
 * `write`, so it surfaces as `RISK_WRITE_REJECTED`; a control insert with a valid value succeeds.
 * Structure is read through `information_schema` and the catalogue views PostgreSQL 16 and 18
 * present alike (FIX-ID-001 D15).
 */

const RISK_TABLES = [
  'claim_evidence',
  'claim_transitions',
  'claims',
  'complaint_transitions',
  'complaints',
  'deletion_decisions',
  'eligibility_blocks',
  'fraud_signals',
  'incidents',
  'manual_overrides',
  'payment_facts',
  'policy_conditions',
  'policy_decisions',
  'policy_definitions',
  'policy_versions',
  'retention_holds',
  'risk_findings',
];

/** The seven trigger functions of `0010` and the two lifecycle guards of `0013` (FIX-RISK-003 D13). */
const RISK_FUNCTIONS = [
  'deletion_decisions_guard',
  'guard_claim_evidence_insert',
  'guard_claim_insert',
  'guard_claim_transition_insert',
  'guard_claim_update',
  'guard_complaint_insert',
  'guard_complaint_transition_insert',
  'guard_complaint_update',
  'guard_eligibility_block_insert',
  'guard_eligibility_block_update',
  'guard_exclusive_active',
  'guard_incident_insert',
  'guard_policy_condition_write',
  'guard_policy_definition_update',
  'guard_policy_version_transition',
  'guard_policy_version_update',
  'guard_retention_hold_transition',
  'guard_retention_hold_update',
  'guard_risk_finding_update',
  'reject_append_only_change',
  'reject_delete',
];

const COLUMNS: Readonly<Record<string, readonly string[]>> = {
  // FIX-RISK-009 D-1, D-14: references, governed codes, statuses, instants and people only; no free
  // text, category, amount or party column, so account erasure has nothing to remove here
  claim_evidence: [
    'claim_id',
    'created_at',
    'id',
    'kind',
    'operation_id',
    'recorded_by_actor_id',
    'recorded_by_actor_type',
    'reference_id',
  ],
  claim_transitions: [
    'actor_id',
    'actor_type',
    'claim_id',
    'from_status',
    'id',
    'occurred_at',
    'operation_id',
    'to_status',
  ],
  claims: [
    'created_at',
    'id',
    'incident_id',
    'opened_by_actor_id',
    'opened_by_actor_type',
    'operation_id',
    'outcome_code',
    'outcome_policy_version_id',
    'service_request_id',
    'status',
    'updated_at',
    'version',
    'work_order_id',
  ],
  // FIX-RISK-008 D-1, D-2, D-15: references, a closed subject kind, a governed code, instants and
  // actors' internal ids only; no free text, severity or party column, so account erasure has
  // nothing to remove here
  complaint_transitions: [
    'actor_id',
    'actor_type',
    'complaint_id',
    'created_at',
    'from_status',
    'id',
    'operation_id',
    'to_status',
  ],
  complaints: [
    'category_code',
    'category_policy_version_id',
    'created_at',
    'id',
    'opened_by_actor_id',
    'opened_by_actor_type',
    'operation_id',
    'service_request_id',
    'status',
    'subject_kind',
    'updated_at',
    'version',
    'work_order_id',
  ],
  deletion_decisions: [
    'created_at',
    'decided_at',
    'decision',
    'generation',
    'id',
    'intent_id',
    'policy_version_id',
    'requested_at',
    'source_domain',
    'subject_user_id',
    'updated_at',
    'version',
    'window_ends_at',
  ],
  eligibility_blocks: [
    'cause_id',
    'clear_operation_id',
    'clear_reason_code',
    'cleared_at',
    'cleared_by_actor_id',
    'cleared_by_actor_type',
    'created_at',
    'created_by_actor_id',
    'created_by_actor_type',
    'id',
    'operation_id',
    'reason_code',
    'source_event_id',
    'source_event_type',
    'status',
    'subject_id',
    'subject_type',
    'updated_at',
    'version',
  ],
  // FIX-RISK-011 D-1, D-5: references, closed codes, instants and the system actor only; no amount,
  // count, threshold or free-text column
  fraud_signals: [
    'created_at',
    'created_by_actor_id',
    'created_by_actor_type',
    'detected_at',
    'id',
    'kind',
    'payment_id',
    'source_event_id',
    'source_fact_kind',
    'work_order_id',
  ],
  payment_facts: [
    'id',
    'kind',
    'occurred_at',
    'payment_id',
    'recorded_at',
    'recorded_by_actor_id',
    'recorded_by_actor_type',
    'source_event_id',
    'source_event_type',
    'work_order_id',
  ],
  // FIX-RISK-007 D-1, D-12: references, a governed code, instants and the opener only; no free
  // text, severity or party column, so account erasure has nothing to remove here
  incidents: [
    'created_at',
    'id',
    'occurred_at',
    'opened_by_actor_id',
    'opened_by_actor_type',
    'operation_id',
    'reason_code',
    'reason_policy_version_id',
    'service_request_id',
    'status',
    'updated_at',
    'version',
    'work_order_id',
  ],
  manual_overrides: [
    'actor_id',
    'actor_type',
    'after_summary',
    'before_summary',
    'block_id',
    'clear_reason_code',
    'contractor_id',
    'created_at',
    'id',
    'kind',
    'operation_id',
    'permission_key',
    'policy_name',
    'policy_version_label',
    'reason',
    'signed_in_at',
    'subject_id',
    'subject_type',
  ],
  policy_definitions: [
    'activation_guard',
    'created_at',
    'id',
    'last_version_number',
    'name',
    'owner',
    'registered_at',
    'updated_at',
  ],
  policy_versions: [
    'activated_at',
    'approved_at',
    'approved_by_actor_id',
    'approved_by_actor_type',
    'created_at',
    'created_by_actor_id',
    'created_by_actor_type',
    'effective_from',
    'effective_to',
    'id',
    'policy_definition_id',
    'policy_version',
    'retired_at',
    'scope_country',
    'scope_market_id',
    'scope_service_region_id',
    'scope_state',
    'scope_trade_id',
    'state',
    'state_changed_at',
    'updated_at',
    'version',
    'version_number',
  ],
  policy_conditions: ['created_at', 'parameter_name', 'policy_version_id', 'updated_at', 'value'],
  policy_decisions: [
    'actor_id',
    'actor_type',
    'causation_id',
    'correlation_id',
    'evaluated_at',
    'id',
    'inputs_context',
    'inputs_scope',
    'operation_id',
    'outcome',
    'policy_definition_id',
    'policy_version_id',
    'reason_codes',
    'recorded_at',
    'request_id',
    'service_version',
    'subject_id',
    'subject_type',
  ],
  retention_holds: [
    'created_at',
    'id',
    'kind',
    'placed_at',
    'placed_by_actor_id',
    'placed_by_actor_type',
    'reason',
    'release_reason',
    'released_at',
    'released_by_actor_id',
    'released_by_actor_type',
    'state',
    'subject_id',
    'subject_type',
    'updated_at',
    'version',
  ],
  risk_findings: [
    'cause_id',
    'created_at',
    'created_by_actor_id',
    'created_by_actor_type',
    'id',
    'kind',
    'operation_id',
    'policy_version_id',
    'severity',
    'source_event_id',
    'source_event_type',
    'status',
    'subject_id',
    'subject_type',
    'updated_at',
    'version',
  ],
};

/** D16 and the constraint indexes D5 and D8 need: name to the key part of its definition. */
const INDEXES: Readonly<Record<string, string>> = {
  deletion_decisions_pending_idx:
    "ON risk.deletion_decisions USING btree (window_ends_at) WHERE (decision = 'PENDING'::text)",
  deletion_decisions_vetoed_idx:
    "ON risk.deletion_decisions USING btree (subject_user_id) WHERE (decision = 'VETOED'::text)",
  deletion_decisions_intent_generation_key:
    'ON risk.deletion_decisions USING btree (intent_id, generation)',
  policy_versions_resolution_idx:
    'ON risk.policy_versions USING btree (policy_definition_id, state, effective_from, effective_to)',
  policy_versions_policy_definition_id_version_number_key:
    'ON risk.policy_versions USING btree (policy_definition_id, version_number)',
  policy_versions_id_policy_definition_id_key:
    'ON risk.policy_versions USING btree (id, policy_definition_id)',
  policy_conditions_pkey:
    'ON risk.policy_conditions USING btree (policy_version_id, parameter_name)',
  policy_decisions_policy_version_idx:
    'ON risk.policy_decisions USING btree (policy_definition_id, policy_version_id)',
  policy_decisions_subject_idx: 'ON risk.policy_decisions USING btree (subject_type, subject_id)',
  policy_decisions_evaluated_at_idx: 'ON risk.policy_decisions USING btree (evaluated_at)',
  policy_decisions_operation_id_key: 'ON risk.policy_decisions USING btree (operation_id)',
  retention_holds_active_subject_idx:
    "ON risk.retention_holds USING btree (subject_type, subject_id) WHERE (state = 'ACTIVE'::text)",
  risk_findings_cause_key:
    'ON risk.risk_findings USING btree (kind, subject_type, subject_id, cause_id) WHERE (cause_id IS NOT NULL)',
  risk_findings_queue_idx:
    "ON risk.risk_findings USING btree (created_at, id) WHERE (status = ANY (ARRAY['OPEN'::text, 'ACKNOWLEDGED'::text]))",
  risk_findings_subject_idx: 'ON risk.risk_findings USING btree (subject_type, subject_id)',
  risk_findings_operation_id_key: 'ON risk.risk_findings USING btree (operation_id)',
  eligibility_blocks_active_cause_key:
    "ON risk.eligibility_blocks USING btree (subject_type, subject_id, reason_code, cause_id) WHERE ((status = 'ACTIVE'::text) AND (cause_id IS NOT NULL))",
  // FIX-RISK-014 review item 2 (0086): one ACTIVE manual staff block per subject
  eligibility_blocks_active_manual_key:
    "ON risk.eligibility_blocks USING btree (subject_type, subject_id) WHERE ((status = 'ACTIVE'::text) AND (reason_code = 'MANUAL_STAFF_BLOCK'::text))",
  eligibility_blocks_active_subject_idx:
    "ON risk.eligibility_blocks USING btree (subject_type, subject_id) WHERE (status = 'ACTIVE'::text)",
  eligibility_blocks_subject_idx:
    'ON risk.eligibility_blocks USING btree (subject_type, subject_id, created_at DESC, id)',
  eligibility_blocks_operation_id_key: 'ON risk.eligibility_blocks USING btree (operation_id)',
  eligibility_blocks_clear_operation_id_key:
    'ON risk.eligibility_blocks USING btree (clear_operation_id)',
  manual_overrides_block_key:
    'ON risk.manual_overrides USING btree (block_id) WHERE (block_id IS NOT NULL)',
  manual_overrides_subject_idx:
    'ON risk.manual_overrides USING btree (subject_type, subject_id, created_at DESC, id)',
  manual_overrides_operation_id_key: 'ON risk.manual_overrides USING btree (operation_id)',
  incidents_work_order_idx: 'ON risk.incidents USING btree (work_order_id, created_at DESC, id)',
  incidents_reason_policy_version_idx: 'ON risk.incidents USING btree (reason_policy_version_id)',
  incidents_operation_id_key: 'ON risk.incidents USING btree (operation_id)',
  payment_facts_work_order_idx: 'ON risk.payment_facts USING btree (work_order_id, kind)',
  payment_facts_source_event_id_key: 'ON risk.payment_facts USING btree (source_event_id)',
  fraud_signals_work_order_idx:
    'ON risk.fraud_signals USING btree (work_order_id, detected_at DESC, id)',
  fraud_signals_kind_source_event_key: 'ON risk.fraud_signals USING btree (kind, source_event_id)',
  complaints_work_order_idx: 'ON risk.complaints USING btree (work_order_id, created_at DESC, id)',
  complaints_category_policy_version_idx:
    'ON risk.complaints USING btree (category_policy_version_id)',
  complaints_operation_id_key: 'ON risk.complaints USING btree (operation_id)',
  complaint_transitions_operation_id_key:
    'ON risk.complaint_transitions USING btree (operation_id)',
  complaint_transitions_step_key:
    'ON risk.complaint_transitions USING btree (complaint_id, to_status)',
  claims_work_order_idx: 'ON risk.claims USING btree (work_order_id, created_at, id)',
  claims_status_idx: 'ON risk.claims USING btree (status, created_at, id)',
  claims_incident_idx: 'ON risk.claims USING btree (incident_id) WHERE (incident_id IS NOT NULL)',
  claims_outcome_policy_version_idx:
    'ON risk.claims USING btree (outcome_policy_version_id) WHERE (outcome_policy_version_id IS NOT NULL)',
  claims_operation_id_key: 'ON risk.claims USING btree (operation_id)',
  claim_evidence_operation_id_key: 'ON risk.claim_evidence USING btree (operation_id)',
  claim_evidence_reference_key: 'ON risk.claim_evidence USING btree (claim_id, kind, reference_id)',
  claim_transitions_operation_id_key: 'ON risk.claim_transitions USING btree (operation_id)',
  claim_transitions_claim_step_key: 'ON risk.claim_transitions USING btree (claim_id, to_status)',
};

const CLASSIFICATION: Readonly<Record<string, string>> = {
  deletion_decisions: 'CONFIDENTIAL.',
  policy_definitions: 'INTERNAL.',
  policy_versions: 'INTERNAL.',
  policy_conditions: 'CONFIDENTIAL.',
  policy_decisions: 'CONFIDENTIAL.',
  retention_holds: 'RESTRICTED.',
  risk_findings: 'RESTRICTED.',
  eligibility_blocks: 'RESTRICTED.',
  manual_overrides: 'RESTRICTED.',
  incidents: 'CONFIDENTIAL.',
  complaints: 'CONFIDENTIAL.',
  complaint_transitions: 'CONFIDENTIAL.',
  claims: 'CONFIDENTIAL.',
  claim_evidence: 'CONFIDENTIAL.',
  claim_transitions: 'CONFIDENTIAL.',
  payment_facts: 'CONFIDENTIAL.',
  fraud_signals: 'RESTRICTED.',
};

interface Statement {
  readonly sql: string;
  readonly params: readonly QueryParam[];
}

/** One closed column: a refused value naming `constraint`, and a control value that is stored. */
interface ClosedColumnCase {
  readonly column: string;
  readonly constraint: string;
  readonly rejected: () => Statement;
  readonly control: () => Statement;
}

type Values = Readonly<Record<string, QueryParam>>;

/** An `INSERT` of `defaults` with `overrides`, every value bound, casts from `casts`. */
function insert(
  table: string,
  defaults: Values,
  overrides: Values,
  casts: Readonly<Record<string, string>> = {},
): Statement {
  const values = { ...defaults, ...overrides };
  const columns = Object.keys(values);
  const placeholders = columns.map((column, index) => {
    const cast = casts[column];
    return cast === undefined ? `$${String(index + 1)}` : `$${String(index + 1)}::${cast}`;
  });
  return {
    sql: `INSERT INTO risk.${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`,
    params: columns.map((column) => values[column] ?? null),
  };
}

describe('FIX-RISK-001 AC-01, AC-02, AC-11: the risk schema against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  /** Rows every case refers to, created through the repositories once. */
  const fixture = { definitionId: '', otherDefinitionId: '', versionId: '', otherVersionId: '' };
  let nextNumber = 1000;

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const definition = await registerPolicy(database);
    const other = await registerPolicy(database);
    fixture.definitionId = definition.id;
    fixture.otherDefinitionId = other.id;
    fixture.versionId = (await createDraft(database, definition.id)).id;
    fixture.otherVersionId = (await createDraft(database, other.id)).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01: the risk schema holds exactly the six tables and the nine trigger functions', async () => {
    const tables = await adm().rows<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'risk' AND table_type = 'BASE TABLE'",
    );
    expect(tables.map((row) => row.table_name).sort()).toEqual(RISK_TABLES);
    const functions = await adm().rows<{ name: string }>(
      "SELECT p.proname AS name FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace WHERE n.nspname = 'risk'",
    );
    expect(functions.map((row) => row.name).sort()).toEqual(RISK_FUNCTIONS);
    // no other kind of object (view, sequence, type) was created in risk
    const others = await adm().rows<{ relname: string }>(
      "SELECT c.relname FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace WHERE n.nspname = 'risk' AND c.relkind NOT IN ('r', 'i')",
    );
    expect(others).toEqual([]);
    const types = await adm().rows<{ typname: string }>(
      "SELECT t.typname FROM pg_type AS t JOIN pg_namespace AS n ON n.oid = t.typnamespace WHERE n.nspname = 'risk' AND t.typrelid = 0 AND t.typcategory <> 'A'",
    );
    expect(types).toEqual([]);
  });

  test('AC-01: no object of 0010 exists outside risk', async () => {
    const tables = await adm().rows<{ nspname: string }>(
      "SELECT n.nspname FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace WHERE c.relname = ANY($1::text[]) AND n.nspname <> 'risk'",
      [RISK_TABLES],
    );
    expect(tables).toEqual([]);
    // a function of another schema may share a generic name (reject_delete), but none names a
    // risk table: every function of 0010 is in risk
    const functions = await adm().rows<{ nspname: string; proname: string }>(
      "SELECT n.nspname, p.proname FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace WHERE n.nspname <> 'risk' AND p.prosrc ~ ('risk\\.(' || array_to_string($1::text[], '|') || ')')",
      [RISK_TABLES],
    );
    expect(functions).toEqual([]);
    // the same read finds the risk guards that name a risk table (in a statement or a message),
    // so it is not vacuous
    const own = await adm().rows<{ proname: string }>(
      "SELECT p.proname FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace WHERE n.nspname = 'risk' AND p.prosrc ~ ('risk\\.(' || array_to_string($1::text[], '|') || ')')",
      [RISK_TABLES],
    );
    expect(own.map((row) => row.proname).sort()).toEqual([
      'deletion_decisions_guard',
      'guard_claim_evidence_insert',
      'guard_claim_insert',
      'guard_claim_transition_insert',
      'guard_claim_update',
      'guard_complaint_insert',
      'guard_complaint_transition_insert',
      'guard_complaint_update',
      'guard_eligibility_block_insert',
      'guard_eligibility_block_update',
      'guard_exclusive_active',
      'guard_incident_insert',
      'guard_policy_condition_write',
      'guard_policy_definition_update',
      'guard_policy_version_transition',
      'guard_policy_version_update',
      'guard_retention_hold_transition',
      'guard_retention_hold_update',
      'guard_risk_finding_update',
    ]);
    // every trigger on a risk table runs a risk function, and no trigger elsewhere does
    const triggers = await adm().rows<{ table_schema: string; function_schema: string }>(
      "SELECT tn.nspname AS table_schema, fn.nspname AS function_schema FROM pg_trigger AS t JOIN pg_class AS c ON c.oid = t.tgrelid JOIN pg_namespace AS tn ON tn.oid = c.relnamespace JOIN pg_proc AS p ON p.oid = t.tgfoid JOIN pg_namespace AS fn ON fn.oid = p.pronamespace WHERE NOT t.tgisinternal AND (tn.nspname = 'risk' OR fn.nspname = 'risk')",
    );
    // 16 of 0010, the two lifecycle guards of 0013 (FIX-RISK-003 D13), the three of risk_findings
    // (0026, FIX-RISK-006: content guard, no delete, no truncate) and the three of eligibility_blocks
    // (0034, FIX-RISK-010: update guard, no delete, no truncate) plus its insert guard, and the three of
    // manual_overrides (0036, FIX-RISK-012: append-only update, no delete, no truncate)
    // and the three of deletion_decisions (0045, FIX-DIAG-008: update guard, no delete, no truncate)
    // and the four of incidents (0068, FIX-RISK-007: insert guard, no update, no delete, no truncate)
    // and the eight of 0075 (FIX-RISK-008): complaints (insert guard, update guard, no delete, no
    // truncate) and complaint_transitions (insert guard, no update, no delete, no truncate)
    // and the twelve of the claim tables (0078, FIX-RISK-009: the claim's insert and update guards, no
    // delete, no truncate; an insert guard, no update, no delete, no truncate on evidence and on
    // transitions, the two insert guards from the review round, MINOR-1)
    // and the six of 0106 (FIX-RISK-011): no update, no delete, no truncate on payment_facts and on
    // fraud_signals (the existing risk functions; no new one)
    expect(triggers.length).toBe(61);
    for (const trigger of triggers) {
      expect(trigger).toEqual({ table_schema: 'risk', function_schema: 'risk' });
    }
  });

  test('AC-01, AC-11: no foreign key leaves risk; the six inside it are the D4 and D8 keys, the policy version of a finding, the block of an override and the policy version of a deletion decision', async () => {
    const keys = await adm().rows<{ name: string; from_schema: string; to_schema: string }>(
      "SELECT k.conname AS name, sn.nspname AS from_schema, tn.nspname AS to_schema FROM pg_constraint AS k JOIN pg_class AS s ON s.oid = k.conrelid JOIN pg_namespace AS sn ON sn.oid = s.relnamespace JOIN pg_class AS t ON t.oid = k.confrelid JOIN pg_namespace AS tn ON tn.oid = t.relnamespace WHERE k.contype = 'f' AND (sn.nspname = 'risk' OR tn.nspname = 'risk')",
    );
    expect(keys.filter((key) => key.from_schema !== key.to_schema)).toEqual([]);
    expect(keys.map((key) => key.name).sort()).toEqual([
      'claim_evidence_claim_fkey',
      'claim_transitions_claim_fkey',
      'claims_incident_fkey',
      'claims_outcome_policy_version_fkey',
      'complaint_transitions_complaint_fkey',
      'complaints_category_policy_version_fkey',
      'deletion_decisions_policy_version_id_fkey',
      'fraud_signals_source_fact_fkey',
      'incidents_reason_policy_version_fkey',
      'manual_overrides_block_id_fkey',
      'policy_conditions_policy_version_id_fkey',
      'policy_decisions_policy_version_fkey',
      'policy_versions_policy_definition_id_fkey',
      'risk_findings_policy_version_id_fkey',
    ]);
  });

  test('AC-02: the D2 to D10 columns exist, the label is generated, no personal column', async () => {
    const rows = await adm().rows<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_generated: string;
    }>(
      "SELECT table_name, column_name, data_type, is_generated FROM information_schema.columns WHERE table_schema = 'risk'",
    );
    for (const table of RISK_TABLES) {
      expect(
        rows
          .filter((row) => row.table_name === table)
          .map((row) => row.column_name)
          .sort(),
      ).toEqual(COLUMNS[table]);
    }
    const column = (table: string, name: string) =>
      rows.find((row) => row.table_name === table && row.column_name === name);
    expect(column('policy_versions', 'policy_version')).toMatchObject({
      data_type: 'text',
      is_generated: 'ALWAYS',
    });
    expect(column('policy_conditions', 'value')).toMatchObject({ data_type: 'jsonb' });
    expect(column('policy_decisions', 'reason_codes')).toMatchObject({ data_type: 'ARRAY' });
    expect(column('policy_decisions', 'operation_id')).toMatchObject({ data_type: 'uuid' });
    // the optimistic-concurrency version on the two aggregates that are saved (D11)
    expect(
      rows
        .filter((row) => row.column_name === 'version')
        .map((row) => row.table_name)
        .sort(),
    ).toEqual([
      'claims',
      'complaints',
      'deletion_decisions',
      'eligibility_blocks',
      'incidents',
      'policy_versions',
      'retention_holds',
      'risk_findings',
    ]);
    // no expiry, duration or default period on a hold (invariant 9) or on an eligibility block (D-5)
    expect(
      rows.filter(
        (row) =>
          row.table_name === 'retention_holds' && /expir|duration|period/.test(row.column_name),
      ),
    ).toEqual([]);
    expect(
      rows.filter(
        (row) =>
          row.table_name === 'eligibility_blocks' &&
          /expir|duration|period|until|valid_to/.test(row.column_name),
      ),
    ).toEqual([]);
  });

  test('AC-02: each D16 index exists with its key columns, the hold index with its predicate', async () => {
    const rows = await adm().rows<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'risk'",
    );
    for (const [name, definition] of Object.entries(INDEXES)) {
      const index = rows.find((row) => row.indexname === name);
      expect(index?.indexdef, name).toContain(definition);
    }
    expect(
      rows.find((row) => row.indexname === 'policy_decisions_operation_id_key')?.indexdef,
    ).toMatch(/^CREATE UNIQUE INDEX/);
  });

  test('D15: every table carries its Data Architecture section 9 class', async () => {
    const rows = await adm().rows<{ relname: string; comment: string | null }>(
      "SELECT c.relname, obj_description(c.oid, 'pg_class') AS comment FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace WHERE n.nspname = 'risk' AND c.relkind = 'r'",
    );
    for (const row of rows) {
      expect(row.comment?.startsWith(CLASSIFICATION[row.relname] ?? '?'), row.relname).toBe(true);
    }
  });

  const definition = (overrides: Values = {}): Statement =>
    insert(
      'policy_definitions',
      { name: `fixture.schema-${newId().slice(0, 8)}`, owner: 'trust-risk' },
      overrides,
    );
  const version = (overrides: Values = {}): Statement => {
    nextNumber += 1;
    return insert(
      'policy_versions',
      {
        policy_definition_id: fixture.definitionId,
        version_number: nextNumber,
        created_by_actor_type: 'user',
        created_by_actor_id: newId(),
      },
      overrides,
    );
  };
  /** A recorded approval by a fresh user (ADR-0010 PE-19). */
  const approval = (): Values => ({
    approved_by_actor_type: 'user',
    approved_by_actor_id: newId(),
    approved_at: new Date(),
  });
  /** A scope of its own, so an ACTIVE control never meets another ACTIVE version. */
  const ownScope = (): Values => ({
    scope_country: 'US',
    scope_state: 'US-TX',
    scope_market_id: newId(),
  });
  const condition = (overrides: Values = {}): Statement =>
    insert(
      'policy_conditions',
      {
        policy_version_id: fixture.versionId,
        parameter_name: `p${newId().slice(0, 8)}`,
        value: '3',
      },
      overrides,
      { value: 'jsonb' },
    );
  const decision = (overrides: Values = {}): Statement =>
    insert(
      'policy_decisions',
      {
        operation_id: newId(),
        policy_definition_id: fixture.definitionId,
        policy_version_id: fixture.versionId,
        subject_type: 'job',
        subject_id: newId(),
        inputs_scope: '{}',
        inputs_context: 'null',
        outcome: 'deny',
        reason_codes: ['POLICY_UNRESOLVED'],
        evaluated_at: new Date(),
        service_version: 'test',
        correlation_id: newId(),
        actor_type: 'user',
        actor_id: newId(),
      },
      overrides,
      { inputs_scope: 'jsonb', inputs_context: 'jsonb', reason_codes: 'text[]' },
    );
  const hold = (overrides: Values = {}): Statement =>
    insert(
      'retention_holds',
      {
        subject_type: 'job',
        subject_id: newId(),
        kind: 'legal',
        reason: 'fixture hold',
        placed_by_actor_type: 'user',
        placed_by_actor_id: newId(),
      },
      overrides,
    );
  const released = (): Values => ({
    state: 'RELEASED',
    released_at: new Date(Date.now() + 1000),
    released_by_actor_type: 'user',
    released_by_actor_id: newId(),
    release_reason: 'fixture release',
  });

  const CASES: readonly ClosedColumnCase[] = [
    {
      column: 'policy_definitions.name (the definePolicy grammar)',
      constraint: 'policy_definitions_name_check',
      rejected: () => definition({ name: 'Not A Policy Name' }),
      control: () => definition(),
    },
    {
      column: 'policy_versions.state (ADR-0010 PE-12)',
      constraint: 'policy_versions_state_check',
      rejected: () => version({ state: 'PUBLISHED' }),
      control: () => version({ state: 'RETIRED' }),
    },
    {
      column: 'policy_versions.version_number',
      constraint: 'policy_versions_version_number_check',
      rejected: () => version({ version_number: 0 }),
      control: () => version(),
    },
    {
      column: 'policy_versions.scope_country (ISO 3166-1 alpha-2 form)',
      constraint: 'policy_versions_scope_country_check',
      rejected: () => version({ scope_country: 'us' }),
      control: () => version({ scope_country: 'US' }),
    },
    {
      column: 'policy_versions.scope_state (ISO 3166-2 form)',
      constraint: 'policy_versions_scope_state_check',
      rejected: () => version({ scope_country: 'US', scope_state: 'US-TEXAS' }),
      control: () => version({ scope_country: 'US', scope_state: 'US-TX' }),
    },
    {
      column: 'policy_versions scope state inside its country',
      constraint: 'policy_versions_scope_state_country_check',
      rejected: () => version({ scope_country: 'US', scope_state: 'CA-ON' }),
      control: () => version({ scope_country: 'CA', scope_state: 'CA-ON' }),
    },
    {
      column: 'policy_versions scope path (state without country)',
      constraint: 'policy_versions_scope_path_check',
      rejected: () => version({ scope_state: 'US-TX' }),
      control: () => version({ scope_country: 'US', scope_state: 'US-TX' }),
    },
    {
      column: 'policy_versions scope path (service region without market)',
      constraint: 'policy_versions_scope_path_check',
      rejected: () =>
        version({ scope_country: 'US', scope_state: 'US-TX', scope_service_region_id: newId() }),
      control: () =>
        version({
          scope_country: 'US',
          scope_state: 'US-TX',
          scope_market_id: newId(),
          scope_service_region_id: newId(),
        }),
    },
    {
      column: 'policy_versions.scope_trade_id (no trade node, PE-2)',
      constraint: 'policy_versions_scope_trade_id_check',
      rejected: () => version({ scope_trade_id: newId() }),
      control: () => version({ scope_trade_id: null }),
    },
    {
      column: 'policy_versions.created_by_actor_type (user or system)',
      constraint: 'policy_versions_created_by_actor_type_check',
      rejected: () => version({ created_by_actor_type: 'anonymous' }),
      control: () => version({ created_by_actor_type: 'system' }),
    },
    {
      column: 'policy_versions approval (actor and time together)',
      constraint: 'policy_versions_approved_by_check',
      rejected: () => version({ approved_by_actor_type: 'user', approved_by_actor_id: newId() }),
      control: () =>
        version({
          approved_by_actor_type: 'user',
          approved_by_actor_id: newId(),
          approved_at: new Date(),
        }),
    },
    {
      column: 'policy_versions effective window',
      constraint: 'policy_versions_effective_window_check',
      rejected: () =>
        version({ effective_from: new Date(Date.now() + 1000), effective_to: new Date() }),
      control: () => {
        const instant = new Date();
        return version({ effective_from: instant, effective_to: instant });
      },
    },
    {
      column: 'policy_versions ACTIVE needs a start and an activation time',
      constraint: 'policy_versions_active_check',
      // the rejected row also lacks an approval; CHECK constraints are tested in name order, so
      // policy_versions_active_check is still the one reported (FIX-RISK-003 D13)
      rejected: () => version({ ...ownScope(), state: 'ACTIVE', effective_from: new Date() }),
      control: () =>
        version({
          ...ownScope(),
          state: 'ACTIVE',
          effective_from: new Date(),
          activated_at: new Date(),
          ...approval(),
        }),
    },
    {
      column: 'policy_versions APPROVED or ACTIVE carries its approval (FIX-RISK-003 D13)',
      constraint: 'policy_versions_approval_present_check',
      rejected: () => version({ state: 'APPROVED' }),
      control: () => version({ state: 'APPROVED', ...approval() }),
    },
    {
      column: 'policy_conditions.parameter_name (the definePolicy grammar)',
      constraint: 'policy_conditions_parameter_name_check',
      rejected: () => condition({ parameter_name: 'Not-A-Name' }),
      control: () => condition(),
    },
    {
      column: 'policy_conditions.value (a placeholder is exactly kind and decision)',
      constraint: 'policy_conditions_value_check',
      rejected: () => condition({ value: '{"kind":"unresolved","decision":"FD-09","default":3}' }),
      control: () => condition({ value: '{"kind":"unresolved","decision":"FD-09"}' }),
    },
    {
      column: 'policy_conditions.value (no null)',
      constraint: 'policy_conditions_value_check',
      rejected: () => condition({ value: 'null' }),
      control: () => condition({ value: '["a","b"]' }),
    },
    {
      column: 'policy_decisions.outcome',
      constraint: 'policy_decisions_outcome_check',
      rejected: () => decision({ outcome: 'maybe' }),
      control: () => decision({ outcome: 'review' }),
    },
    {
      column: 'policy_decisions.reason_codes (non-empty, the reason-code grammar)',
      constraint: 'policy_decisions_reason_codes_check',
      rejected: () => decision({ reason_codes: [] }),
      control: () => decision({ reason_codes: ['POLICY_UNRESOLVED', 'LIMIT_EXCEEDED'] }),
    },
    {
      column: 'policy_decisions.inputs_scope (an object)',
      constraint: 'policy_decisions_inputs_scope_check',
      rejected: () => decision({ inputs_scope: '[]' }),
      control: () => decision({ inputs_scope: '{"country":"US"}' }),
    },
    {
      column: 'policy_decisions.subject_type',
      constraint: 'policy_decisions_subject_type_check',
      rejected: () => decision({ subject_type: 'Work Order' }),
      control: () => decision({ subject_type: 'work-order' }),
    },
    {
      column: 'policy_decisions.actor_type (user or system, no anonymous)',
      constraint: 'policy_decisions_actor_type_check',
      rejected: () => decision({ actor_type: 'anonymous' }),
      control: () => decision({ actor_type: 'system' }),
    },
    {
      column: 'policy_decisions names exactly one version of its policy (D8)',
      constraint: 'policy_decisions_policy_version_fkey',
      rejected: () => decision({ policy_version_id: fixture.otherVersionId }),
      control: () =>
        decision({
          policy_definition_id: fixture.otherDefinitionId,
          policy_version_id: fixture.otherVersionId,
        }),
    },
    {
      column: 'retention_holds.kind (legal or claim)',
      constraint: 'retention_holds_kind_check',
      rejected: () => hold({ kind: 'regulatory' }),
      control: () => hold({ kind: 'claim' }),
    },
    {
      column: 'retention_holds.state',
      constraint: 'retention_holds_state_check',
      rejected: () => hold({ state: 'EXPIRED' }),
      control: () => hold({ state: 'ACTIVE' }),
    },
    {
      column: 'retention_holds release fields exactly when RELEASED',
      constraint: 'retention_holds_release_check',
      rejected: () => hold({ state: 'RELEASED' }),
      control: () => hold(released()),
    },
    {
      column: 'retention_holds.reason (non-blank, no control character)',
      constraint: 'retention_holds_reason_check',
      rejected: () => hold({ reason: 'line one\nline two' }),
      control: () => hold({ reason: 'claim reference' }),
    },
    {
      column: 'retention_holds.placed_by_actor_type',
      constraint: 'retention_holds_placed_by_actor_type_check',
      rejected: () => hold({ placed_by_actor_type: 'provider' }),
      control: () => hold({ placed_by_actor_type: 'system' }),
    },
  ];

  test.each(CASES)(
    '$column refuses a value outside its set with $constraint; a valid value is stored',
    async ({ constraint, rejected, control }) => {
      const refused = rejected();
      const error = await appRejection(
        db().transaction((tx) => write(tx, refused.sql, refused.params)),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(error.details).toBeUndefined();
      expect(constraintOf(error)).toBe(constraint);
      const valid = control();
      const stored = await db().transaction((tx) => write(tx, valid.sql, valid.params));
      expect(stored.rowCount).toBe(1);
    },
  );
});
