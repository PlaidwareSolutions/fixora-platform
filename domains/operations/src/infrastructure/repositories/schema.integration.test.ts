import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { MANUAL_ACTION_STATES, OPS_CASE_STATES } from '../../domain/value-objects/vocabulary.js';
import { refusal, useTestDatabase } from './operations.test-support.js';

/**
 * AC-1 and AC-2 of FIX-OPS-001 against a real PostgreSQL (and, since FIX-OPS-004 Part A1, the signal record of migration 0104): the `operations-foundation` migration creates the eight tables
 * of specification section 3 and nothing else, no foreign key crosses a schema, no column stores
 * what the founder's decisions and the open decisions forbid, every vocabulary equals its named
 * CHECK, the note text is RESTRICTED and unindexed, and every table refuses TRUNCATE.
 */
const TABLES = Object.freeze({
  OpsCase: 'ops_cases',
  OpsQueue: 'ops_queues',
  OpsAssignment: 'ops_assignments',
  OpsEscalation: 'ops_escalations',
  InternalNote: 'internal_notes',
  ManualAction: 'manual_actions',
  SLA: 'slas',
  RunbookReference: 'runbook_references',
  // FIX-OPS-004 Part A1 (plan D-6; migration 0104): the signals a case received
  OpsCaseSignal: 'ops_case_signals',
  // FIX-OPS-004 Part A2 (plan D-15; migration 0135): the unified timeline projection
  TimelineEntry: 'timeline_entries',
} as const);

