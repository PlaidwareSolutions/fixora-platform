import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  EVIDENCE_DELETION_STATUSES,
  EVIDENCE_KINDS,
  EVIDENCE_PROCESSING_STATUSES,
  EVIDENCE_RETENTION_POLICIES,
  FINDING_SOURCE_TYPES,
  OPERATION_AGGREGATES,
  PRICE_LINE_KINDS,
  REJECTION_PATHS,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
  WORK_STARTS,
} from '../../domain/value-objects/vocabulary.js';
import { useTestDatabase } from './service.test-support.js';

/**
 * AC-1, AC-2 and AC-4 of FIX-SVC-001 against a real PostgreSQL: migration `0053` creates the eleven
 * entities and the idempotency table, no foreign key crosses a schema, no column stores what the
 * open decisions forbid, every table has exactly the columns the plan names, and every vocabulary
 * of the domain equals its named CHECK.
 */
const ENTITY_TABLES = Object.freeze({
  WorkOrder: 'work_orders',
  TechnicianFinding: 'technician_findings',
  ScopeVersion: 'scope_versions',
  ScopeConfirmation: 'scope_confirmations',
  ScopeChange: 'scope_changes',
  WorkTask: 'work_tasks',
  InstalledPart: 'installed_parts',
  CompletionEvidence: 'completion_evidence',
  TechnicianCompletion: 'technician_completions',
  CustomerSignoff: 'customer_signoffs',
  ServiceOutcome: 'service_outcomes',
  // FIX-SVC-002 review M3 (migration `_service-rejection-path-and-completion-decision.sql`; OD-W5-06): not a section 3 entity, a work-order child
  RejectionPathChoice: 'rejection_path_choices',
  // FIX-SVC-006 (migration `_service-scope-price.sql`; OD-W6-04 option A): the price of a scope version and its lines
  ScopeVersionPrice: 'scope_version_prices',
  ScopeVersionPriceLine: 'scope_version_price_lines',
  // FIX-SVC-007 (migration `_service-exception-records.sql`; OD-W5-02 option B): the records a person must look at
  NeedsPersonRecord: 'needs_person_records',
  RefusedCompletion: 'refused_completions',
  // FIX-HO-014 Part 3 (migration `_service-customer-concerns.sql`; OD-W7-07 option A): the homeowner's statements of a problem
  CustomerConcern: 'customer_concerns',
} as const);

/** FIX-SVC-006 D-1: the only money columns, and the only tables that hold them (ADR-0018 M-4, M-5). */
const PRICE_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  scope_version_prices: ['total_minor', 'currency'],
  scope_version_price_lines: ['amount_minor', 'currency'],
});

