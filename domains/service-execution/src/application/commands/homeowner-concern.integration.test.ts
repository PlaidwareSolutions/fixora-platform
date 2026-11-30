import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LIST_LIMIT, type ServiceApplication } from '../../contracts/application.js';
import { customerConcernRepository } from '../../infrastructure/repositories/customer-concern-repository.js';
import {
  constraintOf,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/service.test-support.js';
import {
  OUTCOME_CODES,
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';
import { type Readers, codeOf, fingerprint, inTxOf, stagesOf } from './proving.test-support.js';

/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A; OD-W5-05 option A): the homeowner's
 * "report a problem" (`RecordCustomerConcern`) and the staff list of open statements
 * (`ListOpenCustomerConcerns`), on real PostgreSQL with the composed application and in-memory
 * ports. The route's permission and recent sign-in are held by the API suites; here the command's
 * own steps: the version, the bounded text, the creator, independence from the technician, one
 * operation id, the state rule; and the list's order, paging, open rule and audit.
 */
const T = 'SERVICE_ACTOR_NOT_PERMITTED';
const STATEMENT = 'The drain under the sink still leaks after the visit.';
const LIST_KEYS = [
  'concern_id',
  'reported_at',
  'service_request_id',
  'statement',
  'work_order_id',
  'work_order_state',
  'work_order_version_read',
];

describe('FIX-HO-014 Part 3: the homeowner reports a problem with completed work', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  const OTHER_USER = op();
  let world: World;
  let app: ServiceApplication;
  const readers: Readers = {
    audit: (actorId) => readAuditEvents(db(), { actorId }),
    outbox: (aggregateId) => readOutboxEvents(db(), { aggregateId }),
  };
  const fresh = (statement?: string | null) => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(
      db(),
      world,
      statement === undefined ? {} : { signoffStatementVersion: statement },
    );
  };
  const canReport = async (userId: string, id: string) =>
    (await app.queries.getServiceOutcome({ kind: 'HOMEOWNER', userId }, id)).can_report_problem;
  const { stage } = stagesOf({ app: () => app, world: () => world, inTx, staffUserId: STAFF });
  const versionOf = async (id: string) =>
    (await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, id)).version;

  const completed = async (): Promise<{ p: Party; id: string; version: number }> => {
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const s = await stage(p, 'COMPLETED');
    return { p, id: s.workOrderId, version: await versionOf(s.workOrderId) };
  };
  const report = (
    actorId: string,
    id: string,
    expectedVersion?: number,
    statement: unknown = STATEMENT,
    operationId = op(),
  ) =>
    inTx((tx) =>
      app.commands.recordCustomerConcern(tx, {
        actor: user(actorId),
        operationId,
        workOrderId: id,
        statement,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
    );
  const written = (p: Party, id: string) =>
    fingerprint(db, readers, id, [p.homeownerUserId, p.technicianUserId, OTHER_USER, STAFF]);
  const concernRows = async (id: string) =>
    (
      await db().transaction((tx) =>
        tx.query(
          'SELECT reported_by_user_id, statement, work_order_version, work_order_state FROM service.customer_concerns WHERE work_order_id = $1 ORDER BY reported_at, id',
          [id],
        ),
      )
    ).rows;
  const asRequest = <R>(work: () => Promise<R>): Promise<R> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const listAll = async (viewer: string) => {
    const rows: { concern_id: string; work_order_id: string; work_order_state: string }[] = [];
    let after: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await asRequest(() => app.queries.listOpenCustomerConcerns(viewer, after));
      pages += 1;
      expect(page.concerns.length).toBeLessThanOrEqual(LIST_LIMIT);
      for (const row of page.concerns) expect(Object.keys(row).sort()).toEqual(LIST_KEYS);
      rows.push(...page.concerns);
      if (page.next_after === null) break;
      after = page.next_after;
    }
    return { rows, pages };
  };

  test('the creator reports a problem: the statement is recorded under the version read, the work order stays COMPLETED, no event, one audit row without the text; a replay writes nothing more', async () => {
    fresh();
    const { p, id, version } = await completed();
    const recordedBefore = world.recorded.length;
    const operationId = op();
    const result = await report(p.homeownerUserId, id, version, STATEMENT, operationId);
    expect(result.outcome).toBe('changed');
    expect(result.data.work_order).toMatchObject({ state: 'COMPLETED', version: version + 1 });
    expect(result.data.customer_concern).toMatchObject({ work_order_id: id, statement: STATEMENT });
    expect(await concernRows(id)).toEqual([
      {
        reported_by_user_id: p.homeownerUserId,
        statement: STATEMENT,
        work_order_version: version,
        work_order_state: 'COMPLETED',
      },
    ]);
    // no event: nothing is handed to the sink (the event catalog has no concern event)
    expect(world.recorded.length).toBe(recordedBefore);
    expect(await readOutboxEvents(db(), { aggregateId: id })).toEqual([]);
    const audit = (await readAuditEvents(db(), { actorId: p.homeownerUserId })).filter(
      (row) => row.action === 'work-order.concern.record',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      resource_id: id,
      before_summary: { state: 'COMPLETED', version },
      after_summary: { state: 'COMPLETED', version: version + 1 },
    });
    expect(JSON.stringify(audit)).not.toContain('leaks');
    // the same operation id is the same command: answered unchanged, nothing more written
    const before = await written(p, id);
    expect((await report(p.homeownerUserId, id, version, STATEMENT, operationId)).outcome).toBe(
      'unchanged',
    );
    expect(await written(p, id)).toBe(before);
    // a second statement at the current version is a second record (several may be recorded)
    await report(p.homeownerUserId, id, version + 1, 'And the cabinet floor is wet.');
    expect(await concernRows(id)).toHaveLength(2);
  });

  test('after a sign-off (CUSTOMER_REVIEW) the creator may still report a problem; the work order does not move', async () => {
    fresh();
    const { p, id, version } = await completed();
    await inTx((tx) =>
      app.commands.recordCustomerSignoffAsHomeowner(tx, {
        actor: user(p.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        expectedVersion: version,
      }),
    );
    const current = await versionOf(id);
    const result = await report(p.homeownerUserId, id, current);
    expect(result.data.work_order).toMatchObject({ state: 'CUSTOMER_REVIEW' });
    expect(await concernRows(id)).toEqual([
      expect.objectContaining({ work_order_state: 'CUSTOMER_REVIEW', work_order_version: current }),
    ]);
  });

  test('fail closed: no expected_version, a stale version, and a statement that is not bounded text are refused, and write nothing', async () => {
    fresh();
    const { p, id, version } = await completed();
    const before = await written(p, id);
    expect(await codeOf(report(p.homeownerUserId, id))).toBe('EXPECTED_VERSION_REQUIRED');
    expect(await codeOf(report(p.homeownerUserId, id, version - 1))).toBe('VERSION_CONFLICT');
    for (const statement of [null, '', '   ', 'a'.repeat(4001), 'bell\u0007', 42]) {
      expect(
        await codeOf(report(p.homeownerUserId, id, version, statement)),
        String(statement),
      ).toBe('SERVICE_REQUEST_INVALID');
    }
    expect(await written(p, id)).toBe(before);
    // the bound is inclusive: 4000 characters are accepted
    await report(p.homeownerUserId, id, version, 'a'.repeat(4000));
    expect(await concernRows(id)).toHaveLength(1);
  });

  test('anyone but the creator meets the one refusal (another user, the technician, staff), and nothing is written; an unknown work order answers the same', async () => {
    fresh();
    const { p, id, version } = await completed();
    const before = await written(p, id);
    for (const actor of [OTHER_USER, p.technicianUserId, STAFF]) {
      expect(await codeOf(report(actor, id, version)), actor).toBe(T);
    }
    expect(await codeOf(report(p.homeownerUserId, randomUUID(), 1))).toBe(T);
    expect(await written(p, id)).toBe(before);
  });

  test('OD-SVC-005-01: a creator who is the work order technician is refused', async () => {
    fresh();
    const { p, id, version } = await completed();
    const parties = world.requests.get(p.requestId);
    if (parties === undefined) throw new Error('no request');
    world.requests.set(p.requestId, { ...parties, requesterUserId: p.technicianUserId });
    const before = await written(p, id);
    expect(await codeOf(report(p.technicianUserId, id, version))).toBe(T);
    expect(await written(p, id)).toBe(before);
  });

  test('the state rule: before completion and after a person closed the work order the creator is refused, and nothing is written', async () => {
    fresh();
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const s = await stage(p, 'IN_PROGRESS');
    const before = await written(p, s.workOrderId);
    expect(
      await codeOf(report(p.homeownerUserId, s.workOrderId, await versionOf(s.workOrderId))),
    ).toBe('SERVICE_WRITE_NOT_ALLOWED_IN_STATE');
    expect(await written(p, s.workOrderId)).toBe(before);

    const { p: q, id } = await completed();
    await closeByPerson(id);
    const closed = await written(q, id);
    expect(await codeOf(report(q.homeownerUserId, id, await versionOf(id)))).toBe(
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
    expect(await written(q, id)).toBe(closed);
  });

  test('S6: a failed Fulfillment or Supply read is the retryable port error, never a pass', async () => {
    fresh();
    const { p, id, version } = await completed();
    const before = await written(p, id);
    world.failFulfillment = true;
    try {
      expect(await codeOf(report(p.homeownerUserId, id, version))).toBe('SERVICE_PORT_UNAVAILABLE');
    } finally {
      world.failFulfillment = false;
    }
    world.failTechnicians = true;
    try {
      expect(await codeOf(report(p.homeownerUserId, id, version))).toBe('SERVICE_PORT_UNAVAILABLE');
    } finally {
      world.failTechnicians = false;
    }
    expect(await written(p, id)).toBe(before);
  });

  test("H-8 can_report_problem: true for the creator in COMPLETED and CUSTOMER_REVIEW, by the command's own steps; false before completion, after the close, for a creator who is the technician, and for technician and staff viewers; a production composition (no sign-off statement) still offers it", async () => {
    fresh();
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const s = await stage(p, 'IN_PROGRESS');
    // before completion the household reads the outcome, and the read states false (the state rule)
    expect(await canReport(p.homeownerUserId, s.workOrderId)).toBe(false);

    const { p: q, id, version } = await completed();
    expect(
      await app.queries.getServiceOutcome({ kind: 'HOMEOWNER', userId: q.homeownerUserId }, id),
    ).toMatchObject({ work_order_version: version, can_report_problem: true, can_sign_off: true });
    // the read and the command agree: the creator's statement is accepted, and the read still offers it
    await report(q.homeownerUserId, id, version);
    expect(await canReport(q.homeownerUserId, id)).toBe(true);
    // CUSTOMER_REVIEW (after the homeowner's sign-off): still offered, the sign-off no longer
    await inTx((tx) =>
      app.commands.recordCustomerSignoffAsHomeowner(tx, {
        actor: user(q.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        expectedVersion: version + 1,
      }),
    );
    expect(
      await app.queries.getServiceOutcome({ kind: 'HOMEOWNER', userId: q.homeownerUserId }, id),
    ).toMatchObject({ can_report_problem: true, can_sign_off: false });
    // technician and staff viewers read false whatever the state
    expect(
      (await app.queries.getServiceOutcome({ kind: 'STAFF', userId: STAFF }, id))
        .can_report_problem,
    ).toBe(false);
    expect(
      (await app.queries.getServiceOutcome({ kind: 'TECHNICIAN', userId: q.technicianUserId }, id))
        .can_report_problem,
    ).toBe(false);

    // after a person closed the work order the creator still reads it, and the read states false
    const { p: r, id: closedId } = await completed();
    await closeByPerson(closedId);
    expect(await canReport(r.homeownerUserId, closedId)).toBe(false);
    expect(await codeOf(report(r.homeownerUserId, closedId, await versionOf(closedId)))).toBe(
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );

    // OD-SVC-005-01: a creator who is the work order technician is not offered it (and is refused)
    const { p: t, id: ownId, version: ownVersion } = await completed();
    const parties = world.requests.get(t.requestId);
    if (parties === undefined) throw new Error('no request');
    world.requests.set(t.requestId, { ...parties, requesterUserId: t.technicianUserId });
    expect(await canReport(t.technicianUserId, ownId)).toBe(false);
    expect(await codeOf(report(t.technicianUserId, ownId, ownVersion))).toBe(T);

    // OD-W7-13 governs the sign-off statement only: with no statement served the concern stays offered
    fresh(null);
    const { p: u, id: prodId, version: prodVersion } = await completed();
    expect(
      await app.queries.getServiceOutcome({ kind: 'HOMEOWNER', userId: u.homeownerUserId }, prodId),
    ).toMatchObject({ can_report_problem: true, can_sign_off: false });
    expect((await report(u.homeownerUserId, prodId, prodVersion)).outcome).toBe('changed');
  });

  test('H-8 S6: a failed Fulfillment or Supply read on the outcome read is the retryable port error, never a pass, also where only the concern is possible', async () => {
    fresh(null);
    const { p, id } = await completed();
    world.failFulfillment = true;
    try {
      expect(await codeOf(canReport(p.homeownerUserId, id))).toBe('SERVICE_PORT_UNAVAILABLE');
    } finally {
      world.failFulfillment = false;
    }
    world.failTechnicians = true;
    try {
      expect(await codeOf(canReport(p.homeownerUserId, id))).toBe('SERVICE_PORT_UNAVAILABLE');
    } finally {
      world.failTechnicians = false;
    }
    expect(await canReport(p.homeownerUserId, id)).toBe(true);
  });

  /** The OD-W5-09 person path: the sign-off at the homeowner's instruction, an outcome, the close. */
  async function closeByPerson(id: string): Promise<void> {
    await inTx((tx) =>
      app.commands.recordCustomerSignoff(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        instructionReference: 'Homeowner phoned and asked us to sign off.',
        instructionReceivedAt: new Date(),
      }),
    );
    world.outcomeCodes = OUTCOME_CODES;
    await inTx((tx) =>
      app.commands.recordServiceOutcome(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        outcomeCode: 'TEST_RESOLVED',
      }),
    );
    await inTx((tx) =>
      app.commands.closeWorkOrder(tx, { actor: user(STAFF), operationId: op(), workOrderId: id }),
    );
  }

  test('ListOpenCustomerConcerns: oldest first, keyset pages of LIST_LIMIT, the current state; a closed work order drops out; one audit row per page without the text; a malformed cursor is refused', async () => {
    fresh();
    const { p, id, version } = await completed();
    // rows reported far in the future sort last, after whatever earlier tests wrote
    const ids: string[] = [];
    await handle.inTx(async (tx) => {
      for (let i = 0; i < LIST_LIMIT + 2; i += 1) {
        const { concern } = await customerConcernRepository.appendCustomerConcern(
          tx,
          id,
          version + i,
          {
            reportedByUserId: p.homeownerUserId,
            statement: `Statement ${String(i)}`,
            workOrderVersion: version + i,
            workOrderState: 'COMPLETED',
            reportedAt: new Date(Date.UTC(2999, 0, 1, 0, 0, i)),
          },
        );
        ids.push(concern.id);
      }
    });
    const viewer = randomUUID();
    const { rows, pages } = await listAll(viewer);
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(new Set(rows.map((r) => r.concern_id)).size).toBe(rows.length);
    const tail = rows.slice(-ids.length);
    expect(tail.map((r) => r.concern_id)).toEqual(ids);
    for (const row of tail) {
      expect(row).toMatchObject({ work_order_id: id, work_order_state: 'COMPLETED' });
    }
    const audits = (await readAuditEvents(db(), { actorId: viewer })).filter(
      (r) => r.action === 'work-order.customer-concern.list',
    );
    expect(audits).toHaveLength(pages);
    expect(JSON.stringify(audits)).not.toContain('Statement');
    // review m1: each page's audit row names exactly the concern ids it answered (ids only), so the
    // rows together name every concern listed, once
    const summaries = audits.map(
      (r) => r.after_summary as { readonly rows: number; readonly concern_ids?: string[] },
    );
    const audited = summaries.flatMap((summary) => summary.concern_ids ?? []);
    expect([...audited].sort()).toEqual(rows.map((r) => r.concern_id).sort());
    for (const summary of summaries) expect(summary.concern_ids).toHaveLength(summary.rows);
    // the homeowner's user id is never answered
    expect(JSON.stringify(rows)).not.toContain(p.homeownerUserId);
    // a malformed cursor is refused before the read, and audits nothing more
    expect(
      await codeOf(asRequest(() => app.queries.listOpenCustomerConcerns(viewer, 'nope'))),
    ).toBe('SERVICE_REQUEST_INVALID');
    expect(
      (await readAuditEvents(db(), { actorId: viewer })).filter(
        (r) => r.action === 'work-order.customer-concern.list',
      ),
    ).toHaveLength(pages);
    // a cursor that names no concern yields an empty page
    expect(
      (await asRequest(() => app.queries.listOpenCustomerConcerns(viewer, randomUUID()))).concerns,
    ).toEqual([]);
    // once a person closes the work order its statements are no longer open
    await closeByPerson(id);
    const after = await listAll(randomUUID());
    expect(after.rows.filter((r) => r.work_order_id === id)).toEqual([]);
  });

  test('the record is append only: an UPDATE, a DELETE and a TRUNCATE are refused; a state other than COMPLETED or CUSTOMER_REVIEW is refused by the CHECK', async () => {
    fresh();
    const { p, id, version } = await completed();
    await report(p.homeownerUserId, id, version);
    for (const sql of [
      "UPDATE service.customer_concerns SET statement = 'changed' WHERE work_order_id = $1",
      'DELETE FROM service.customer_concerns WHERE work_order_id = $1',
    ]) {
      expect(await rejection(handle.inTx((tx) => tx.query(sql, [id])))).toBeDefined();
    }
    expect(
      await rejection(handle.inTx((tx) => tx.query('TRUNCATE service.customer_concerns'))),
    ).toBeDefined();
    const bad = await rejection(
      handle.inTx((tx) =>
        tx.query(
          `INSERT INTO service.customer_concerns
             (work_order_id, reported_by_user_id, statement, work_order_version, work_order_state, reported_at)
           VALUES ($1, $2, 'x', 1, 'IN_PROGRESS', now())`,
          [id, p.homeownerUserId],
        ),
      ),
    );
    expect(constraintOf(bad)).toBe('customer_concerns_work_order_state_check');
  });
});
