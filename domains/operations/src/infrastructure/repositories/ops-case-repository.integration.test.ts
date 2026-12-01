import { createMemorySink } from '@fixora/platform-observability';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { opsCaseRepository as repo } from './ops-case-repository.js';
import { opsQueueRepository } from './queue-repository.js';
import {
  NEEDLE_NOTE,
  appRejection,
  at,
  createCase,
  freshKey,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './operations.test-support.js';

/**
 * AC-2 of FIX-OPS-001 for the OpsCase aggregate (decisions D-1, D-4 to D-7, D-16, D-19) against a
 * real PostgreSQL: the case round-trips and is saved by compare-and-set; every child (assignment,
 * its end, escalation, note) is written only under the case's expected version and bumps it; a case
 * holds one current assignment; escalations and notes are append only; nothing is deleted; and no
 * note text reaches a log line.
 */
const sink = createMemorySink();

describe('FIX-OPS-001 AC-2: the OpsCase repository', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll }, sink);
  const count = async (table: string, caseId: string): Promise<number> =>
    inTx(async (tx) => {
      const { rows } = await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM operations.${table} WHERE ops_case_id = $1`,
        [caseId],
      );
      return Number(rows[0]?.n);
    });

  test('a case round-trips: created OPEN at version 1, loaded and listed by its subject', async () => {
    const queue = await inTx((tx) =>
      opsQueueRepository.createQueue(tx, { queueKey: freshKey('Q') }),
    );
    const subjectId = newId();
    const created = await inTx((tx) => createCase(tx, { opsQueueId: queue.id, subjectId }));
    expect(created).toMatchObject({
      caseKind: 'MANUAL_DISPATCH',
      subjectType: 'SERVICE_REQUEST',
      subjectId,
      opsQueueId: queue.id,
      state: 'OPEN',
      openedAt: at,
      version: 1,
    });
    expect(await inTx((tx) => repo.loadCase(tx, created.id))).toEqual(created);
    expect(await inTx((tx) => repo.loadCase(tx, newId()))).toBeUndefined();
    // FIX-OPS-004 D-7: a second case of the kind about the subject needs the first finished
    await inTx((tx) =>
      repo.saveCase(tx, { id: created.id, version: 1, state: 'CLOSED', opsQueueId: queue.id }),
    );
    const second = await inTx((tx) => createCase(tx, { subjectId }));
    expect(
      (await inTx((tx) => repo.listCasesBySubject(tx, 'SERVICE_REQUEST', subjectId))).map(
        (c) => c.id,
      ),
    ).toEqual([created.id, second.id].sort((a, b) => (a < b ? -1 : 1)));
  });

  test('a case save moves the state and the queue under its version; a stale save is VERSION_CONFLICT and writes nothing', async () => {
    const created = await inTx((tx) => createCase(tx));
    const queue = await inTx((tx) =>
      opsQueueRepository.createQueue(tx, { queueKey: freshKey('Q') }),
    );
    const routed = await inTx((tx) =>
      repo.saveCase(tx, { id: created.id, version: 1, state: 'OPEN', opsQueueId: queue.id }),
    );
    expect(routed).toMatchObject({ version: 2, state: 'OPEN', opsQueueId: queue.id });
    // the state time moves only when the state does
    expect(routed.stateChangedAt).toEqual(created.stateChangedAt);
    const moved = await inTx((tx) =>
      repo.saveCase(tx, { id: created.id, version: 2, state: 'IN_PROGRESS', opsQueueId: queue.id }),
    );
    expect(moved.version).toBe(3);
    expect(moved.stateChangedAt.getTime()).toBeGreaterThan(created.stateChangedAt.getTime());
    const stale = await appRejection(
      inTx((tx) =>
        repo.saveCase(tx, { id: created.id, version: 2, state: 'CLOSED', opsQueueId: null }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.loadCase(tx, created.id))).toEqual(moved);
    const missing = await appRejection(
      inTx((tx) => repo.saveCase(tx, { id: newId(), version: 1, state: 'OPEN', opsQueueId: null })),
    );
    expect(missing.code).toBe('OPERATIONS_CASE_NOT_FOUND');
  });

  test('what a case is about and when it opened is fixed; an unknown state and an infinite opening are refused', async () => {
    const created = await inTx((tx) => createCase(tx));
    for (const set of [
      'subject_id = gen_random_uuid()',
      "subject_type = 'WORK_ORDER'",
      "case_kind = 'OTHER_KIND'",
      "opened_at = opened_at + interval '1 minute'",
      "created_at = created_at - interval '1 day'",
    ]) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(`UPDATE operations.ops_cases SET ${set} WHERE id = $1`, [created.id]),
        ),
      );
      expect(refused.constraint, set).toBe('ops_cases_identity_fixed');
    }
    const insert = (state: string, openedAt: string) =>
      refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO operations.ops_cases (case_kind, subject_type, subject_id, state, opened_at)
             VALUES ('K', 'S', gen_random_uuid(), $1, $2::timestamptz)`,
            [state, openedAt],
          ),
        ),
      );
    expect((await insert('REOPENED', '2026-11-28T00:00:00Z')).constraint).toBe(
      'ops_cases_state_check',
    );
    expect((await insert('OPEN', 'infinity')).constraint).toBe('ops_cases_opened_at_check');
    const lower = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.ops_cases (case_kind, subject_type, subject_id, opened_at)
           VALUES ('manual', 'S', gen_random_uuid(), now())`,
        ),
      ),
    );
    expect(lower.constraint).toBe('ops_cases_case_kind_check');
    const subject = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.ops_cases (case_kind, subject_type, subject_id, opened_at)
           VALUES ('K', 'service_request', gen_random_uuid(), now())`,
        ),
      ),
    );
    expect(subject.constraint).toBe('ops_cases_subject_type_check');
  });

  test('an assignment is written under the case version; a second current one is ALREADY_ASSIGNED and writes nothing (D-5)', async () => {
    const created = await inTx((tx) => createCase(tx));
    const agent = newId();
    const started = await inTx((tx) =>
      repo.startAssignment(tx, created.id, 1, {
        assigneeUserId: agent,
        assignedByUserId: agent,
        assignedAt: later(1),
      }),
    );
    expect(started.caseVersion).toBe(2);
    expect(started.record).toMatchObject({ assigneeUserId: agent, endedAt: null });
    expect(await inTx((tx) => repo.currentAssignment(tx, created.id))).toEqual(started.record);
    const second = await appRejection(
      inTx((tx) =>
        repo.startAssignment(tx, created.id, 2, {
          assigneeUserId: newId(),
          assignedByUserId: agent,
          assignedAt: later(2),
        }),
      ),
    );
    expect(second.code).toBe('OPERATIONS_CASE_ALREADY_ASSIGNED');
    expect((await inTx((tx) => repo.loadCase(tx, created.id)))?.version).toBe(2);
    // refused before any statement fails, so the caller's transaction stays usable
    const usable = await inTx(async (tx) => {
      const refused = await appRejection(
        repo.startAssignment(tx, created.id, 2, {
          assigneeUserId: newId(),
          assignedByUserId: agent,
          assignedAt: later(2),
        }),
      );
      return { code: refused.code, loaded: (await repo.loadCase(tx, created.id))?.version };
    });
    expect(usable).toEqual({ code: 'OPERATIONS_CASE_ALREADY_ASSIGNED', loaded: 2 });
    expect(await count('ops_assignments', created.id)).toBe(1);
    // the unique index is the last line when the repository check is bypassed
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.ops_assignments (ops_case_id, assignee_user_id,
             assigned_by_user_id, assigned_at) VALUES ($1, $2, $2, now())`,
          [created.id, newId()],
        ),
      ),
    );
    expect(raw.constraint).toBe('ops_assignments_current_key');
  });

  test('an end and a reassignment keep the history; an end is written once and not before its start', async () => {
    const created = await inTx((tx) => createCase(tx));
    const first = newId();
    const second = newId();
    const lead = newId();
    const { record: one } = await inTx((tx) =>
      repo.startAssignment(tx, created.id, 1, {
        assigneeUserId: first,
        assignedByUserId: lead,
        assignedAt: later(1),
      }),
    );
    const moved = await inTx((tx) =>
      repo.reassign(tx, created.id, 2, {
        end: { assignmentId: one.id, endedAt: later(5) },
        next: { assigneeUserId: second, assignedByUserId: lead, assignedAt: later(5) },
      }),
    );
    expect(moved.caseVersion).toBe(3);
    expect(moved.ended).toMatchObject({ id: one.id, endedAt: later(5) });
    expect(moved.started).toMatchObject({ assigneeUserId: second, endedAt: null });
    const ended = await inTx((tx) =>
      repo.endAssignment(tx, created.id, 3, { assignmentId: moved.started.id, endedAt: later(9) }),
    );
    expect(ended.caseVersion).toBe(4);
    expect(await inTx((tx) => repo.currentAssignment(tx, created.id))).toBeUndefined();
    expect(
      (await inTx((tx) => repo.listAssignments(tx, created.id))).map((a) => a.assigneeUserId),
    ).toEqual([first, second]);
    const rewrite = await refusal(
      inTx((tx) =>
        tx.query(
          `UPDATE operations.ops_assignments SET ended_at = ended_at + interval '1 minute'
           WHERE id = $1`,
          [one.id],
        ),
      ),
    );
    expect(rewrite).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'ops_assignments_ended_fixed',
    });
    const reopen = await refusal(
      inTx((tx) =>
        tx.query('UPDATE operations.ops_assignments SET ended_at = NULL WHERE id = $1', [one.id]),
      ),
    );
    expect(reopen.constraint).toBe('ops_assignments_ended_fixed');
    for (const set of [
      'assignee_user_id = gen_random_uuid()',
      'assigned_by_user_id = gen_random_uuid()',
      "assigned_at = assigned_at - interval '1 minute'",
    ]) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(`UPDATE operations.ops_assignments SET ${set} WHERE id = $1`, [one.id]),
        ),
      );
      expect(refused.constraint, set).toBe('ops_assignments_identity_fixed');
    }
    const early = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.ops_assignments (ops_case_id, assignee_user_id,
             assigned_by_user_id, assigned_at, ended_at)
           VALUES ($1, $2, $2, now(), now() - interval '1 minute')`,
          [created.id, newId()],
        ),
      ),
    );
    expect(early.constraint).toBe('ops_assignments_ended_at_check');
  });

  test('ending an assignment that is not the current one is ASSIGNMENT_NOT_FOUND, checked before the version', async () => {
    const created = await inTx((tx) => createCase(tx));
    const { record } = await inTx((tx) =>
      repo.startAssignment(tx, created.id, 1, {
        assigneeUserId: newId(),
        assignedByUserId: newId(),
        assignedAt: later(1),
      }),
    );
    const other = await inTx((tx) => createCase(tx));
    // a stale version too: the assignment check answers first
    const wrongCase = await appRejection(
      inTx((tx) =>
        repo.endAssignment(tx, other.id, 1, { assignmentId: record.id, endedAt: later(2) }),
      ),
    );
    expect(wrongCase.code).toBe('OPERATIONS_ASSIGNMENT_NOT_FOUND');
    const wrongId = await appRejection(
      inTx((tx) =>
        repo.endAssignment(tx, created.id, 1, { assignmentId: newId(), endedAt: later(2) }),
      ),
    );
    expect(wrongId.code).toBe('OPERATIONS_ASSIGNMENT_NOT_FOUND');
    expect((await inTx((tx) => repo.loadCase(tx, created.id)))?.version).toBe(2);
  });

  test('every child write at a stale case version is VERSION_CONFLICT and writes nothing', async () => {
    const created = await inTx((tx) => createCase(tx));
    await inTx((tx) =>
      repo.saveCase(tx, { id: created.id, version: 1, state: 'IN_PROGRESS', opsQueueId: null }),
    );
    const writes = [
      () =>
        inTx((tx) =>
          repo.startAssignment(tx, created.id, 1, {
            assigneeUserId: newId(),
            assignedByUserId: newId(),
            assignedAt: later(1),
          }),
        ),
      () =>
        inTx((tx) =>
          repo.recordEscalation(tx, created.id, 1, {
            escalatedByUserId: newId(),
            reasonCode: 'NEEDS_LEAD',
            escalatedAt: later(1),
          }),
        ),
      () =>
        inTx((tx) =>
          repo.addNote(tx, created.id, 1, {
            authorUserId: newId(),
            bodyText: 'Called the technician.',
            writtenAt: later(1),
          }),
        ),
    ];
    for (const run of writes) expect((await appRejection(run())).code).toBe('VERSION_CONFLICT');
    for (const table of ['ops_assignments', 'ops_escalations', 'internal_notes']) {
      expect(await count(table, created.id), table).toBe(0);
    }
    const missing = await appRejection(
      inTx((tx) =>
        repo.addNote(tx, newId(), 1, {
          authorUserId: newId(),
          bodyText: 'x',
          writtenAt: later(1),
        }),
      ),
    );
    expect(missing.code).toBe('OPERATIONS_CASE_NOT_FOUND');
  });

  test('two notes racing on one case version: exactly one is written', async () => {
    const created = await inTx((tx) => createCase(tx));
    const note = (text: string) =>
      db().transaction((tx) =>
        repo.addNote(tx, created.id, 1, {
          authorUserId: newId(),
          bodyText: text,
          writtenAt: later(1),
        }),
      );
    const outcomes = await Promise.allSettled([note('first'), note('second')]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await count('internal_notes', created.id)).toBe(1);
    expect((await inTx((tx) => repo.loadCase(tx, created.id)))?.version).toBe(2);
  });

  test('escalations and notes are append only; their codes, text and instants are bounded (D-6, D-7, D-21)', async () => {
    const created = await inTx((tx) => createCase(tx));
    const escalation = await inTx((tx) =>
      repo.recordEscalation(tx, created.id, 1, {
        escalatedByUserId: newId(),
        reasonCode: 'NEEDS_LEAD',
        escalatedAt: later(2),
      }),
    );
    const note = await inTx((tx) =>
      repo.addNote(tx, created.id, 2, {
        authorUserId: newId(),
        bodyText: 'Line one.\nLine two.\tTabbed.',
        writtenAt: later(3),
      }),
    );
    expect(note.caseVersion).toBe(3);
    expect(await inTx((tx) => repo.listEscalations(tx, created.id))).toEqual([escalation.record]);
    expect(await inTx((tx) => repo.listNotes(tx, created.id))).toEqual([note.record]);
    for (const [table, id] of [
      ['ops_escalations', escalation.record.id],
      ['internal_notes', note.record.id],
    ] as const) {
      const update = await refusal(
        inTx((tx) =>
          tx.query(`UPDATE operations.${table} SET created_at = now() WHERE id = $1`, [id]),
        ),
      );
      expect(update.constraint, table).toBe(`${table}_append_only`);
      const remove = await refusal(
        inTx((tx) => tx.query(`DELETE FROM operations.${table} WHERE id = $1`, [id])),
      );
      expect(remove.constraint, table).toBe(`${table}_append_only`);
    }
    const insertNote = (text: string, writtenAt = 'now()') =>
      refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO operations.internal_notes (ops_case_id, author_user_id, body_text, written_at)
             VALUES ($1, gen_random_uuid(), $2, ${writtenAt})`,
            [created.id, text],
          ),
        ),
      );
    for (const text of [' \n\t ', 'x'.repeat(4001), 'bell\u0007', '']) {
      expect((await insertNote(text)).constraint, JSON.stringify(text.slice(0, 8))).toBe(
        'internal_notes_body_text_check',
      );
    }
    expect((await insertNote('fine', "'infinity'::timestamptz")).constraint).toBe(
      'internal_notes_written_at_check',
    );
    const reason = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.ops_escalations (ops_case_id, escalated_by_user_id, reason_code,
             escalated_at) VALUES ($1, gen_random_uuid(), 'needs lead', now())`,
          [created.id],
        ),
      ),
    );
    expect(reason.constraint).toBe('ops_escalations_reason_code_check');
    // the repository refuses the same text before any statement
    await expect(
      inTx((tx) =>
        repo.addNote(tx, created.id, 3, {
          authorUserId: newId(),
          bodyText: '   ',
          writtenAt: later(4),
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('a case and an assignment are never deleted (D-12)', async () => {
    const created = await inTx((tx) => createCase(tx));
    const { record } = await inTx((tx) =>
      repo.startAssignment(tx, created.id, 1, {
        assigneeUserId: newId(),
        assignedByUserId: newId(),
        assignedAt: later(1),
      }),
    );
    const assignment = await refusal(
      inTx((tx) => tx.query('DELETE FROM operations.ops_assignments WHERE id = $1', [record.id])),
    );
    expect(assignment.constraint).toBe('ops_assignments_no_delete');
    const opsCase = await refusal(
      inTx((tx) => tx.query('DELETE FROM operations.ops_cases WHERE id = $1', [created.id])),
    );
    expect(opsCase.constraint).toBe('ops_cases_no_delete');
  });

  test('no note text reaches a log line, written or refused (D-19)', async () => {
    const created = await inTx((tx) => createCase(tx));
    await inTx((tx) =>
      repo.addNote(tx, created.id, 1, {
        authorUserId: newId(),
        bodyText: `Spoke to the homeowner. ${NEEDLE_NOTE}`,
        writtenAt: later(1),
      }),
    );
    // a refused write: PostgreSQL quotes the failing row in its detail
    await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.internal_notes (ops_case_id, author_user_id, body_text, written_at)
           VALUES ($1, gen_random_uuid(), $2, 'infinity')`,
          [created.id, `${NEEDLE_NOTE} again`],
        ),
      ),
    );
    expect(sink.records.length).toBeGreaterThan(0);
    expect(JSON.stringify(sink.records)).not.toContain(NEEDLE_NOTE);
  });
});