describe('FIX-SVC-001 AC-1, AC-2, AC-4: the service schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'service'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
  };
  const columnNames = async (): Promise<string[]> =>
    (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'service'`,
      )
    ).map((r) => r.column_name);

  test('every entity of specification section 3 has its table, and the idempotency table exists', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'service'`,
      )
    ).map((r) => r.table_name);
    expect(tables.sort()).toEqual([...Object.values(ENTITY_TABLES), 'aggregate_operations'].sort());
  });

  test('no foreign key leaves the service schema, and no other schema points into it (D-3)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'service'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'service'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  // `reason` stays forbidden: OD-W5-06 option A decides no reason column (only its placeholder spoke of
  // recorded reasons), and the outcome after a rejection is a work-order fact for FIX-SVC-002
  // FIX-SVC-006 (OD-W6-04 option A lifts OD-W5-04 for technician-confirmed prices only): the price
  // tables' amount and currency columns are the one exception; no fee, payment, tax, estimate or
  // discount column exists anywhere, and no other table holds an amount or a currency
  test('no column stores a price, a payment, an address, a role, a window or a policy value, except the technician-confirmed price (D-15, OD-W5-04, FIX-SVC-006)', async () => {
    const located = await rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'service'`,
    );
    const allowed = (r: { table_name: string; column_name: string }) =>
      PRICE_COLUMNS[r.table_name]?.includes(r.column_name) === true;
    const forbidden =
      /(^|_)(price|fee|fees|payment|payments|amount|currency|cents|charge|cost|quote|estimate|tax|discount|refund|payout|street|address|latitude|longitude|role|permission|membership|ttl|duration|window|deadline|reminder|retention_days|retention_period|expires|limit|max|reason|threshold|checklist)(_|$)/;
    expect(
      located
        .filter((r) => !allowed(r))
        .map((r) => r.column_name)
        .filter((name) => forbidden.test(name) || name.endsWith('_minor')),
    ).toEqual([]);
    expect(
      (await columnNames()).filter((name) =>
        /(^|_)(fee|fees|payment|tax|estimate|discount|refund|payout)(_|$)/.test(name),
      ),
    ).toEqual([]);
  });

  test('a version column exists on the three aggregate roots and nowhere else (D-17)', async () => {
    const withVersion = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'service' AND column_name = 'version'`,
      )
    ).map((r) => r.table_name);
    expect(withVersion.sort()).toEqual(['completion_evidence', 'scope_changes', 'work_orders']);
  });

  test('no row is seeded', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT (SELECT count(*) FROM service.work_orders)
            + (SELECT count(*) FROM service.scope_versions)
            + (SELECT count(*) FROM service.completion_evidence)
            + (SELECT count(*) FROM service.aggregate_operations) AS total`,
    );
    expect(counts[0]?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['work_orders_state_check', WORK_ORDER_STATES],
      ['work_orders_work_start_check', WORK_STARTS],
      ['technician_findings_source_type_check', FINDING_SOURCE_TYPES],
      ['scope_changes_status_check', SCOPE_CHANGE_STATUSES],
      ['completion_evidence_evidence_kind_check', EVIDENCE_KINDS],
      ['completion_evidence_processing_status_check', EVIDENCE_PROCESSING_STATUSES],
      ['completion_evidence_deletion_status_check', EVIDENCE_DELETION_STATUSES],
      ['completion_evidence_retention_policy_check', EVIDENCE_RETENTION_POLICIES],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
      ['rejection_path_choices_choice_check', REJECTION_PATHS],
      ['scope_version_price_lines_line_kind_check', PRICE_LINE_KINDS],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('state, technician and time fields used by operational queries are indexed (specification section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'service'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'work_orders USING btree (state, state_changed_at)',
      'work_orders USING btree (technician_id, state)',
      'work_orders USING btree (service_request_id)',
      'work_orders_assignment_key ON service.work_orders USING btree (assignment_id)',
      'scope_changes USING btree (work_order_id, status)',
      // OD-W5-06 option A: one pending change per work order
      "scope_changes_one_pending_per_work_order_key ON service.scope_changes USING btree (work_order_id) WHERE (status = 'PENDING'::text)",
      // FIX-SVC-003 D-6, migration 0054: open = not in the machine's terminal states
      "work_orders_one_open_per_service_request_key ON service.work_orders USING btree (service_request_id) WHERE (state <> ALL (ARRAY['CLOSED'::text, 'CANCELLED'::text]))",
      'completion_evidence USING btree (work_order_id, evidence_kind)',
      'aggregate_operations USING btree (recorded_at)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('every table carries its classification comment; the evidence table is RESTRICTED and free text is marked (D-18)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'service'::regnamespace AND c.relkind = 'r'`,
    );
    // FIX-SVC-007: + needs_person_records, refused_completions (15 -> 17)
    // FIX-HO-014 Part 3: + customer_concerns (17 -> 18)
    expect(comments).toHaveLength(18);
    const level = (name: string) => comments.find((r) => r.name === name)?.comment?.split(':')[0];
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED):/);
    }
    expect(level('completion_evidence')).toBe('RESTRICTED');
    for (const name of [
      'scope_confirmations',
      'technician_completions',
      'aggregate_operations',
      'rejection_path_choices',
    ]) {
      expect(level(name), name).toBe('INTERNAL');
    }
    // FIX-HO-014 Part 3: the homeowner's free-text statement is personal data
    expect(level('customer_concerns')).toBe('CONFIDENTIAL');
    const columns = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'service'::regnamespace AND c.relkind = 'r' AND a.attnum > 0
         AND col_description(c.oid, a.attnum) IS NOT NULL`,
    );
    expect(columns.map((r) => r.name).sort()).toEqual(
      [
        'technician_findings.description',
        'scope_versions.work_description',
        'scope_changes.decided_by_user_id',
        'work_tasks.description',
        'installed_parts.description',
        'installed_parts.serial_number',
        // FIX-SVC-008 D-1: the home equipment item the part was fitted to
        'installed_parts.equipment_id',
        'completion_evidence.object_key',
        'customer_signoffs.signed_off_by_user_id',
        'customer_signoffs.recorded_by_user_id',
        'service_outcomes.summary',
        'rejection_path_choices.confirmed_by_user_id',
        'technician_completions.policy_decision_id',
        // FIX-SVC-006: the amounts of a technician-confirmed price
        'scope_version_prices.total_minor',
        'scope_version_price_lines.amount_minor',
        // FIX-HO-014 Part 3: the homeowner's own statement and its author (personal data)
        'customer_concerns.statement',
        'customer_concerns.reported_by_user_id',
      ].sort(),
    );
    for (const row of columns) {
      if (row.name === 'technician_completions.policy_decision_id') {
        // a Trust & Risk decision id: a reference, not personal data
        expect(row.comment, row.name).toMatch(/^INTERNAL: /);
        continue;
      }
      expect(row.comment, row.name).toMatch(/^(CONFIDENTIAL|RESTRICTED): .*never logged/);
    }
  });

  test('every table has EXACTLY the columns the plan names: nothing for a price, a rule or an open decision slips in', async () => {
    const expected: Readonly<Record<string, readonly string[]>> = {
      work_orders: [
        'id',
        'service_request_id',
        'assignment_id',
        'technician_id',
        'state',
        'state_changed_at',
        // G-FUL-002-1 step 2 (migration 0163): kept by the database, also after CANCELLED
        'work_start',
        'version',
        'created_at',
        'updated_at',
      ],
      technician_findings: [
        'id',
        'work_order_id',
        'technician_id',
        'source_type',
        'description',
        'observed_at',
        'supersedes_finding_id',
        'created_at',
      ],
      scope_versions: [
        'id',
        'work_order_id',
        'version_number',
        'based_on_scope_version_id',
        'work_description',
        'authored_by_technician_id',
        'created_at',
      ],
      scope_confirmations: [
        'id',
        'work_order_id',
        'scope_version_id',
        'confirmed_by_technician_id',
        'confirmed_at',
        'created_at',
      ],
      scope_changes: [
        'id',
        'work_order_id',
        'base_scope_version_id',
        'proposed_scope_version_id',
        'requested_by_technician_id',
        'requested_at',
        'status',
        'status_changed_at',
        'decided_by_user_id',
        'decided_at',
        'version',
        'created_at',
        'updated_at',
      ],
      work_tasks: [
        'id',
        'work_order_id',
        'scope_version_id',
        'description',
        'performed_by_technician_id',
        'completed_at',
        'created_at',
      ],
      installed_parts: [
        'id',
        'work_order_id',
        'work_task_id',
        'description',
        'manufacturer',
        'model_number',
        'serial_number',
        'quantity',
        'installed_by_technician_id',
        'installed_at',
        'supersedes_installed_part_id',
        'created_at',
        // FIX-SVC-008 D-1 (expand-only, appended)
        'equipment_id',
      ],
      completion_evidence: [
        'id',
        'work_order_id',
        'evidence_kind',
        'owner_domain',
        'bucket',
        'object_key',
        'content_type',
        'size_bytes',
        'checksum',
        'classification',
        'retention_policy',
        'deletion_status',
        'uploaded_by',
        'uploaded_at',
        'verified_at',
        'processing_status',
        'version',
        'created_at',
        'updated_at',
      ],
      technician_completions: [
        'id',
        'work_order_id',
        'completed_by_technician_id',
        'completed_at',
        'policy_decision_id',
        'created_at',
      ],
      // FIX-SVC-007 (plan D-2, D-4): ids, closed codes and instants only
      needs_person_records: [
        'id',
        'kind',
        'error_code',
        'service_request_id',
        'assignment_id',
        'work_order_id',
        'source_event_id',
        'recorded_at',
      ],
      refused_completions: [
        'id',
        'work_order_id',
        'service_request_id',
        'technician_id',
        'work_order_version',
        'refusal_code',
        'basis',
        'policy_decision_id',
        'attempted_at',
        'recorded_at',
      ],
      rejection_path_choices: [
        'id',
        'work_order_id',
        'scope_change_id',
        'choice',
        'chosen_by_technician_id',
        'chosen_at',
        'confirmed_by_user_id',
        'confirmed_at',
        'created_at',
      ],
      customer_signoffs: [
        'id',
        'work_order_id',
        'technician_completion_id',
        'signed_off_by_user_id',
        'recorded_by_user_id',
        'signed_off_at',
        'created_at',
      ],
      // FIX-HO-014 Part 3: the homeowner's statement of a problem (OD-W7-07 option A)
      customer_concerns: [
        'id',
        'work_order_id',
        'reported_by_user_id',
        'statement',
        'work_order_version',
        'work_order_state',
        'reported_at',
        'created_at',
      ],
      service_outcomes: [
        'id',
        'work_order_id',
        'outcome_code',
        'summary',
        'recorded_by_actor_id',
        'recorded_at',
        'supersedes_outcome_id',
        'created_at',
      ],
      // FIX-SVC-006 D-1: the price of a scope version and its lines (ADR-0018 M-4, M-5)
      scope_version_prices: [
        'scope_version_id',
        'work_order_id',
        'total_minor',
        'currency',
        'created_at',
      ],
      scope_version_price_lines: [
        'id',
        'scope_version_id',
        'line_kind',
        'amount_minor',
        'currency',
        'created_at',
      ],
      aggregate_operations: [
        'aggregate_type',
        'aggregate_id',
        'operation_id',
        'command',
        'recorded_at',
      ],
    };
    const actual = await rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'service'`,
    );
    const byTable = new Map<string, string[]>();
    for (const { table_name, column_name } of actual) {
      byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
    }
    expect([...byTable.keys()].sort()).toEqual(Object.keys(expected).sort());
    for (const [table, columns] of Object.entries(expected)) {
      expect((byTable.get(table) ?? []).sort(), table).toEqual([...columns].sort());
    }
  });

  test('every table refuses DELETE and TRUNCATE by a trigger (D-12)', async () => {
    const triggers = await rows<{ table_name: string; events: string }>(
      `SELECT c.relname AS table_name,
              coalesce(string_agg(CASE WHEN t.tgtype & 8 <> 0 THEN 'DELETE' END, ','), '') ||
              ',' || coalesce(string_agg(CASE WHEN t.tgtype & 32 <> 0 THEN 'TRUNCATE' END, ','), '')
                AS events
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       WHERE c.relnamespace = 'service'::regnamespace AND NOT t.tgisinternal
       GROUP BY c.relname`,
    );
    const guarded = new Set(
      triggers
        .filter((t) => t.events.includes('DELETE') && t.events.includes('TRUNCATE'))
        .map((t) => t.table_name),
    );
    for (const table of Object.values(ENTITY_TABLES)) expect(guarded.has(table), table).toBe(true);
  });
});