describe('FIX-OPS-001 AC-1, AC-2: the operations schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'operations'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
  };
  const columns = async (): Promise<{ table_name: string; column_name: string }[]> =>
    rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'operations' ORDER BY table_name, ordinal_position`,
    );

  test('the eight entities of specification section 3 have their tables, and nothing else (D-1, D-15)', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'operations'`,
      )
    ).map((r) => r.table_name);
    expect(tables.sort()).toEqual(Object.values(TABLES).sort());
    expect(tables).not.toContain('aggregate_operations');
  });

  test('every table has exactly the columns the plan names', async () => {
    const byTable = new Map<string, string[]>();
    for (const { table_name, column_name } of await columns()) {
      byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
    }
    expect(Object.fromEntries(byTable)).toEqual({
      ops_queues: ['id', 'queue_key', 'created_at'],
      ops_cases: [
        'id',
        'case_kind',
        'subject_type',
        'subject_id',
        'ops_queue_id',
        'state',
        'state_changed_at',
        'opened_at',
        'version',
        'created_at',
        'updated_at',
      ],
      ops_assignments: [
        'id',
        'ops_case_id',
        'assignee_user_id',
        'assigned_by_user_id',
        'assigned_at',
        'ended_at',
        'created_at',
      ],
      ops_escalations: [
        'id',
        'ops_case_id',
        'escalated_by_user_id',
        'reason_code',
        'escalated_at',
        'created_at',
      ],
      internal_notes: [
        'id',
        'ops_case_id',
        'author_user_id',
        'body_text',
        'written_at',
        'created_at',
      ],
      manual_actions: [
        'id',
        'ops_case_id',
        'action_kind',
        'target_type',
        'target_id',
        'reason_code',
        'proposed_by_user_id',
        'proposed_at',
        'state',
        'state_changed_at',
        'authorized_by_user_id',
        'authorized_at',
        'execution_operation_id',
        'execution_started_at',
        'outcome_code',
        'finished_at',
        'version',
        'created_at',
        'updated_at',
        // FIX-OPS-006 D-1 (migration 0138)
        'recorded_input',
      ],
      slas: ['id', 'ops_queue_id', 'created_at'],
      ops_case_signals: [
        'id',
        'ops_case_id',
        'event_id',
        'event_type',
        'effect',
        'occurred_at',
        'received_at',
        'created_at',
      ],
      timeline_entries: [
        'id',
        'event_id',
        'event_type',
        'event_version',
        'producer',
        'subject_type',
        'subject_id',
        'occurred_at',
        'recorded_at',
      ],
      runbook_references: [
        'id',
        'runbook_key',
        'document_path',
        'ops_queue_id',
        'version',
        'created_at',
        'updated_at',
      ],
    });
  });

  test('no foreign key leaves the operations schema, and no other schema points into it (D-2)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'operations'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'operations'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
    // the in-schema keys hold the aggregates together
    const inSchema = (
      await rows<{ conname: string }>(
        `SELECT conname FROM pg_constraint
         WHERE contype = 'f' AND connamespace = 'operations'::regnamespace ORDER BY conname`,
      )
    ).map((r) => r.conname);
    expect(inSchema).toEqual([
      'internal_notes_ops_case_id_fkey',
      'manual_actions_ops_case_id_fkey',
      'ops_assignments_ops_case_id_fkey',
      'ops_case_signals_ops_case_id_fkey',
      'ops_cases_ops_queue_id_fkey',
      'ops_escalations_ops_case_id_fkey',
      'runbook_references_ops_queue_id_fkey',
      'slas_ops_queue_id_fkey',
    ]);
  });

  test('no column stores money, contact data, a role, a target or threshold, a period or copied state (D-14)', async () => {
    const forbidden =
      /(^|_)(amount|money|price|fee|cost|payment|currency|email|phone|address|contact|name|title|role|roles|permission|permissions|scope|grant|target_minutes|threshold|deadline|due|due_at|priority|sla_target|ttl|duration|window|expires|retention_days|retention_period|status_copy|search|tsv|tsvector|summary|description|comment|url|link)(_|$)/;
    expect(
      (await columns())
        .map((c) => `${c.table_name}.${c.column_name}`)
        .filter((name) => forbidden.test(name.split('.')[1] ?? '')),
    ).toEqual([]);
  });

  test('a version column exists on the three versioned roots and nowhere else (D-16)', async () => {
    const withVersion = (await columns())
      .filter((c) => c.column_name === 'version')
      .map((c) => c.table_name);
    expect(withVersion.sort()).toEqual(['manual_actions', 'ops_cases', 'runbook_references']);
  });

  test('no row is seeded but the queues of FIX-OPS-002, FIX-OPS-004 D-22 and FIX-GROW-006 D-4: no case, runbook or SLA (D-10)', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT ${Object.values(TABLES)
        .filter((t) => t !== 'ops_queues')
        .map((t) => `(SELECT count(*) FROM operations.${t})`)
        .join(' + ')} AS total`,
    );
    expect(counts[0]?.total).toBe('0');
    // FIX-OPS-002 D-3 (OD-W8-15 A): migration operations-case-queues seeds one queue per case kind
    const queues = await rows<{ queue_key: string }>(
      'SELECT queue_key FROM operations.ops_queues ORDER BY queue_key',
    );
    expect(queues.map((q) => q.queue_key)).toEqual([
      // FIX-GROW-006 D-4: migration operations-campaign-queue
      'CAMPAIGN',
      'COMPLAINT_CLAIM',
      'CREDENTIAL',
      'DISPATCH',
      'NOTIFICATION_FAILURE',
      // FIX-OPS-004 D-22: migration operations-payment-queue
      'PAYMENT',
      'SAFETY',
      'SERVICE_RECOVERY',
    ]);
  });

  test('every vocabulary equals its named CHECK (D-3)', async () => {
    expect(await literalsOf('ops_cases_state_check')).toEqual([...OPS_CASE_STATES].sort());
    expect(await literalsOf('manual_actions_state_check')).toEqual(
      [...MANUAL_ACTION_STATES].sort(),
    );
  });

  test('state, time, queue, subject, target and staff fields used by operational queries are indexed (section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'operations'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'ops_cases USING btree (state, state_changed_at)',
      'ops_cases USING btree (ops_queue_id, state, opened_at)',
      'ops_cases USING btree (subject_type, subject_id, case_kind)',
      'ops_assignments_current_key ON operations.ops_assignments USING btree (ops_case_id) WHERE (ended_at IS NULL)',
      'ops_assignments USING btree (ops_case_id, assigned_at)',
      'ops_assignments USING btree (assignee_user_id) WHERE (ended_at IS NULL)',
      'ops_escalations USING btree (ops_case_id, escalated_at)',
      'internal_notes USING btree (ops_case_id, written_at)',
      'manual_actions USING btree (state, state_changed_at)',
      'manual_actions USING btree (ops_case_id, proposed_at) WHERE (ops_case_id IS NOT NULL)',
      'manual_actions USING btree (target_type, target_id)',
      'manual_actions_execution_operation_key ON operations.manual_actions USING btree (execution_operation_id)',
      'ops_queues_queue_key_key ON operations.ops_queues USING btree (queue_key)',
      'runbook_references_runbook_key_key ON operations.runbook_references USING btree (runbook_key)',
      'runbook_references USING btree (ops_queue_id) WHERE (ops_queue_id IS NOT NULL)',
      // FIX-OPS-004 D-6, D-7
      "ops_cases_working_subject_kind_key ON operations.ops_cases USING btree (case_kind, subject_type, subject_id) WHERE (state <> ALL (ARRAY['RESOLVED'::text, 'CLOSED'::text]))",
      'ops_case_signals_case_event_key ON operations.ops_case_signals USING btree (ops_case_id, event_id)',
      'ops_case_signals USING btree (event_id)',
      'ops_case_signals USING btree (ops_case_id, received_at)',
      // FIX-OPS-004 Part A2 D-15
      'timeline_entries_event_subject_key ON operations.timeline_entries USING btree (event_id, subject_type, subject_id)',
      'timeline_entries USING btree (subject_type, subject_id, occurred_at, id)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('the subject lookup is not unique; the one-working-case rule is the partial key of FIX-OPS-004 (D-7)', async () => {
    const [row] = await rows<{ unique: boolean }>(
      `SELECT i.indisunique AS unique FROM pg_index i
       WHERE i.indexrelid = 'operations.ops_cases_subject_kind_idx'::regclass`,
    );
    expect(row?.unique).toBe(false);
    const [working] = await rows<{ unique: boolean }>(
      `SELECT i.indisunique AS unique FROM pg_index i
       WHERE i.indexrelid = 'operations.ops_cases_working_subject_kind_key'::regclass`,
    );
    expect(working?.unique).toBe(true);
  });

  test('FIX-OPS-004 D-7: a second working case of a kind about a subject is refused; after RESOLVED one opens', async () => {
    const [queue] = await rows<{ id: string }>(
      `SELECT id FROM operations.ops_queues WHERE queue_key = 'DISPATCH'`,
    );
    const subject = '5e7d1c2b-3a4f-4b6c-9d8e-0000004d0701';
    const insert = (state: string) =>
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.ops_cases (case_kind, subject_type, subject_id, ops_queue_id, state, opened_at)
           VALUES ('DISPATCH', 'SERVICE_REQUEST', $1, $2, $3, now())`,
          [subject, queue?.id ?? '', state],
        ),
      );
    await insert('RESOLVED');
    await insert('CLOSED');
    await insert('ESCALATED');
    const refused = await refusal(insert('OPEN'));
    expect(refused.constraint).toBe('ops_cases_working_subject_kind_key');
  });

  test('no index, key or constraint covers the note text: notes are not searchable (D-7; OD-W8-06, OD-W8-07)', async () => {
    const covering = await rows<{ name: string }>(
      `SELECT i.indexrelid::regclass::text AS name FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = 'operations.internal_notes'::regclass AND a.attname = 'body_text'
       UNION
       SELECT indexname FROM pg_indexes
       WHERE schemaname = 'operations' AND indexdef ~* '(body_text|to_tsvector|gin|trgm)'`,
    );
    expect(covering).toEqual([]);
  });

  test('every table carries its classification; notes are RESTRICTED; references and note text are marked (D-17)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'operations'::regnamespace AND c.relkind = 'r'`,
    );
    expect(comments).toHaveLength(10);
    const level = (name: string) => comments.find((r) => r.name === name)?.comment?.split(':')[0];
    expect(Object.fromEntries(Object.values(TABLES).map((name) => [name, level(name)]))).toEqual({
      ops_cases: 'CONFIDENTIAL',
      ops_queues: 'INTERNAL',
      ops_assignments: 'CONFIDENTIAL',
      ops_escalations: 'CONFIDENTIAL',
      internal_notes: 'RESTRICTED',
      manual_actions: 'CONFIDENTIAL',
      slas: 'INTERNAL',
      runbook_references: 'INTERNAL',
      ops_case_signals: 'INTERNAL',
      timeline_entries: 'INTERNAL',
    });
    const columnComments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'operations'::regnamespace AND a.attnum > 0
         AND col_description(c.oid, a.attnum) IS NOT NULL`,
    );
    const marked = Object.fromEntries(columnComments.map((r) => [r.name, r.comment]));
    expect(marked['internal_notes.body_text']).toMatch(/^RESTRICTED: .*never logged/);
    for (const name of [
      'ops_cases.subject_id',
      'ops_assignments.assignee_user_id',
      'ops_assignments.assigned_by_user_id',
      'ops_escalations.escalated_by_user_id',
      'internal_notes.author_user_id',
      'manual_actions.target_id',
      'manual_actions.proposed_by_user_id',
      'manual_actions.authorized_by_user_id',
    ]) {
      expect(marked[name], name).toMatch(/^CONFIDENTIAL: .*never logged/);
    }
  });

  test('every table refuses TRUNCATE (D-12)', async () => {
    // a referenced table can be truncated only together with the tables that reference it; the
    // table named first is the one whose guard is asserted
    const referencing = [
      'ops_case_signals',
      'internal_notes',
      'ops_escalations',
      'ops_assignments',
      'manual_actions',
      'slas',
      'runbook_references',
    ];
    const statements: readonly (readonly [string, string])[] = [
      ...referencing.map((table) => [table, `TRUNCATE operations.${table}`] as const),
      [
        'ops_cases',
        `TRUNCATE ${[
          'ops_cases',
          'ops_case_signals',
          'internal_notes',
          'ops_escalations',
          'ops_assignments',
          'manual_actions',
        ]
          .map((t) => `operations.${t}`)
          .join(', ')}`,
      ],
      [
        'ops_queues',
        `TRUNCATE ${['ops_queues', 'ops_cases', ...referencing].map((t) => `operations.${t}`).join(', ')}`,
      ],
    ];
    for (const [table, sql] of statements) {
      const refused = await refusal(inTx((tx) => tx.query(sql)));
      expect(refused.constraint, table).toMatch(new RegExp(`^${table}_(no_delete|append_only)$`));
    }
  });

  test('no SLA target exists: an SLA row is refused (D-9; OD-W8-05)', async () => {
    const [queue] = await rows<{ id: string }>(
      `INSERT INTO operations.ops_queues (queue_key) VALUES ('SLA_PROBE') RETURNING id`,
    );
    const refused = await refusal(
      inTx((tx) =>
        tx.query('INSERT INTO operations.slas (ops_queue_id) VALUES ($1)', [queue?.id ?? '']),
      ),
    );
    expect(refused.constraint).toBe('slas_target_undecided_check');
  });
});
