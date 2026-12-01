import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ComplaintAggregate, NewComplaint } from '../../domain/aggregates/complaint.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import {
  COMPLAINT_OPERATION_ID_CONSTRAINT,
  COMPLAINT_TRANSITION_CONSTRAINT,
  complaintRepository,
} from './complaint-repository.js';
import { createDraft, registerPolicy } from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';

/**
 * FIX-RISK-008 decisions D-1, D-2, D-5 and D-15 against a real PostgreSQL: the repository stores one
 * `OPEN` complaint, answers a retry with the same operation id with the stored one, refuses an
 * operation id reused for another complaint, and moves a complaint one step with one step row. The
 * tables refuse a category outside the token grammar, a subject kind outside the set, a system
 * actor, a complaint born in another state or version, a policy version that does not exist, a
 * skipped step, a step back, a changed content column, a version jump, a step row that is not one of
 * the five, any change to a step row, and every DELETE and TRUNCATE, each with its own named
 * constraint. They hold no free-text, severity or party column. Each test uses fresh work orders.
 */

const STAFF = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const STEPS = [
  ['OPEN', 'TRIAGED'],
  ['TRIAGED', 'INVESTIGATING'],
  ['INVESTIGATING', 'RESOLUTION_PENDING'],
  ['RESOLUTION_PENDING', 'RESOLVED'],
  ['RESOLVED', 'CLOSED'],
] as const;

