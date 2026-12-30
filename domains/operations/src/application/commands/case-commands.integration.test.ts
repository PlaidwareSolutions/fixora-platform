import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  CASE_KINDS,
  type OperationsApplication,
  type OpsQueueCasePage,
  type OpsQueueView,
  type QueueCaseOptions,
  composeOperationsApplication,
} from '../../contracts/application.js';
import { opsCaseRepository } from '../../infrastructure/repositories/ops-case-repository.js';
import { opsQueueRepository } from '../../infrastructure/repositories/queue-repository.js';
import {
  NEEDLE_NOTE,
  appRejection,
  newId,
  proposeAction,
  useTestDatabase,
} from '../../infrastructure/repositories/operations.test-support.js';

/**
 * FIX-OPS-002 Part 1 against a real PostgreSQL (plan section 5): the six case commands and the four
 * queries over the composed application, each command in one committed transaction as the route
 * runs it. Every refusal is proved to write nothing by the case version, the child rows and the
 * audit rows of the acting user. Fresh subjects and users per test.
 */
const TEST_REASON = 'NEEDS_SENIOR_REVIEW';
const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});

describe('FIX-OPS-002 Part 1: case commands and queries', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let app: OperationsApplication;
  let undecided: OperationsApplication;
  let clockAt = new Date('2026-11-30T10:00:00.000Z');
  beforeAll(() => {
    const clock = () => clockAt;
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });
    app = composeOperationsApplication({
      outbox,
      database: db(),
      logger,
      escalationReasons: [TEST_REASON],
      clock,
    });
    undecided = composeOperationsApplication({
      outbox,
      database: db(),
      logger,
      escalationReasons: [],
      clock,
    });
  });

  const user = (userId = newId()) => ({ type: 'user' as const, userId });
  /** A unit of work as the route runs it: inside a request context (the audit writer needs one). */
  const ctx = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: `request-${newId()}` }, fn);
  const run = <T>(work: (tx: Transaction) => Promise<T>) => ctx(() => inTx(work));
  const reads = {
    listOpsQueues: (viewer: unknown = user()) => ctx(() => app.queries.listOpsQueues(viewer)),
    listOpsQueueCases: (
      queueId: string,
      limit?: number,
      filters: Omit<QueueCaseOptions, 'limit'> = {},
      viewer: unknown = user(),
    ) =>
      ctx(() =>
        app.queries.listOpsQueueCases(viewer, queueId, {
          ...(limit === undefined ? {} : { limit }),
          ...filters,
        }),
      ),
    getOpsCase: (viewer: unknown, caseId: string) =>
      ctx(() => app.queries.getOpsCase(viewer, caseId)),
    getOpsCaseSlaStatus: (caseId: string) => ctx(() => app.queries.getOpsCaseSlaStatus(caseId)),
    getManualActionHistory: (caseId: string) =>
      ctx(() => app.queries.getManualActionHistory(caseId)),
  };

  async function openCase(actor = user(), subjectId = newId(), caseKind = 'DISPATCH') {
    const result = await run((tx) =>
      app.commands.createOpsCase(tx, {
        actor,
        caseId: newId(),
        caseKind,
        subjectType: caseKind === 'DISPATCH' ? 'SERVICE_REQUEST' : 'WORK_ORDER',
        subjectId,
      }),
    );
    return result.data.case;
  }

  async function snapshot(caseId: string) {
    return run(async (tx) => ({
      case: await opsCaseRepository.loadCase(tx, caseId),
      assignments: (await opsCaseRepository.listAssignments(tx, caseId)).length,
      escalations: (await opsCaseRepository.listEscalations(tx, caseId)).length,
      notes: (await opsCaseRepository.listNotes(tx, caseId)).length,
    }));
  }
  const auditsOf = async (userId: string) => readAuditEvents(db(), { actorId: userId });

  test('the queues are seeded, one per catalogue kind, and ListOpsQueues answers each with its count', async () => {
    const keys = (await run((tx) => opsQueueRepository.listQueues(tx))).map((q) => q.queueKey);
    for (const e of CASE_KINDS) expect(keys).toContain(e.queueKey);
    const before = await reads.listOpsQueues();
    const dispatch = before.queues.find((q) => q.queue_key === 'DISPATCH');
    const created = await openCase();
    const after = await reads.listOpsQueues();
    const next = after.queues.find((q) => q.queue_key === 'DISPATCH');
    expect(next?.open_case_count).toBe((dispatch?.open_case_count ?? 0) + 1);
    expect(next?.oldest_opened_at).not.toBeNull();
    expect(created.ops_queue_id).toBe(next?.id);
  });

  test('CreateOpsCase opens the case OPEN in its kind queue and audits it without the subject', async () => {
    const actor = user();
    const subjectId = newId();
    const created = await openCase(actor, subjectId);
    expect(created).toMatchObject({
      case_kind: 'DISPATCH',
      subject_type: 'SERVICE_REQUEST',
      subject_id: subjectId,
      state: 'OPEN',
      version: 1,
      opened_at: clockAt.toISOString(),
    });
    const [row] = await auditsOf(actor.userId);
    expect(row).toMatchObject({
      action: 'operations.case.created',
      resource_type: 'ops_case',
      resource_id: created.id,
    });
    expect(JSON.stringify(row)).not.toContain(subjectId);
  });

  test('CreateOpsCase refuses an unknown kind, a subject type the kind does not allow and bad fields, writing nothing', async () => {
    const actor = user();
    const base = {
      actor,
      caseId: newId(),
      caseKind: 'DISPATCH',
      subjectType: 'SERVICE_REQUEST',
      subjectId: newId(),
    };
    const kind = await appRejection(
      run((tx) => app.commands.createOpsCase(tx, { ...base, caseKind: 'BILLING' })),
    );
    expect(kind.code).toBe('OPERATIONS_CASE_KIND_UNKNOWN');
    const type = await appRejection(
      run((tx) => app.commands.createOpsCase(tx, { ...base, subjectType: 'TECHNICIAN' })),
    );
    expect(type.code).toBe('OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED');
    const bad = await appRejection(
      run((tx) => app.commands.createOpsCase(tx, { ...base, subjectId: 'x', caseKind: 'lower' })),
    );
    expect(bad.code).toBe('OPERATIONS_REQUEST_INVALID');
    expect(bad.details).toEqual({ fields: ['case_kind', 'subject_id'] });
    expect(await run((tx) => opsCaseRepository.loadCase(tx, base.caseId))).toBeUndefined();
    expect(await auditsOf(actor.userId)).toHaveLength(0);
  });

  test('one working case per subject and kind (OD-W8-14 A; FIX-OPS-004 D-5: any state but RESOLVED and CLOSED); another kind is its own case', async () => {
    const subjectId = newId();
    const first = await openCase(user(), subjectId, 'SERVICE_RECOVERY');
    const actor = user();
    const dup = await appRejection(
      run((tx) =>
        app.commands.createOpsCase(tx, {
          actor,
          caseId: newId(),
          caseKind: 'SERVICE_RECOVERY',
          subjectType: 'WORK_ORDER',
          subjectId,
        }),
      ),
    );
    expect(dup.code).toBe('OPERATIONS_CASE_DUPLICATE');
    expect(dup.details).toEqual({ case_id: first.id });
    expect(await auditsOf(actor.userId)).toHaveLength(0);
    const other = await run((tx) =>
      app.commands.createOpsCase(tx, {
        actor,
        caseId: newId(),
        caseKind: 'SAFETY',
        subjectType: 'WORK_ORDER',
        subjectId,
      }),
    );
    expect(other.data.case.case_kind).toBe('SAFETY');
  });

  test('two concurrent creates for one subject and kind: exactly one case is written', async () => {
    const subjectId = newId();
    const attempt = () =>
      run((tx) =>
        app.commands.createOpsCase(tx, {
          actor: user(),
          caseId: newId(),
          caseKind: 'DISPATCH',
          subjectType: 'SERVICE_REQUEST',
          subjectId,
        }),
      );
    const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const cases = await run((tx) =>
      opsCaseRepository.listCasesBySubject(tx, 'SERVICE_REQUEST', subjectId),
    );
    expect(cases).toHaveLength(1);
  });

  test('D-5: CreateOpsCase waits on the subject lock, so a create racing an open one sees it and is refused', async () => {
    const subjectId = newId();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lockTaken: () => void = () => undefined;
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    // transaction A takes the subject's lock, then opens a case under it and commits
    const first = run(async (tx) => {
      await opsCaseRepository.lockCaseSubject(tx, 'DISPATCH', 'SERVICE_REQUEST', subjectId);
      lockTaken();
      await held;
      const queue = await opsQueueRepository.findQueueByKey(tx, 'DISPATCH');
      return opsCaseRepository.createCase(tx, {
        caseKind: 'DISPATCH',
        subjectType: 'SERVICE_REQUEST',
        subjectId,
        opsQueueId: queue?.id ?? null,
        openedAt: clockAt,
      });
    });
    await taken;
    // transaction B: the command must block on the lock until A commits
    let settled = false;
    // its refusal is awaited from the start: it may come before A's own answer has been read
    const second = appRejection(
      run((tx) =>
        app.commands.createOpsCase(tx, {
          actor: user(),
          caseId: newId(),
          caseKind: 'DISPATCH',
          subjectType: 'SERVICE_REQUEST',
          subjectId,
        }),
      ),
    ).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).toBe(false);
    release();
    const opened = await first;
    const refused = await second;
    expect(refused.code).toBe('OPERATIONS_CASE_DUPLICATE');
    expect(refused.details).toEqual({ case_id: opened.id });
  });

  test('GetOpsCase on a fresh case: current_assignment is present and null, and one viewed row with note_count 0', async () => {
    const created = await openCase();
    const viewer = user();
    const view = await reads.getOpsCase(viewer, created.id);
    expect(view).toHaveProperty('current_assignment', null);
    expect(view).toMatchObject({ assignments: [], escalations: [], notes: [] });
    const audits = await auditsOf(viewer.userId);
    expect(audits.map((a) => [a.action, a.resource_id])).toEqual([
      ['operations.case.viewed', created.id],
    ]);
    expect(audits[0]?.after_summary).toEqual({ version: 1, note_count: 0 });
  });

  test('D-5: the subject lock is a transaction lock, released when the create commits', async () => {
    const subjectId = newId();
    const key = `operations.ops_cases:DISPATCH:SERVICE_REQUEST:${subjectId}`;
    // advisory locks of this database whose 64-bit key is the subject's (held by any connection)
    const held = async (): Promise<number> =>
      Number(
        (
          await db().transaction((tx) =>
            tx.query<{ n: string }>(
              `SELECT count(*)::text AS n FROM pg_locks l
               WHERE l.locktype = 'advisory'
                 AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                 AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)`,
              [key],
            ),
          )
        ).rows[0]?.n,
      );
    // the probe sees the lock while a transaction holds it
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken: () => void = () => undefined;
    const isTaken = new Promise<void>((resolve) => {
      taken = resolve;
    });
    const holding = run(async (tx) => {
      await opsCaseRepository.lockCaseSubject(tx, 'DISPATCH', 'SERVICE_REQUEST', subjectId);
      taken();
      await gate;
    });
    await isTaken;
    expect(await held()).toBe(1);
    release();
    await holding;
    expect(await held()).toBe(0);
    // and after a create through the command commits, nothing stays locked
    await openCase(user(), subjectId);
    expect(await held()).toBe(0);
  });

  test('AssignOpsCase: OPEN -> ASSIGNED under the expected version, a take, a reassignment, and the same assignee refused', async () => {
    const created = await openCase();
    const lead = user();
    const agent = newId();
    const assigned = await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor: lead,
        caseId: created.id,
        expectedVersion: 1,
        assignmentId: newId(),
        assigneeUserId: agent,
      }),
    );
    // startAssignment bumps to 2, the move to ASSIGNED saves 3
    expect(assigned.data.case).toMatchObject({ state: 'ASSIGNED', version: 3 });
    const same = await appRejection(
      run((tx) =>
        app.commands.assignOpsCase(tx, {
          actor: lead,
          caseId: created.id,
          expectedVersion: 3,
          assignmentId: newId(),
          assigneeUserId: agent,
        }),
      ),
    );
    expect(same.code).toBe('OPERATIONS_CASE_ALREADY_ASSIGNED');
    const taker = user();
    const taken = await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor: taker,
        caseId: created.id,
        expectedVersion: 3,
        assignmentId: newId(),
        assigneeUserId: taker.userId,
      }),
    );
    // a reassignment is no move: one version for the end and start
    expect(taken.data.case).toMatchObject({ state: 'ASSIGNED', version: 4 });
    const view = await reads.getOpsCase(taker, created.id);
    expect(view.assignments).toHaveLength(2);
    expect(view.current_assignment?.assignee_user_id).toBe(taker.userId);
    expect(view.assignments[0]?.ended_at).not.toBeNull();
    const [audit] = await auditsOf(taker.userId);
    expect(audit?.after_summary).toMatchObject({ taken: true, state: 'ASSIGNED', version: 4 });
  });

  test('a stale expected version is VERSION_CONFLICT on every versioned command and writes nothing', async () => {
    const created = await openCase();
    const actor = user();
    const stale = { actor, caseId: created.id, expectedVersion: 2 };
    const attempts = [
      (tx: Transaction) =>
        app.commands.assignOpsCase(tx, {
          ...stale,
          assignmentId: newId(),
          assigneeUserId: newId(),
        }),
      (tx: Transaction) =>
        app.commands.escalateOpsCase(tx, {
          ...stale,
          escalationId: newId(),
          reasonCode: TEST_REASON,
        }),
      (tx: Transaction) =>
        app.commands.addInternalNote(tx, { ...stale, noteId: newId(), bodyText: 'a note' }),
      (tx: Transaction) => app.commands.resolveOpsCase(tx, stale),
      (tx: Transaction) => app.commands.closeOpsCase(tx, stale),
    ];
    const before = await snapshot(created.id);
    for (const attempt of attempts) {
      const error = await appRejection(run(attempt));
      expect(error.code).toBe('VERSION_CONFLICT');
      expect(error.details).toEqual({ current_version: 1 });
    }
    expect(await snapshot(created.id)).toEqual(before);
    expect(await auditsOf(actor.userId)).toHaveLength(0);
  });

  test('EscalateOpsCase records the escalation and moves to ESCALATED; again is refused', async () => {
    const created = await openCase();
    const actor = user();
    const escalated = await run((tx) =>
      app.commands.escalateOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 1,
        escalationId: newId(),
        reasonCode: TEST_REASON,
      }),
    );
    expect(escalated.data.case).toMatchObject({ state: 'ESCALATED', version: 3 });
    const again = await appRejection(
      run((tx) =>
        app.commands.escalateOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 3,
          escalationId: newId(),
          reasonCode: TEST_REASON,
        }),
      ),
    );
    expect(again.code).toBe('OPERATIONS_CASE_MOVE_NOT_ALLOWED');
    expect(again.details).toEqual({ state: 'ESCALATED' });
    const [audit] = await auditsOf(actor.userId);
    expect(audit?.after_summary).toMatchObject({ reason_code: TEST_REASON, state: 'ESCALATED' });
  });

  test('FIX-OPS-003 D-4: an escalated case nobody took is not resolved (OPERATIONS_CASE_NOT_TAKEN, nothing written); taken, it is', async () => {
    const created = await openCase();
    const actor = user();
    await run((tx) =>
      app.commands.escalateOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 1,
        escalationId: newId(),
        reasonCode: TEST_REASON,
      }),
    );
    const before = await snapshot(created.id);
    const refused = await appRejection(
      run((tx) =>
        app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 }),
      ),
    );
    expect(refused.code).toBe('OPERATIONS_CASE_NOT_TAKEN');
    expect(refused.details).toEqual({ state: 'ESCALATED' });
    expect(await snapshot(created.id)).toEqual(before);
    expect(await auditsOf(actor.userId)).toHaveLength(1);
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 3,
        assignmentId: newId(),
        assigneeUserId: actor.userId,
      }),
    );
    const resolved = await run((tx) =>
      app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 4 }),
    );
    expect(resolved.data.case).toMatchObject({ state: 'RESOLVED', version: 5 });
  });

  test('OD-OPS-002-01: with no reason list composed every escalation is refused and writes nothing', async () => {
    const created = await openCase();
    const actor = user();
    const before = await snapshot(created.id);
    const refused = await appRejection(
      run((tx) =>
        undecided.commands.escalateOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 1,
          escalationId: newId(),
          reasonCode: TEST_REASON,
        }),
      ),
    );
    expect(refused.code).toBe('OPERATIONS_ESCALATION_REASON_UNKNOWN');
    expect(await snapshot(created.id)).toEqual(before);
    expect(await auditsOf(actor.userId)).toHaveLength(0);
    // and the list in use refuses a code outside it
    const outside = await appRejection(
      run((tx) =>
        app.commands.escalateOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 1,
          escalationId: newId(),
          reasonCode: 'SOMETHING_ELSE',
        }),
      ),
    );
    expect(outside.code).toBe('OPERATIONS_ESCALATION_REASON_UNKNOWN');
  });

  test('AddInternalNote: the note is kept, shown to GetOpsCase, and its text reaches no audit row, log line or error', async () => {
    const created = await openCase();
    const actor = user();
    const text = `${NEEDLE_NOTE} the customer asked to be called after five`;
    const added = await run((tx) =>
      app.commands.addInternalNote(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 1,
        noteId: newId(),
        bodyText: text,
      }),
    );
    expect(added.data.case.version).toBe(2);
    expect(added.data.case.state).toBe('OPEN');
    const view = await reads.getOpsCase(actor, created.id);
    expect(view.notes.map((n) => n.body_text)).toEqual([text]);
    const audits = await auditsOf(actor.userId);
    expect(audits.map((a) => a.action)).toEqual([
      'operations.case.note-added',
      'operations.case.viewed',
    ]);
    expect(audits[0]?.after_summary).toMatchObject({ note_id: added.data.note_id });
    expect(audits[1]?.after_summary).toEqual({ version: 2, note_count: 1 });
    expect(JSON.stringify(audits)).not.toContain(NEEDLE_NOTE);
    // a refused note (whitespace only) names the field, never the text
    const blank = await appRejection(
      run((tx) =>
        app.commands.addInternalNote(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 2,
          noteId: newId(),
          bodyText: '   ',
        }),
      ),
    );
    expect(blank.details).toEqual({ fields: ['body_text'] });
    expect(JSON.stringify(sink.records)).not.toContain(NEEDLE_NOTE);
  });

  test('ResolveOpsCase and CloseOpsCase: OPEN cannot be resolved; ASSIGNED -> RESOLVED -> CLOSED; a CLOSED case takes nothing', async () => {
    const created = await openCase();
    const actor = user();
    const open = await appRejection(
      run((tx) =>
        app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 1 }),
      ),
    );
    expect(open.code).toBe('OPERATIONS_CASE_MOVE_NOT_ALLOWED');
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 1,
        assignmentId: newId(),
        assigneeUserId: actor.userId,
      }),
    );
    const early = await appRejection(
      run((tx) => app.commands.closeOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 })),
    );
    expect(early.code).toBe('OPERATIONS_CASE_MOVE_NOT_ALLOWED');
    const resolved = await run((tx) =>
      app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 }),
    );
    expect(resolved.data.case).toMatchObject({ state: 'RESOLVED', version: 4 });
    const closed = await run((tx) =>
      app.commands.closeOpsCase(tx, { actor, caseId: created.id, expectedVersion: 4 }),
    );
    expect(closed.data.case).toMatchObject({ state: 'CLOSED', version: 5 });
    const note = await appRejection(
      run((tx) =>
        app.commands.addInternalNote(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 5,
          noteId: newId(),
          bodyText: 'late',
        }),
      ),
    );
    expect(note.code).toBe('OPERATIONS_CASE_MOVE_NOT_ALLOWED');
    // a CLOSED case lets a new case of that kind open for the subject (D-5)
    const reopened = await openCase(actor, created.subject_id);
    expect(reopened.id).not.toBe(created.id);
  });

  test('an unknown case is OPERATIONS_CASE_NOT_FOUND for every command and query', async () => {
    const actor = user();
    const missing = newId();
    const target = { actor, caseId: missing, expectedVersion: 1 };
    for (const attempt of [
      (tx: Transaction) => app.commands.resolveOpsCase(tx, target),
      (tx: Transaction) =>
        app.commands.addInternalNote(tx, { ...target, noteId: newId(), bodyText: 'x' }),
    ]) {
      expect((await appRejection(run(attempt))).code).toBe('OPERATIONS_CASE_NOT_FOUND');
    }
    for (const read of [
      () => reads.getOpsCase(actor, missing),
      () => reads.getOpsCaseSlaStatus(missing),
      () => reads.getManualActionHistory(missing),
    ]) {
      expect((await appRejection(read())).code).toBe('OPERATIONS_CASE_NOT_FOUND');
    }
    expect((await appRejection(reads.listOpsQueueCases(newId()))).code).toBe(
      'OPERATIONS_QUEUE_NOT_FOUND',
    );
  });

  test('GetSLAStatus answers age only from opened_at (OD-W8-05 B), with no target', async () => {
    const created = await openCase();
    clockAt = new Date(clockAt.getTime() + 90_500);
    const status = await reads.getOpsCaseSlaStatus(created.id);
    expect(status).toEqual({
      case_id: created.id,
      state: 'OPEN',
      opened_at: created.opened_at,
      measured_at: clockAt.toISOString(),
      age_seconds: 90,
    });
  });

  test("the queue page lists the queue's open cases oldest first, with has_more, and leaves CLOSED out", async () => {
    // a closed case of the same queue first: it is neither listed nor counted
    const actor = user();
    const done = await openCase(actor, newId(), 'SERVICE_RECOVERY');
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor,
        caseId: done.id,
        expectedVersion: 1,
        assignmentId: newId(),
        assigneeUserId: actor.userId,
      }),
    );
    await run((tx) =>
      app.commands.resolveOpsCase(tx, { actor, caseId: done.id, expectedVersion: 3 }),
    );
    await run((tx) =>
      app.commands.closeOpsCase(tx, { actor, caseId: done.id, expectedVersion: 4 }),
    );
    const created = await openCase(user(), newId(), 'SERVICE_RECOVERY');
    const queueId = created.ops_queue_id ?? '';
    const counted = (await reads.listOpsQueues()).queues.find((q) => q.id === queueId);
    const openRows = await run((tx) => opsCaseRepository.listOpenCasesForQueue(tx, queueId, 101));
    expect(counted?.open_case_count).toBe(openRows.length);
    const page = await reads.listOpsQueueCases(queueId, 1);
    expect(page.queue.queue_key).toBe('SERVICE_RECOVERY');
    expect(page.cases).toHaveLength(1);
    const all = await reads.listOpsQueueCases(queueId, 100);
    expect(all.cases.map((c) => c.id)).toContain(created.id);
    expect(all.cases.map((c) => c.id)).not.toContain(done.id);
    expect(all.cases.every((c) => c.state !== 'CLOSED')).toBe(true);
    const opened = all.cases.map((c) => c.opened_at);
    expect([...opened].sort()).toEqual(opened);
    expect(page.has_more).toBe(all.cases.length > 1);
    expect((await appRejection(reads.listOpsQueueCases(queueId, 101))).code).toBe(
      'OPERATIONS_REQUEST_INVALID',
    );
  });

  describe('G-OPS-004-10: open incident cases come first', () => {
    const at = (minutes: number) => {
      clockAt = new Date(clockAt.getTime() + minutes * 60_000);
    };
    const safety = async (subjectType: string) => {
      at(1);
      const result = await run((tx) =>
        app.commands.createOpsCase(tx, {
          actor: user(),
          caseId: newId(),
          caseKind: 'SAFETY',
          subjectType,
          subjectId: newId(),
        }),
      );
      return result.data.case;
    };
    const take = async (caseId: string, who = user()) => {
      const current = await run((tx) => opsCaseRepository.loadCase(tx, caseId));
      await run((tx) =>
        app.commands.assignOpsCase(tx, {
          actor: who,
          caseId,
          expectedVersion: current?.version,
          assignmentId: newId(),
          assigneeUserId: who.userId,
        }),
      );
      return who;
    };
    const end = async (caseId: string, step: 'resolveOpsCase' | 'closeOpsCase') => {
      const current = await run((tx) => opsCaseRepository.loadCase(tx, caseId));
      await run((tx) =>
        app.commands[step](tx, { actor: user(), caseId, expectedVersion: current?.version }),
      );
    };
    const page = async (
      queueId: string,
      limit: number,
      filters: { state?: string; assignee?: string; order?: string } = {},
      viewer = user(),
    ) => {
      const answer = await reads.listOpsQueueCases(queueId, limit, filters, viewer);
      return { ids: answer.cases.map((c) => c.id), more: answer.has_more };
    };
    const factsOf = async (queueId: string) => {
      const found = (await reads.listOpsQueues()).queues.find((q) => q.id === queueId);
      return [found?.untaken_incident_count, found?.newest_untaken_incident_opened_at];
    };

    test('an incident behind a full page of older cases, and one behind newer ones, both reach the first page; oldest incident on top in both orders and under filters', async () => {
      // both other subjects of the kind, so the order is the incident's and not the queue's
      const older = [await safety('DIAGNOSTIC_CASE'), await safety('WORK_ORDER')];
      const first = await safety('INCIDENT');
      const between = await safety('WORK_ORDER');
      const second = await safety('INCIDENT');
      const newer = await safety('DIAGNOSTIC_CASE');
      const queueId = first.ops_queue_id ?? '';
      const others = [...older, between, newer].map((c) => c.id);
      const incidents = [first.id, second.id];

      expect(await page(queueId, 2)).toEqual({ ids: incidents, more: true });
      expect(await page(queueId, 2, { order: 'newest' })).toEqual({ ids: incidents, more: true });
      expect((await page(queueId, 1, { order: 'newest' })).ids).toEqual([first.id]);
      const oldest = (await page(queueId, 100)).ids;
      const newest = (await page(queueId, 100, { order: 'newest' })).ids;
      expect(oldest.slice(0, 2)).toEqual(incidents);
      expect(oldest.filter((id) => others.includes(id))).toEqual(others);
      expect(newest.filter((id) => others.includes(id))).toEqual([...others].reverse());
      expect(newest).toHaveLength(oldest.length);
      expect((await page(queueId, 2, { state: 'OPEN' })).ids).toEqual(incidents);
      expect((await page(queueId, 2, { assignee: 'unassigned' })).ids).toEqual(incidents);

      // a taken incident steps behind the untaken one, still before every other case; "my cases" too
      const who = await take(first.id);
      await take(older[0]?.id ?? '', who);
      for (const order of ['oldest', 'newest']) {
        expect((await page(queueId, 2, { order })).ids, order).toEqual([second.id, first.id]);
      }
      expect((await page(queueId, 1, { assignee: 'me' }, who)).ids).toEqual([first.id]);

      // resolved: back among the others by its opened time; closed: gone
      await end(first.id, 'resolveOpsCase');
      const after = (await page(queueId, 100)).ids;
      expect(after[0]).toBe(second.id);
      expect(after.filter((id) => [...others, first.id].includes(id))).toEqual([
        ...older.map((c) => c.id),
        first.id,
        between.id,
        newer.id,
      ]);
      await end(first.id, 'closeOpsCase');
      expect((await page(queueId, 100)).ids).not.toContain(first.id);
      await take(second.id);
      await end(second.id, 'resolveOpsCase');
    });

    test('a full page of taken incidents does not hide a new one nobody has taken: it is on the page and first, in both orders', async () => {
      const taken: string[] = [];
      for (let n = 0; n < 100; n += 1) {
        const incident = await safety('INCIDENT');
        await take(incident.id);
        taken.push(incident.id);
      }
      const fresh = await safety('INCIDENT');
      const queueId = fresh.ops_queue_id ?? '';
      for (const order of ['oldest', 'newest']) {
        const shown = await page(queueId, 100, { order });
        expect(shown.more, order).toBe(true);
        expect(shown.ids, order).toEqual([fresh.id, ...taken.slice(0, 99)]);
      }
      await take(fresh.id);
      for (const id of [...taken, fresh.id]) await end(id, 'resolveOpsCase');
      for (const id of [...taken, fresh.id]) await end(id, 'closeOpsCase');
    });

    test('the queue list counts the incident cases nobody has taken and names the newest; taken, resolved and closed ones leave', async () => {
      const other = await safety('WORK_ORDER');
      const queueId = other.ops_queue_id ?? '';
      expect(await factsOf(queueId)).toEqual([0, null]);
      const a = await safety('INCIDENT');
      const b = await safety('INCIDENT');
      expect(await factsOf(queueId)).toEqual([2, b.opened_at]);
      // one taken while another arrives: the count is the same, the newest time is not
      await take(a.id);
      const c = await safety('INCIDENT');
      expect(await factsOf(queueId)).toEqual([2, c.opened_at]);
      await take(c.id);
      expect(await factsOf(queueId)).toEqual([1, b.opened_at]);
      // its assignment ended with nobody after it: it waits again
      await run(async (tx) => {
        const held = await opsCaseRepository.currentAssignment(tx, c.id);
        const row = await opsCaseRepository.loadCase(tx, c.id);
        await opsCaseRepository.endAssignment(tx, c.id, row?.version ?? 0, {
          assignmentId: held?.id ?? '',
          endedAt: clockAt,
        });
      });
      expect(await factsOf(queueId)).toEqual([2, c.opened_at]);
      for (const id of [b.id, c.id]) await take(id);
      expect(await factsOf(queueId)).toEqual([0, null]);
      await end(a.id, 'resolveOpsCase');
      await end(a.id, 'closeOpsCase');
      expect(await factsOf(queueId)).toEqual([0, null]);
      // every other queue says none
      for (const q of (await reads.listOpsQueues()).queues.filter((x) => x.id !== queueId)) {
        expect([q.untaken_incident_count, q.newest_untaken_incident_opened_at]).toEqual([0, null]);
      }
    });
  });

  test('FIX-OPSW-002 D-1, D-2: the queue page filters by state, by the viewer’s own assignment or none, and orders newest first; my_case_count counts the viewer’s', async () => {
    const agent = user();
    const other = user();
    const kind = 'SERVICE_RECOVERY';
    clockAt = new Date(clockAt.getTime() + 60_000);
    const mine = await openCase(agent, newId(), kind);
    clockAt = new Date(clockAt.getTime() + 60_000);
    const theirs = await openCase(other, newId(), kind);
    clockAt = new Date(clockAt.getTime() + 60_000);
    const nobody = await openCase(agent, newId(), kind);
    const queueId = mine.ops_queue_id ?? '';
    for (const [who, target] of [
      [agent, mine],
      [other, theirs],
    ] as const) {
      await run((tx) =>
        app.commands.assignOpsCase(tx, {
          actor: who,
          caseId: target.id,
          expectedVersion: 1,
          assignmentId: newId(),
          assigneeUserId: who.userId,
        }),
      );
    }
    // a case the agent took and another person then took over: its ended assignment is not "mine"
    clockAt = new Date(clockAt.getTime() + 60_000);
    const moved = await openCase(agent, newId(), kind);
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor: agent,
        caseId: moved.id,
        expectedVersion: 1,
        assignmentId: newId(),
        assigneeUserId: agent.userId,
      }),
    );
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor: other,
        caseId: moved.id,
        expectedVersion: 3,
        assignmentId: newId(),
        assigneeUserId: other.userId,
      }),
    );
    const ids = (page: OpsQueueCasePage) => page.cases.map((c) => c.id);

    const meOnly = await reads.listOpsQueueCases(queueId, 100, { assignee: 'me' }, agent);
    expect(ids(meOnly)).toEqual([mine.id]);
    const otherOnly = await reads.listOpsQueueCases(queueId, 100, { assignee: 'me' }, other);
    expect(ids(otherOnly)).toEqual([theirs.id, moved.id]);
    const unassigned = ids(
      await reads.listOpsQueueCases(queueId, 100, { assignee: 'unassigned' }, agent),
    );
    expect(unassigned).toContain(nobody.id);
    expect(unassigned).not.toContain(mine.id);
    expect(unassigned).not.toContain(theirs.id);
    expect(unassigned).not.toContain(moved.id);

    const assigned = await reads.listOpsQueueCases(queueId, 100, { state: 'ASSIGNED' }, agent);
    expect(assigned.cases.every((c) => c.state === 'ASSIGNED')).toBe(true);
    expect(ids(assigned)).toEqual(expect.arrayContaining([mine.id, theirs.id]));
    expect(ids(assigned)).not.toContain(nobody.id);
    const mineAssigned = await reads.listOpsQueueCases(
      queueId,
      100,
      { state: 'ASSIGNED', assignee: 'me' },
      agent,
    );
    expect(ids(mineAssigned)).toEqual([mine.id]);
    expect(
      ids(await reads.listOpsQueueCases(queueId, 100, { state: 'OPEN', assignee: 'me' }, agent)),
    ).toEqual([]);

    const oldest = ids(await reads.listOpsQueueCases(queueId, 100, { order: 'oldest' }, agent));
    const newest = ids(await reads.listOpsQueueCases(queueId, 100, { order: 'newest' }, agent));
    expect(newest).toEqual([...oldest].reverse());

    const counted = (q: { readonly queues: readonly OpsQueueView[] }) =>
      q.queues.find((x) => x.id === queueId);
    expect(counted(await reads.listOpsQueues(agent))?.my_case_count).toBe(1);
    expect(counted(await reads.listOpsQueues(other))?.my_case_count).toBe(2);
    expect(counted(await reads.listOpsQueues(user()))?.my_case_count).toBe(0);
    expect(
      (await reads.listOpsQueues(agent)).queues.every((q) => q.my_case_count <= q.open_case_count),
    ).toBe(true);

    for (const [filters, field] of [
      [{ state: 'CLOSED' }, 'state'],
      [{ state: 'open' }, 'state'],
      [{ assignee: other.userId }, 'assignee'],
      [{ assignee: 'ME' }, 'assignee'],
      [{ order: 'random' }, 'order'],
    ] as const) {
      const refused = await appRejection(reads.listOpsQueueCases(queueId, 10, filters, agent));
      expect(refused.code).toBe('OPERATIONS_REQUEST_INVALID');
      expect(refused.details).toEqual({ fields: [field] });
    }
  });

  test('GetManualActionHistory answers the manual actions of the case as purpose-built views', async () => {
    const created = await openCase();
    expect((await reads.getManualActionHistory(created.id)).manual_actions).toEqual([]);
    const action = await run((tx) => proposeAction(tx, { opsCaseId: created.id }));
    const history = await reads.getManualActionHistory(created.id);
    expect(history.manual_actions).toEqual([
      expect.objectContaining({ id: action.id, state: 'PROPOSED', authorized_by_user_id: null }),
    ]);
    expect(Object.keys(history.manual_actions[0] ?? {})).not.toContain('execution_operation_id');
  });

  // FIX-OPS-004 Part A1 (plan D-8, D-16): each command writes its one case event in its own
  // transaction; a refusal writes none; a transaction rolled back after the append keeps none ------

  const eventsOf = async (caseId: string) =>
    (await readOutboxEvents(db(), { aggregateId: caseId })).map((e) => ({
      type: e.event_type,
      actor: [e.actor_type, e.actor_id],
      causation: e.causation_id,
      payload: e.payload_json,
    }));
  const ROLLBACK = new Error('rolled back after the command');
  /** Runs `work` in one transaction and then throws, so the transaction rolls back. */
  const rolledBack = (work: (tx: Transaction) => Promise<unknown>) =>
    ctx(() =>
      db().transaction(async (tx) => {
        await work(tx);
        throw ROLLBACK;
      }),
    ).catch((error: unknown) => error);
  /** A case ASSIGNED to a fresh staff member, at version 3. */
  async function takenCase(actor = user()) {
    const created = await openCase(actor);
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 1,
        assignmentId: newId(),
        assigneeUserId: actor.userId,
      }),
    );
    return created;
  }

  test('FIX-OPS-004 D-8: CreateOpsCase writes exactly one OPS_CASE_CREATED; a duplicate and a rolled-back create write none', async () => {
    const actor = user();
    const created = await openCase(actor, newId(), 'SAFETY');
    expect(await eventsOf(created.id)).toEqual([
      {
        type: 'fixora.operations.ops_case_created',
        actor: ['user', actor.userId],
        causation: null,
        payload: {
          case_id: created.id,
          case_kind: 'SAFETY',
          subject_type: 'WORK_ORDER',
          subject_id: created.subject_id,
          ops_queue_id: created.ops_queue_id,
          state: 'OPEN',
          case_version: 1,
        },
      },
    ]);
    const duplicateId = newId();
    await appRejection(
      run((tx) =>
        app.commands.createOpsCase(tx, {
          actor,
          caseId: duplicateId,
          caseKind: 'SAFETY',
          subjectType: 'WORK_ORDER',
          subjectId: created.subject_id,
        }),
      ),
    );
    expect(await eventsOf(duplicateId)).toEqual([]);
    const lostId = newId();
    expect(
      await rolledBack((tx) =>
        app.commands.createOpsCase(tx, {
          actor,
          caseId: lostId,
          caseKind: 'SAFETY',
          subjectType: 'WORK_ORDER',
          subjectId: newId(),
        }),
      ),
    ).toBe(ROLLBACK);
    expect(await eventsOf(lostId)).toEqual([]);
    expect(await run((tx) => opsCaseRepository.loadCase(tx, lostId))).toBeUndefined();
  });

  test('FIX-OPS-004 D-8: AssignOpsCase writes exactly one OPS_CASE_ASSIGNED; a refusal and a rollback write none', async () => {
    const actor = user();
    const created = await openCase(actor);
    const assignmentId = newId();
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 1,
        assignmentId,
        assigneeUserId: actor.userId,
      }),
    );
    const assigned = (await eventsOf(created.id)).filter(
      (e) => e.type === 'fixora.operations.ops_case_assigned',
    );
    expect(assigned).toEqual([
      {
        type: 'fixora.operations.ops_case_assigned',
        actor: ['user', actor.userId],
        causation: null,
        payload: {
          case_id: created.id,
          case_kind: 'DISPATCH',
          ops_queue_id: created.ops_queue_id,
          assignment_id: assignmentId,
          assignee_user_id: actor.userId,
          previous_assignment_id: null,
          state: 'ASSIGNED',
          case_version: 3,
        },
      },
    ]);
    // the same assignee again is refused: no event
    await appRejection(
      run((tx) =>
        app.commands.assignOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 3,
          assignmentId: newId(),
          assigneeUserId: actor.userId,
        }),
      ),
    );
    expect(
      await rolledBack((tx) =>
        app.commands.assignOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 3,
          assignmentId: newId(),
          assigneeUserId: newId(),
        }),
      ),
    ).toBe(ROLLBACK);
    expect((await eventsOf(created.id)).map((e) => e.type)).toEqual([
      'fixora.operations.ops_case_created',
      'fixora.operations.ops_case_assigned',
    ]);
  });

  test('FIX-OPS-004 D-8: EscalateOpsCase writes exactly one OPS_CASE_ESCALATED; a refusal and a rollback write none', async () => {
    const actor = user();
    const created = await takenCase(actor);
    // refused: no reason list composed (OD-OPS-002-01)
    await appRejection(
      run((tx) =>
        undecided.commands.escalateOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 3,
          escalationId: newId(),
          reasonCode: TEST_REASON,
        }),
      ),
    );
    expect(
      await rolledBack((tx) =>
        app.commands.escalateOpsCase(tx, {
          actor,
          caseId: created.id,
          expectedVersion: 3,
          escalationId: newId(),
          reasonCode: TEST_REASON,
        }),
      ),
    ).toBe(ROLLBACK);
    expect((await eventsOf(created.id)).map((e) => e.type)).not.toContain(
      'fixora.operations.ops_case_escalated',
    );
    const escalationId = newId();
    await run((tx) =>
      app.commands.escalateOpsCase(tx, {
        actor,
        caseId: created.id,
        expectedVersion: 3,
        escalationId,
        reasonCode: TEST_REASON,
      }),
    );
    expect(
      (await eventsOf(created.id)).filter((e) => e.type === 'fixora.operations.ops_case_escalated'),
    ).toEqual([
      {
        type: 'fixora.operations.ops_case_escalated',
        actor: ['user', actor.userId],
        causation: null,
        payload: {
          case_id: created.id,
          case_kind: 'DISPATCH',
          ops_queue_id: created.ops_queue_id,
          escalation_id: escalationId,
          reason_code: TEST_REASON,
          state: 'ESCALATED',
          // the escalation record bumps the version, then the move does
          case_version: 5,
        },
      },
    ]);
  });

  test('FIX-OPS-004 D-8: ResolveOpsCase and CloseOpsCase each write exactly one event; a refusal and a rollback write none', async () => {
    const actor = user();
    const created = await takenCase(actor);
    // refused: closing a case that is not RESOLVED
    await appRejection(
      run((tx) => app.commands.closeOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 })),
    );
    expect(
      await rolledBack((tx) =>
        app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 }),
      ),
    ).toBe(ROLLBACK);
    await run((tx) =>
      app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 }),
    );
    // refused: resolving it again
    await appRejection(
      run((tx) =>
        app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 4 }),
      ),
    );
    expect(
      await rolledBack((tx) =>
        app.commands.closeOpsCase(tx, { actor, caseId: created.id, expectedVersion: 4 }),
      ),
    ).toBe(ROLLBACK);
    await run((tx) =>
      app.commands.closeOpsCase(tx, { actor, caseId: created.id, expectedVersion: 4 }),
    );
    const base = {
      case_id: created.id,
      case_kind: 'DISPATCH',
      ops_queue_id: created.ops_queue_id,
    };
    expect(
      (await eventsOf(created.id)).filter((e) =>
        ['fixora.operations.ops_case_resolved', 'fixora.operations.ops_case_closed'].includes(
          e.type,
        ),
      ),
    ).toEqual([
      {
        type: 'fixora.operations.ops_case_resolved',
        actor: ['user', actor.userId],
        causation: null,
        payload: { ...base, state: 'RESOLVED', case_version: 4 },
      },
      {
        type: 'fixora.operations.ops_case_closed',
        actor: ['user', actor.userId],
        causation: null,
        payload: { ...base, state: 'CLOSED', case_version: 5 },
      },
    ]);
  });

  test('FIX-OPS-004 D-5: a staff create succeeds once the first case is RESOLVED (it need not be CLOSED)', async () => {
    const actor = user();
    const created = await takenCase(actor);
    await run((tx) =>
      app.commands.resolveOpsCase(tx, { actor, caseId: created.id, expectedVersion: 3 }),
    );
    const next = await openCase(actor, created.subject_id);
    expect(next.id).not.toBe(created.id);
    expect(next.state).toBe('OPEN');
    // and the new working case blocks a third
    const third = await appRejection(
      run((tx) =>
        app.commands.createOpsCase(tx, {
          actor,
          caseId: newId(),
          caseKind: 'DISPATCH',
          subjectType: 'SERVICE_REQUEST',
          subjectId: created.subject_id,
        }),
      ),
    );
    expect(third.details).toEqual({ case_id: next.id });
  });
});
