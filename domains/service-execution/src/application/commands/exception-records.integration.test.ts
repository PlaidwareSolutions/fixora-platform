import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { noActiveVersionError } from '@fixora/platform-policy';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  LIST_LIMIT,
  type ServiceApplication,
  type ServicePolicyDecision,
  type ServicePolicyPort,
} from '../../contracts/application.js';
import { exceptionRecordRepository } from '../../infrastructure/repositories/exception-record-repository.js';
import {
  constraintOf,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/service.test-support.js';
import {
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
} from './application.test-support.js';
import { type Readers, codeOf, fingerprint, inTxOf, stagesOf } from './proving.test-support.js';

/**
 * FIX-SVC-007 acceptance criteria 1 to 3 at the domain level, on real PostgreSQL (plan section 3):
 * a completion refused for unconfigured conditions, each basis in turn and `NO_ACTIVE_VERSION`
 * (`POLICY_UNRESOLVED`) among them, leaves exactly one record and changes nothing else (the work
 * order, its children, its operation keys, its audit rows and its outbox are byte-equal before and
 * after); the refusal still answers `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`; one record per
 * attempt key; nothing is recorded for a shortfall, a port failure or a non-participant; a record
 * that cannot be written never changes the answer. The two lists: order, paging, the cursor, the
 * work order's current state and one audit row per page. The values are test values: no completion
 * policy version is supplied by OD-W5-08.
 */
type Answer = 'none' | 'down' | 'review' | 'denyOther' | 'allowEmpty' | 'shortfall';

class ShapedPolicy implements ServicePolicyPort {
  answer: Answer = 'none';
  readonly decisions: string[] = [];

  evaluate(request: { readonly policyName: string }): Promise<ServicePolicyDecision> {
    if (this.answer === 'none') return Promise.reject(noActiveVersionError());
    if (this.answer === 'down') return Promise.reject(new Error('trust and risk down'));
    const decisionId = randomUUID();
    this.decisions.push(decisionId);
    const outcome =
      this.answer === 'review' ? 'review' : this.answer === 'allowEmpty' ? 'allow' : 'deny';
    const reasonCodes =
      this.answer === 'denyOther'
        ? ['A_REASON_NOBODY_NAMED']
        : this.answer === 'shortfall'
          ? ['AFTER_EVIDENCE_SHORT']
          : [];
    return Promise.resolve({
      decisionId,
      policyName: request.policyName,
      policyVersion: 'v1',
      outcome,
      reasonCodes,
    });
  }

  valuesOf() {
    // an allow over a version that requires nothing: the domain rule refuses the conditions
    return Promise.resolve({
      minimumBeforeCount: 0,
      minimumAfterCount: 0,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
  }
}

const UNCONFIGURED = 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED';
/** D-14: the exact answer keys of each list row. */
const REFUSED_KEYS = [
  'attempted_at',
  'basis',
  'policy_decision_id',
  'record_id',
  'recorded_at',
  'refusal_code',
  'service_request_id',
  'work_order_id',
  'work_order_state',
  'work_order_version',
];
const NEEDS_PERSON_KEYS = [
  'error_code',
  'kind',
  'record_id',
  'recorded_at',
  'service_request_id',
  'source_event_id',
  'work_order_id',
  'work_order_state',
];
/** A list read as a route makes it: inside a request's unit-of-work context (its audit row). */
const asRequest = <T>(work: () => Promise<T>): Promise<T> =>
  runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);

describe('FIX-SVC-007: refused completions are recorded once and change nothing else', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  const readers: Readers = {
    audit: (actorId) => readAuditEvents(db(), { actorId }),
    outbox: (aggregateId) => readOutboxEvents(db(), { aggregateId }),
  };
  let world: World;
  let app: ServiceApplication;
  let policy: ShapedPolicy;
  let sink = createMemorySink();
  const fresh = (refusalDatabase: Pick<Database, 'transaction'> | null = db()) => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    policy = new ShapedPolicy();
    sink = createMemorySink();
    app = composeFor(db(), world, {
      policy,
      ...(refusalDatabase === null ? {} : { refusalDatabase }),
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink,
      }),
    });
  };
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });

  async function inProgress(): Promise<{ party: Party; id: string }> {
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const { workOrderId: id } = await stage(party, 'IN_PROGRESS');
    return { party, id };
  }
  const complete = (party: Party, id: string, extra: Record<string, unknown> = {}) =>
    codeOf(inTx((tx) => app.commands.completeWork(tx, tech(party, id, extra))));
  const print = (party: Party, id: string) =>
    fingerprint(db, readers, id, [party.technicianUserId, STAFF]);
  const recordsOf = async (workOrderId: string) =>
    (
      await db().transaction((tx) =>
        tx.query(
          `SELECT id, work_order_id, service_request_id, technician_id, work_order_version,
             refusal_code, basis, policy_decision_id
           FROM service.refused_completions WHERE work_order_id = $1 ORDER BY recorded_at, id`,
          [workOrderId],
        ),
      )
    ).rows as Record<string, unknown>[];
  /** Every row of the tables a refusal could touch outside the work order's own fingerprint. */
  const elsewhere = async (party: Party) =>
    JSON.stringify(
      await db().transaction(async (tx) => ({
        needsPerson: (await tx.query('SELECT count(*)::int AS n FROM service.needs_person_records'))
          .rows,
        workOrders: (
          await tx.query(
            'SELECT id, state, version FROM service.work_orders WHERE service_request_id = $1 ORDER BY id',
            [party.requestId],
          )
        ).rows,
        audit: (await readAuditEvents(db(), { actorId: party.technicianUserId })).length,
      })),
    );

  const BASES: readonly [string, Answer, string, boolean][] = [
    ['no active version (POLICY_UNRESOLVED)', 'none', 'NO_ACTIVE_VERSION', false],
    ['an outcome that is neither allow nor deny', 'review', 'POLICY_OUTCOME_NOT_DECIDED', true],
    ['a deny naming no evidence shortfall', 'denyOther', 'DENY_WITHOUT_SHORTFALL', true],
    [
      'an allow whose decided values are no usable conditions',
      'allowEmpty',
      'CONDITIONS_INVALID',
      true,
    ],
  ];

  for (const [name, answer, basis, decided] of BASES) {
    test(`${name}: still refused, exactly one record (${basis}), nothing else written`, async () => {
      fresh();
      const { party, id } = await inProgress();
      policy.answer = answer;
      const before = await print(party, id);
      const others = await elsewhere(party);
      expect(await complete(party, id)).toBe(UNCONFIGURED);
      expect(await print(party, id)).toBe(before);
      expect(await elsewhere(party)).toBe(others);
      const rows = await recordsOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        work_order_id: id,
        service_request_id: party.requestId,
        technician_id: party.technicianId,
        refusal_code: UNCONFIGURED,
        basis,
        policy_decision_id: decided ? policy.decisions.at(-1) : null,
      });
      const workOrder = (
        await db().transaction((tx) =>
          tx.query('SELECT version FROM service.work_orders WHERE id = $1', [id]),
        )
      ).rows[0] as { version: number };
      expect(rows[0]?.work_order_version).toBe(workOrder.version);
    });
  }

  test('one record per attempt key: the same key twice is one row, a new key a second; without a key each operation id is its own attempt', async () => {
    fresh();
    const { party, id } = await inProgress();
    expect(await complete(party, id, { attemptKey: 'attempt-1' })).toBe(UNCONFIGURED);
    expect(await complete(party, id, { attemptKey: 'attempt-1' })).toBe(UNCONFIGURED);
    expect(await recordsOf(id)).toHaveLength(1);
    expect(await complete(party, id, { attemptKey: 'attempt-2' })).toBe(UNCONFIGURED);
    expect(await recordsOf(id)).toHaveLength(2);
    expect(await complete(party, id)).toBe(UNCONFIGURED);
    expect(await complete(party, id)).toBe(UNCONFIGURED);
    expect(await recordsOf(id)).toHaveLength(4);
    // the key is hashed into the id, never stored
    const raw = JSON.stringify(
      (
        await db().transaction((tx) =>
          tx.query('SELECT * FROM service.refused_completions WHERE work_order_id = $1', [id]),
        )
      ).rows,
    );
    expect(raw).not.toContain('attempt-1');
  });

  test('not recorded: a shortfall (the technician cures it), a port failure (retryable), a non-participant, a work order that is not in progress', async () => {
    fresh();
    const { party, id } = await inProgress();
    policy.answer = 'shortfall';
    expect(await complete(party, id)).toBe('SERVICE_COMPLETION_CONDITIONS_NOT_MET');
    policy.answer = 'down';
    expect(await complete(party, id)).toBe('SERVICE_PORT_UNAVAILABLE');
    policy.answer = 'none';
    const stranger = seedAssignment(world, { appointmentState: 'ARRIVED' });
    expect(await complete(stranger, id)).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    expect(await recordsOf(id)).toEqual([]);
    const other = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const { workOrderId: early } = await stage(other, 'TECH_REVIEW');
    expect(await complete(other, early)).toBe('SERVICE_INVALID_STATE_TRANSITION');
    expect(await recordsOf(early)).toEqual([]);
  });

  test('a record that cannot be written never changes the answer: refused as before, logged for a person', async () => {
    fresh({ transaction: () => Promise.reject(new Error('decision pool exhausted')) });
    const { party, id } = await inProgress();
    expect(await complete(party, id)).toBe(UNCONFIGURED);
    expect(await recordsOf(id)).toEqual([]);
    const logged = sink.records.filter(
      (r) => r.message === 'service refused completion not recorded',
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ level: 'error' });
    expect(JSON.stringify(logged[0])).toContain(id);
    // no refusal database composed at all: the same
    fresh(null);
    const second = await inProgress();
    expect(await complete(second.party, second.id)).toBe(UNCONFIGURED);
    expect(await recordsOf(second.id)).toEqual([]);
  });

  test('the record is append only: UPDATE, DELETE and TRUNCATE are refused', async () => {
    fresh();
    const { party, id } = await inProgress();
    await complete(party, id);
    for (const statement of [
      `UPDATE service.refused_completions SET basis = 'POLICY_NOT_COMPOSED' WHERE work_order_id = $1`,
      'DELETE FROM service.refused_completions WHERE work_order_id = $1',
    ]) {
      const error = await rejection(db().transaction((tx) => tx.query(statement, [id])));
      expect(constraintOf(error), statement).toBe('refused_completions_append_only');
    }
    const truncate = await rejection(
      db().transaction((tx) => tx.query('TRUNCATE service.refused_completions')),
    );
    expect(constraintOf(truncate)).toBe('refused_completions_append_only');
    expect(await recordsOf(id)).toHaveLength(1);
  });

  test('ListRefusedCompletions: oldest first, keyset pages of LIST_LIMIT, the current state, one audit row per page', async () => {
    fresh();
    const { party, id } = await inProgress();
    await complete(party, id);
    // rows recorded far in the future sort last, after whatever earlier tests wrote
    const ids: string[] = [];
    await handle.inTx(async (tx) => {
      for (let i = 0; i < LIST_LIMIT + 3; i += 1) {
        const recordId = randomUUID();
        ids.push(recordId);
        await exceptionRecordRepository.recordRefusedCompletion(tx, {
          id: recordId,
          workOrderId: id,
          serviceRequestId: party.requestId,
          technicianId: party.technicianId,
          workOrderVersion: 1,
          refusalCode: UNCONFIGURED,
          basis: 'NO_ACTIVE_VERSION',
          policyDecisionId: null,
          attemptedAt: new Date('2999-01-01T00:00:00Z'),
          recordedAt: new Date(Date.UTC(2999, 0, 1, 0, 0, i)),
        });
      }
    });
    const viewer = randomUUID();
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await asRequest(() => app.queries.listRefusedCompletions(viewer, after));
      pages += 1;
      expect(page.refused_completions.length).toBeLessThanOrEqual(LIST_LIMIT);
      seen.push(...page.refused_completions.map((r) => r.record_id));
      // D-14: exactly these keys; never the technician row, the assignment or a user
      for (const row of page.refused_completions) {
        expect(Object.keys(row).sort()).toEqual(REFUSED_KEYS);
      }
      for (const row of page.refused_completions) {
        if (row.work_order_id === id) expect(row.work_order_state).toBe('IN_PROGRESS');
      }
      if (page.next_after === null) break;
      after = page.next_after;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.slice(-ids.length)).toEqual(ids);
    const first = (await recordsOf(id))[0]?.id;
    expect(seen).toContain(first);
    const audits = (await readAuditEvents(db(), { actorId: viewer })).filter(
      (r) => r.action === 'work-order.refused-completion.list',
    );
    expect(audits).toHaveLength(pages);
    // a malformed cursor is refused before the read, and audits nothing
    expect(await codeOf(asRequest(() => app.queries.listRefusedCompletions(viewer, 'nope')))).toBe(
      'SERVICE_REQUEST_INVALID',
    );
    expect(
      (await readAuditEvents(db(), { actorId: viewer })).filter(
        (r) => r.action === 'work-order.refused-completion.list',
      ),
    ).toHaveLength(pages);
  });

  test('ListNeedsPersonRecords: oldest first, keyset pages, the state of a named work order (null for a creation), one audit row per page', async () => {
    fresh();
    const { party, id } = await inProgress();
    const ids: string[] = [];
    await handle.inTx(async (tx) => {
      for (let i = 0; i < LIST_LIMIT + 2; i += 1) {
        const recordId = randomUUID();
        ids.push(recordId);
        const visit = i === LIST_LIMIT;
        await exceptionRecordRepository.recordNeedsPerson(tx, {
          id: recordId,
          kind: visit ? 'VISIT_NOT_REACHED' : 'CREATION_NEEDS_PERSON',
          errorCode: visit ? 'VISIT_NOT_REACHED' : 'SERVICE_ASSIGNMENT_NOT_FOUND',
          serviceRequestId: party.requestId,
          assignmentId: visit ? party.assignmentId : randomUUID(),
          workOrderId: visit ? id : null,
          sourceEventId: randomUUID(),
          recordedAt: new Date(Date.UTC(2999, 0, 1, 0, 0, i)),
        });
      }
    });
    const viewer = randomUUID();
    const rows: { record_id: string; work_order_state: string | null; kind: string }[] = [];
    let after: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await asRequest(() => app.queries.listNeedsPersonRecords(viewer, after));
      pages += 1;
      expect(page.records.length).toBeLessThanOrEqual(LIST_LIMIT);
      rows.push(...page.records);
      // D-14: exactly these keys; never the assignment, the technician row or a user
      for (const row of page.records) expect(Object.keys(row).sort()).toEqual(NEEDS_PERSON_KEYS);
      if (page.next_after === null) break;
      after = page.next_after;
    }
    const tail = rows.slice(-ids.length);
    expect(tail.map((r) => r.record_id)).toEqual(ids);
    expect(tail.filter((r) => r.kind === 'VISIT_NOT_REACHED')).toEqual([
      expect.objectContaining({ work_order_state: 'IN_PROGRESS' }),
    ]);
    expect(
      tail
        .filter((r) => r.kind === 'CREATION_NEEDS_PERSON')
        .every((r) => r.work_order_state === null),
    ).toBe(true);
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(
      (await readAuditEvents(db(), { actorId: viewer })).filter(
        (r) => r.action === 'work-order.needs-person.list',
      ),
    ).toHaveLength(pages);
    // a cursor that names no record yields an empty page
    expect(
      (await asRequest(() => app.queries.listNeedsPersonRecords(viewer, randomUUID()))).records,
    ).toEqual([]);
  });

  test('the lists are read only: every service table and the outbox are unchanged by a read; only one audit row per page is written', async () => {
    fresh();
    const { party, id } = await inProgress();
    await complete(party, id);
    const tables = (
      await db().transaction((tx) =>
        tx.query(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'service' ORDER BY table_name",
        ),
      )
    ).rows.map((r) => String((r as { table_name: unknown }).table_name));
    const snapshot = () =>
      db().transaction(async (tx) => {
        const out: Record<string, unknown> = {};
        for (const table of tables) {
          out[table] = (
            await tx.query(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h,
              count(*)::int AS n FROM service.${table} t`)
          ).rows[0];
        }
        out.outbox = (
          await tx.query('SELECT count(*)::int AS n FROM platform.outbox_events')
        ).rows[0];
        out.audit = (
          await tx.query('SELECT count(*)::int AS n FROM platform.audit_events')
        ).rows[0];
        return out;
      });
    const before = await snapshot();
    const viewer = randomUUID();
    await asRequest(() => app.queries.listNeedsPersonRecords(viewer));
    await asRequest(() => app.queries.listRefusedCompletions(viewer));
    const after = await snapshot();
    const { audit: auditBefore, ...restBefore } = before;
    const { audit: auditAfter, ...restAfter } = after;
    expect(restAfter).toEqual(restBefore);
    expect((auditAfter as { n: number }).n - (auditBefore as { n: number }).n).toBe(2);
    expect((await readAuditEvents(db(), { actorId: viewer })).map((r) => r.action).sort()).toEqual([
      'work-order.needs-person.list',
      'work-order.refused-completion.list',
    ]);
  });

  test('the needs-person record is append only, and a visit record must name a work order that exists', async () => {
    fresh();
    const { party, id } = await inProgress();
    const recordId = randomUUID();
    await handle.inTx((tx) =>
      exceptionRecordRepository.recordNeedsPerson(tx, {
        id: recordId,
        kind: 'VISIT_NOT_REACHED',
        errorCode: 'VISIT_NOT_REACHED',
        serviceRequestId: party.requestId,
        assignmentId: party.assignmentId,
        workOrderId: id,
        sourceEventId: randomUUID(),
        recordedAt: new Date(),
      }),
    );
    const again = await handle.inTx((tx) =>
      exceptionRecordRepository.recordNeedsPerson(tx, {
        id: recordId,
        kind: 'VISIT_NOT_REACHED',
        errorCode: 'VISIT_NOT_REACHED',
        serviceRequestId: party.requestId,
        assignmentId: party.assignmentId,
        workOrderId: id,
        sourceEventId: randomUUID(),
        recordedAt: new Date(),
      }),
    );
    expect(again.recorded).toBe(false);
    const error = await rejection(
      db().transaction((tx) =>
        tx.query('DELETE FROM service.needs_person_records WHERE id = $1', [recordId]),
      ),
    );
    expect(constraintOf(error)).toBe('needs_person_records_append_only');
    const ghost = await rejection(
      handle.inTx((tx) =>
        exceptionRecordRepository.recordNeedsPerson(tx, {
          id: randomUUID(),
          kind: 'VISIT_NOT_REACHED',
          errorCode: 'VISIT_NOT_REACHED',
          serviceRequestId: party.requestId,
          assignmentId: party.assignmentId,
          workOrderId: randomUUID(),
          sourceEventId: randomUUID(),
          recordedAt: new Date(),
        }),
      ),
    );
    expect(constraintOf(ghost)).toBe('needs_person_records_work_order_fkey');
  });
});