describe('FIX-RISK-008 the complaint tables and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let policyVersionId = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const complaint = (change: Partial<NewComplaint> = {}): NewComplaint => ({
    workOrderId: newId(),
    serviceRequestId: newId(),
    subjectKind: 'TECHNICIAN',
    categoryCode: 'TEST_CATEGORY_A',
    categoryPolicyVersionId: policyVersionId,
    openedBy: STAFF,
    operationId: newId(),
    ...change,
  });
  const open = (input: NewComplaint) =>
    db().transaction((tx) => complaintRepository.open(tx, input));
  const advance = (made: ComplaintAggregate, from: string, to: string, version: number) =>
    db().transaction((tx) =>
      complaintRepository.advance(tx, {
        complaintId: made.id,
        from: from as never,
        to: to as never,
        expectedVersion: version,
        actor: STAFF,
        operationId: newId(),
        at: new Date(),
      }),
    );
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));

  /** A raw INSERT with every column bound, so a constraint can be provoked one at a time. */
  const rawInsert = (values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      work_order_id: newId(),
      service_request_id: newId(),
      subject_kind: 'WORK_ORDER',
      category_code: 'TEST_CATEGORY_A',
      category_policy_version_id: policyVersionId,
      opened_by_actor_type: 'user',
      opened_by_actor_id: STAFF.id,
      operation_id: newId(),
      ...values,
    };
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.complaints (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
      columns.map((c) => row[c] ?? null),
    );
  };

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
    policyVersionId = (await createDraft(database, definition.id)).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('open', () => {
    test('stores an OPEN, version 1 complaint and reads it back', async () => {
      const input = complaint();
      const { complaint: stored, replayed } = await open(input);
      expect(replayed).toBe(false);
      expect(stored).toMatchObject({
        workOrderId: input.workOrderId,
        serviceRequestId: input.serviceRequestId,
        subjectKind: 'TECHNICIAN',
        categoryCode: 'TEST_CATEGORY_A',
        categoryPolicyVersionId: policyVersionId,
        status: 'OPEN',
        openedBy: STAFF,
        operationId: input.operationId,
        version: 1,
      });
      expect(await db().transaction((tx) => complaintRepository.load(tx, stored.id))).toEqual(
        stored,
      );
      expect(
        await db().transaction((tx) => complaintRepository.findByOperation(tx, input.operationId)),
      ).toEqual(stored);
    });

    test('the same operation id for the same complaint answers the stored one and writes no row', async () => {
      const input = complaint();
      const first = await open(input);
      const again = await open({ ...input, workOrderId: input.workOrderId.toUpperCase() });
      expect(again).toEqual({ complaint: first.complaint, replayed: true });
      const rows = await run('SELECT id FROM risk.complaints WHERE work_order_id = $1', [
        input.workOrderId,
      ]);
      expect(rows.rows).toHaveLength(1);
    });

    test('an operation id reused for a different complaint is RISK_WRITE_REJECTED naming the key', async () => {
      const input = complaint();
      await open(input);
      const error = await appRejection(open({ ...input, subjectKind: 'CONTRACTOR' }));
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(constraintOf(error)).toBe(COMPLAINT_OPERATION_ID_CONSTRAINT);
    });

    test('a system opener, free text as a category or a malformed id is a TypeError before any statement', async () => {
      for (const change of [
        { openedBy: { type: 'system', id: newId() } },
        { categoryCode: 'late and rude' },
        { subjectKind: 'HOMEOWNER' },
        { workOrderId: 'wo-1' },
      ]) {
        await expect(open(complaint(change as Partial<NewComplaint>))).rejects.toBeInstanceOf(
          TypeError,
        );
      }
    });

    test('listByWorkOrder returns one work order’s complaints, newest first, bounded', async () => {
      const workOrderId = newId();
      const made = [];
      for (let index = 0; index < 3; index += 1) {
        made.push((await open(complaint({ workOrderId }))).complaint);
      }
      await open(complaint());
      const listed = await db().transaction((tx) =>
        complaintRepository.listByWorkOrder(tx, workOrderId, 2),
      );
      // created_at is the database clock to the millisecond: quick inserts can share a tick, and
      // the id tiebreak is a random UUID, so the expected order is the documented key (created_at
      // descending, then id descending), not the insertion order (CI flake of 2026-11-28)
      const newestFirst = [...made].sort(
        (x, y) =>
          y.createdAt.getTime() - x.createdAt.getTime() || (y.id < x.id ? -1 : y.id > x.id ? 1 : 0),
      );
      expect(listed.map((row) => row.id)).toEqual(newestFirst.slice(0, 2).map((row) => row.id));
    });
  });

  describe('advance', () => {
    test('walks OPEN to CLOSED one step at a time, one step row each, the version by one', async () => {
      const { complaint: made } = await open(complaint());
      let version = 1;
      for (const [from, to] of STEPS) {
        const { complaint: moved, transition } = await advance(made, from, to, version);
        version += 1;
        expect(moved).toMatchObject({ id: made.id, status: to, version });
        expect(transition).toMatchObject({
          complaintId: made.id,
          fromStatus: from,
          toStatus: to,
          actor: STAFF,
        });
        expect(moved.updatedAt.getTime()).toBe(transition.createdAt.getTime());
        expect(
          await db().transaction((tx) =>
            complaintRepository.findTransitionByOperation(tx, transition.operationId),
          ),
        ).toEqual(transition);
      }
      const rows = await run(
        'SELECT from_status, to_status FROM risk.complaint_transitions WHERE complaint_id = $1 ORDER BY created_at, id',
        [made.id],
      );
      expect(rows.rows).toHaveLength(5);
    });

    test('a row that no longer matches the state or version is RISK_WRITE_REJECTED and writes nothing', async () => {
      const { complaint: made } = await open(complaint());
      for (const [from, version] of [
        ['TRIAGED', 1],
        ['OPEN', 2],
      ] as const) {
        const error = await appRejection(
          advance(made, from, from === 'OPEN' ? 'TRIAGED' : 'INVESTIGATING', version),
        );
        expect(error.code).toBe(RISK_WRITE_REJECTED.code);
        expect(constraintOf(error)).toBe(COMPLAINT_TRANSITION_CONSTRAINT);
      }
      const rows = await run('SELECT id FROM risk.complaint_transitions WHERE complaint_id = $1', [
        made.id,
      ]);
      expect(rows.rows).toHaveLength(0);
    });
  });

  describe('closed columns and guards: each refused value names its constraint', () => {
    test.each([
      [
        'free text as a category code',
        { category_code: 'late and rude' },
        'complaints_category_code_check',
      ],
      [
        'a lower-case category code',
        { category_code: 'late_arrival' },
        'complaints_category_code_check',
      ],
      [
        'a subject kind outside the set',
        { subject_kind: 'HOMEOWNER' },
        'complaints_subject_kind_check',
      ],
      [
        'a status outside the set (the insert guard fires first)',
        { status: 'REOPENED' },
        'complaints_born_open',
      ],
      ['a complaint born TRIAGED', { status: 'TRIAGED' }, 'complaints_born_open'],
      ['a complaint born at version 2', { version: 2 }, 'complaints_born_open'],
      [
        'a system opener',
        { opened_by_actor_type: 'system' },
        'complaints_opened_by_actor_type_check',
      ],
      [
        'a category list version that does not exist',
        { category_policy_version_id: '00000000-0000-4000-8000-000000000000' },
        'complaints_category_policy_version_fkey',
      ],
    ])('%s', async (_name, values, constraint) => {
      expect(constraintOf(await rejection(rawInsert(values)))).toBe(constraint);
    });

    test('the update guard refuses a skip, a step back, a terminal change, a content change and a version jump', async () => {
      const { complaint: made } = await open(complaint());
      const update = (sets: string, params: QueryParam[]) =>
        run(`UPDATE risk.complaints SET ${sets} WHERE id = $1`, [made.id, ...params]);
      const cases: [string, string, QueryParam[], string][] = [
        [
          'a skip',
          'status = $2, version = version + 1',
          ['INVESTIGATING'],
          'complaints_transition',
        ],
        ['no step at all', 'version = version + 1', [], 'complaints_transition'],
        [
          'a jump to CLOSED',
          'status = $2, version = version + 1',
          ['CLOSED'],
          'complaints_transition',
        ],
        [
          'a version jump',
          "status = 'TRIAGED', version = version + 2",
          [],
          'complaints_version_step',
        ],
        ['a version kept', "status = 'TRIAGED'", [], 'complaints_version_step'],
        [
          'a changed category',
          "status = 'TRIAGED', version = 2, category_code = $2",
          ['OTHER'],
          'complaints_immutable',
        ],
        [
          'a changed subject',
          "status = 'TRIAGED', version = 2, subject_kind = $2",
          ['CONTRACTOR'],
          'complaints_immutable',
        ],
        [
          'a changed work order',
          "status = 'TRIAGED', version = 2, work_order_id = $2",
          [newId()],
          'complaints_immutable',
        ],
        [
          'a changed opener',
          "status = 'TRIAGED', version = 2, opened_by_actor_id = $2",
          [newId()],
          'complaints_immutable',
        ],
      ];
      for (const [label, sets, params, constraint] of cases) {
        expect(constraintOf(await rejection(update(sets, params))), label).toBe(constraint);
      }
      // walk to CLOSED, then nothing moves it and nothing moves it back
      let version = 1;
      for (const [from, to] of STEPS) {
        await advance(made, from, to, version);
        version += 1;
      }
      for (const back of ['RESOLVED', 'OPEN', 'CLOSED']) {
        expect(
          constraintOf(await rejection(update('status = $2, version = version + 1', [back]))),
          back,
        ).toBe('complaints_transition');
      }
    });

    test('a step row outside the five steps is refused; a step happens once per complaint', async () => {
      const { complaint: made } = await open(complaint());
      const insert = (from: string, to: string, actorType = 'user') =>
        run(
          'INSERT INTO risk.complaint_transitions (complaint_id, from_status, to_status, actor_type, actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6)',
          [made.id, from, to, actorType, STAFF.id, newId()],
        );
      // the target matches the OPEN row, so the insert guard passes and the CHECK refuses the pair
      for (const [from, to] of [
        ['TRIAGED', 'OPEN'],
        ['CLOSED', 'OPEN'],
        ['OPEN', 'OPEN'],
      ]) {
        expect(constraintOf(await rejection(insert(from ?? '', to ?? '')))).toBe(
          'complaint_transitions_step_check',
        );
      }
      await advance(made, 'OPEN', 'TRIAGED', 1);
      expect(constraintOf(await rejection(insert('OPEN', 'TRIAGED', 'system')))).toBe(
        'complaint_transitions_actor_type_check',
      );
      expect(constraintOf(await rejection(insert('OPEN', 'TRIAGED')))).toBe(
        'complaint_transitions_step_key',
      );
    });

    test('a step row that does not match its complaint row is refused (review MINOR-3)', async () => {
      const { complaint: made } = await open(complaint());
      const insert = (complaintId: string, from: string, to: string) =>
        run(
          'INSERT INTO risk.complaint_transitions (complaint_id, from_status, to_status, actor_type, actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6)',
          [complaintId, from, to, 'user', STAFF.id, newId()],
        );
      // the row is OPEN: a step to TRIAGED that the row has not made is refused
      expect(constraintOf(await rejection(insert(made.id, 'OPEN', 'TRIAGED')))).toBe(
        'complaint_transitions_matches_complaint',
      );
      // a step for a complaint that does not exist is refused by the same guard
      expect(constraintOf(await rejection(insert(newId(), 'OPEN', 'TRIAGED')))).toBe(
        'complaint_transitions_matches_complaint',
      );
      await advance(made, 'OPEN', 'TRIAGED', 1);
      // the row is TRIAGED: a step to INVESTIGATING ahead of the row is refused
      expect(constraintOf(await rejection(insert(made.id, 'TRIAGED', 'INVESTIGATING')))).toBe(
        'complaint_transitions_matches_complaint',
      );
      const rows = await run('SELECT id FROM risk.complaint_transitions WHERE complaint_id = $1', [
        made.id,
      ]);
      expect(rows.rows).toHaveLength(1);
    });

    test('the tables hold no free-text, severity or party column (D-1, D-15)', async () => {
      for (const [table, textColumns] of [
        ['complaints', ['category_code', 'opened_by_actor_type', 'status', 'subject_kind']],
        ['complaint_transitions', ['actor_type', 'from_status', 'to_status']],
      ] as const) {
        const columns = await run(
          "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'risk' AND table_name = $1",
          [table],
        );
        const rows = columns.rows as { column_name: string; data_type: string }[];
        expect(
          rows.filter((row) =>
            /descr|note|text|comment|severity|technician|homeowner|property|contractor|user_id|media|evidence|reason|outcome/i.test(
              row.column_name,
            ),
          ),
          table,
        ).toEqual([]);
        expect(
          rows
            .filter((row) => row.data_type === 'text')
            .map((row) => row.column_name)
            .sort(),
          table,
        ).toEqual([...textColumns]);
      }
    });

    test('a step row never changes; no row of either table is deleted or truncated', async () => {
      const { complaint: made } = await open(complaint());
      const { transition } = await advance(made, 'OPEN', 'TRIAGED', 1);
      expect(
        constraintOf(
          await rejection(
            run('UPDATE risk.complaint_transitions SET actor_id = $1 WHERE id = $2', [
              newId(),
              transition.id,
            ]),
          ),
        ),
      ).toBe('complaint_transitions_append_only');
      expect(
        constraintOf(
          await rejection(
            run('DELETE FROM risk.complaint_transitions WHERE id = $1', [transition.id]),
          ),
        ),
      ).toBe('complaint_transitions_no_delete');
      expect(
        constraintOf(await rejection(run('DELETE FROM risk.complaints WHERE id = $1', [made.id]))),
      ).toBe('complaints_no_delete');
      expect(await rejection(run('TRUNCATE risk.complaint_transitions'))).toBeDefined();
      expect(await rejection(run('TRUNCATE risk.complaints'))).toBeDefined();
      expect(await db().transaction((tx) => complaintRepository.load(tx, made.id))).toBeDefined();
    });
  });
});
