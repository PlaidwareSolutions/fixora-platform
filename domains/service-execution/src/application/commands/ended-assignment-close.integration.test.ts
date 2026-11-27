import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LIST_LIMIT, type ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  CLOSE_REASONS,
  type Party,
  type World,
  composeFor,
  endAssignment,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';
import {
  type Readers,
  type Staged,
  codeOf,
  fingerprint,
  inTxOf,
  stagesOf,
} from './proving.test-support.js';

/**
 * OD-SVC-003-02 (founder round 21; plan D-2 to D-9) over real PostgreSQL, the REAL commands and the
 * REAL outbox: a work order stranded in `CUSTOMER_REJECTED` after Fulfillment ended its assignment
 * appears on the staff list and is closed by a person independent of the job with a governed reason;
 * every other case is not listed and refused with nothing written; the list is audited, ordered,
 * paged by a keyset that survives a close, and three statements plus its audit row per page.
 */
type Row = Awaited<
  ReturnType<ServiceApplication['queries']['listWorkOrdersWithEndedAssignment']>
>['work_orders'][number];

/** Marketplace Supply's technician statuses (its vocabulary; another domain's module is not imported). */
const SUPPLY_STATUSES = [
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
  'INACTIVE',
] as const;

const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

/** A Database whose transactions count the statements sent through them. */
function counting(real: Database, counter: { n: number }): Database {
  const wrap = (tx: Transaction): Transaction => {
    const counted: Transaction = {
      query(sql, params) {
        counter.n += 1;
        return tx.query(sql, params);
      },
    };
    return Object.freeze({ ...tx, ...counted });
  };
  return Object.freeze({
    ...real,
    transaction: ((work: (tx: Transaction) => Promise<unknown>, ...rest: unknown[]) =>
      (real.transaction as (...a: unknown[]) => Promise<unknown>)(
        (tx: Transaction) => work(wrap(tx)),
        ...rest,
      )) as Database['transaction'],
  });
}

/** One list read as a request has it: its audit row needs the request's correlation. */
const page = (on: ServiceApplication, viewer: string, after?: string) =>
  runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
    on.queries.listWorkOrdersWithEndedAssignment(viewer, after),
  );

describe('OD-SVC-003-02: the staff close of a work order stranded after its assignment ended', () => {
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
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    world.closeReasons = CLOSE_REASONS;
    app = composeFor(db(), world, { outbox });
  };
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });

  const party = (): Party => seedAssignment(world, { appointmentState: 'ARRIVED' });
  /** Rejected, optionally with the technician's recorded path, then the homeowner cancels. */
  const stranded = async (path?: 'RESUME' | 'CANCEL', end = true): Promise<Staged> => {
    const s = await stage(party(), 'CUSTOMER_REJECTED');
    if (path !== undefined) {
      await inTx((tx) =>
        app.commands.recordRejectionPathChoice(tx, tech(s.party, s.workOrderId, { choice: path })),
      );
    }
    if (end) endAssignment(world, s.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
    return s;
  };
  const close = (s: Staged, extra: Record<string, unknown> = {}) =>
    inTx((tx) =>
      app.commands.closeWorkOrderAfterAssignmentEnded(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: s.workOrderId,
        reasonCode: 'TEST_REASON_A',
        ...extra,
      }),
    );
  const listed = async (from?: string, viewer = STAFF): Promise<Row[]> => {
    const rows: Row[] = [];
    let after = from;
    for (;;) {
      const got = await page(app, viewer, after);
      rows.push(...got.work_orders);
      if (got.next_after === null) return rows;
      after = got.next_after;
    }
  };
  const mine = (rows: readonly Row[], staged: readonly Staged[]) =>
    rows.filter((r) => staged.some((s) => s.workOrderId === r.work_order_id));
  const print = (s: Staged, actors: readonly string[] = []) =>
    fingerprint(db, readers, s.workOrderId, [
      STAFF,
      s.party.technicianUserId,
      s.party.homeownerUserId,
      ...actors,
    ]);
  const state = async (s: Staged) =>
    (await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, s.workOrderId)).state;

  test('the stranded work order is listed with only what a person needs, closed with the row version, audited, no event; it leaves the list', async () => {
    fresh();
    const s = await stranded();
    const first = await page(app, STAFF);
    expect(first.reason_codes).toEqual(['TEST_REASON_A', 'TEST_REASON_B']);
    const [row] = mine(await listed(), [s]);
    expect(Object.keys(row ?? {}).sort()).toEqual([
      'assignment_end_reason',
      'assignment_ended_at',
      'recorded_path',
      'rejected_at',
      'service_request_id',
      'status',
      'work_order_id',
      'work_order_version',
    ]);
    expect(row).toMatchObject({
      service_request_id: s.party.requestId,
      recorded_path: null,
      assignment_end_reason: 'REQUEST_CANCELLED',
      status: 'CLOSABLE',
    });
    expect(JSON.stringify(row)).not.toMatch(
      new RegExp(
        [s.party.technicianId, s.party.homeownerUserId, s.party.assignmentId, 'drain'].join('|'),
      ),
    );
    const outboxBefore = (await readOutboxEvents(db(), { aggregateId: s.workOrderId })).length;
    const closed = await close(s, { expectedVersion: row?.work_order_version });
    expect(closed.outcome).toBe('changed');
    expect((closed.data.work_order as { state: string }).state).toBe('CANCELLED');
    expect(await state(s)).toBe('CANCELLED');
    // section 9 names no event for a cancelled work order (OD-SVC-004-01)
    expect(await readOutboxEvents(db(), { aggregateId: s.workOrderId })).toHaveLength(outboxBefore);
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (r) => r.resource_id === s.workOrderId && r.action === 'work-order.ended-assignment.close',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      reason: 'TEST_REASON_A',
      before_summary: { state: 'CUSTOMER_REJECTED' },
      after_summary: {
        state: 'CANCELLED',
        reason_list_name: 'service.ended-assignment-close-reasons',
        reason_list_version: 1,
        assignment_end_reason: 'REQUEST_CANCELLED',
        rejection_path_choice_id: null,
      },
    });
    expect(mine(await listed(), [s])).toEqual([]);
  });

  test('a frozen RESUME (refused by the confirmation) is listed and closed; the path awaiting list no longer shows it', async () => {
    fresh();
    const s = await stranded('RESUME');
    expect(mine(await listed(), [s]).map((r) => [r.recorded_path, r.status])).toEqual([
      ['RESUME', 'CLOSABLE'],
    ]);
    const waiting = (await app.queries.listUnconfirmedRejectionPaths()).rejection_paths.filter(
      (r) => r.work_order_id === s.workOrderId,
    );
    expect(waiting.map((r) => r.liveness)).toEqual(['FROZEN_ASSIGNMENT_ENDED']);
    await close(s);
    expect(await state(s)).toBe('CANCELLED');
    const choiceId = (
      await app.queries.getRejectionPath({ kind: 'STAFF', userId: STAFF }, s.workOrderId)
    ).rejection_path?.id;
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).find(
      (r) => r.resource_id === s.workOrderId && r.action === 'work-order.ended-assignment.close',
    );
    expect(audit?.after_summary).toMatchObject({ rejection_path_choice_id: choiceId });
    expect(
      (await app.queries.listUnconfirmedRejectionPaths()).rejection_paths.filter(
        (r) => r.work_order_id === s.workOrderId,
      ),
    ).toEqual([]);
  });

  test('not stranded, not listed, refused with nothing written: a CANCEL awaiting its confirmation, a live assignment, another state', async () => {
    fresh();
    const cancel = await stranded('CANCEL');
    const live = await stranded(undefined, false);
    const working = await stage(party(), 'IN_PROGRESS');
    endAssignment(world, working.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
    expect(mine(await listed(), [cancel, live, working])).toEqual([]);
    for (const [s, code, precondition] of [
      [cancel, 'SERVICE_PRECONDITION_NOT_MET', 'REJECTION_PATH_AWAITING_CONFIRMATION'],
      [live, 'SERVICE_PRECONDITION_NOT_MET', 'ASSIGNMENT_NOT_ENDED'],
      [working, 'SERVICE_INVALID_STATE_TRANSITION', undefined],
    ] as const) {
      const before = await print(s);
      const refused = (await close(s).catch((error: unknown) => error)) as {
        code?: string;
        details?: Record<string, unknown>;
      };
      expect(refused.code).toBe(code);
      if (precondition !== undefined) expect(refused.details?.precondition).toBe(precondition);
      expect(await print(s)).toBe(before);
    }
    // the awaiting CANCEL is closed by its own confirmation, which needs no live assignment
    await inTx((tx) =>
      app.commands.confirmRejectionPath(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: cancel.workOrderId,
      }),
    );
    expect(await state(cancel)).toBe('CANCELLED');
  });

  test('independence of the job: the technician, the request creator and a same-contractor technician of EVERY status are refused like strangers, nothing written', async () => {
    fresh();
    const s = await stranded();
    // review MAJOR-1: Supply's working-rows read omits all but ACTIVE and SUSPENDED (the stub
    // filters as production does); the affiliation test must still see every one of these
    const colleagues = SUPPLY_STATUSES.map((status) => {
      const colleague = randomUUID();
      world.technicians.set(colleague, [
        { technicianId: randomUUID(), contractorId: s.party.contractorId, status },
      ]);
      return [status, colleague] as const;
    });
    const before = await print(
      s,
      colleagues.map(([, id]) => id),
    );
    for (const actor of [s.party.technicianUserId, s.party.homeownerUserId]) {
      expect(await codeOf(close(s, { actor: user(actor) })), actor).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
    }
    for (const [status, colleague] of colleagues) {
      expect(await codeOf(close(s, { actor: user(colleague) })), status).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
    }
    expect(
      await print(
        s,
        colleagues.map(([, id]) => id),
      ),
    ).toBe(before);
    // a technician of ANOTHER contractor is independent of this job
    const other = randomUUID();
    world.technicians.set(other, [
      { technicianId: randomUUID(), contractorId: randomUUID(), status: 'ACTIVE' },
    ]);
    await close(s, { actor: user(other) });
    expect(await state(s)).toBe('CANCELLED');
  });

  test('no reason list configured (production today): the list says so, every close is refused, nothing written; a code not on a list is refused the same way', async () => {
    fresh();
    const s = await stranded();
    world.closeReasons = null;
    expect((await page(app, STAFF)).reason_codes).toBeNull();
    expect(mine(await listed(), [s]).map((r) => r.status)).toEqual(['CLOSABLE']);
    const before = await print(s);
    expect(await codeOf(close(s))).toBe('SERVICE_CLOSE_REASONS_UNCONFIGURED');
    world.closeReasons = CLOSE_REASONS;
    expect(await codeOf(close(s, { reasonCode: 'TEST_REASON_Z' }))).toBe(
      'SERVICE_CLOSE_REASONS_UNCONFIGURED',
    );
    expect(await print(s)).toBe(before);
  });

  test('a replay of the operation answers the work order as it now is and writes nothing more; a stale version writes nothing', async () => {
    fresh();
    const s = await stranded();
    const view = await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, s.workOrderId);
    const stale = await print(s);
    expect(await codeOf(close(s, { expectedVersion: view.version + 1 }))).toBe('VERSION_CONFLICT');
    expect(await print(s)).toBe(stale);
    const operationId = op();
    const first = await close(s, { operationId });
    const after = await print(s);
    // the replay is answered before any port read: Supply and Fulfillment may be down
    world.failFulfillment = true;
    world.failTechnicians = true;
    try {
      const again = await close(s, { operationId });
      expect(again.outcome).toBe('unchanged');
      expect(again.data.work_order).toEqual(first.data.work_order);
    } finally {
      world.failFulfillment = false;
      world.failTechnicians = false;
    }
    expect(await print(s)).toBe(after);
  });

  test('a fact that cannot be read is UNKNOWN, never a guess; a technician row Supply does not know is UNKNOWN (nobody can be proved independent)', async () => {
    fresh();
    const s = await stranded();
    world.failFulfillment = true;
    try {
      expect(mine(await listed(), [s]).map((r) => [r.status, r.assignment_ended_at])).toEqual([
        ['UNKNOWN', null],
      ]);
    } finally {
      world.failFulfillment = false;
    }
    const rows = world.technicians.get(s.party.technicianUserId);
    world.technicians.delete(s.party.technicianUserId);
    try {
      expect(mine(await listed(), [s]).map((r) => r.status)).toEqual(['UNKNOWN']);
      expect(await codeOf(close(s))).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    } finally {
      if (rows !== undefined) world.technicians.set(s.party.technicianUserId, rows);
    }
  });

  test('each list read is audited with the viewer and the cursor', async () => {
    fresh();
    const viewer = op();
    const cursor = randomUUID();
    await page(app, viewer);
    await page(app, viewer, cursor);
    const rows = (await readAuditEvents(db(), { actorId: viewer })).filter(
      (r) => r.action === 'work-order.ended-assignment.list',
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => (r.after_summary as { after: unknown }).after)).toEqual([null, cursor]);
    expect(await codeOf(page(app, viewer, 'not-a-uuid'))).toBe('SERVICE_REQUEST_INVALID');
  });

  test('keyset on the entry into CUSTOMER_REJECTED: a row entering the state mid-walk is reached by the same walk and by the next poll; a cursor whose row was closed may end a walk early, and the next poll from the first page lists the rest; an unknown cursor is an empty page', async () => {
    fresh();
    const a = await stranded();
    const b = await stranded();
    const c = await stranded();
    const cursor = mine(await listed(), [a]).at(0)?.work_order_id;
    expect(cursor).toBe(a.workOrderId);
    expect(mine(await listed(cursor), [a, b, c]).map((r) => r.work_order_id)).toEqual([
      b.workOrderId,
      c.workOrderId,
    ]);
    // a work order rejected after the walk began sorts last: continuing the walk reaches it
    const d = await stranded();
    expect(mine(await listed(cursor), [a, b, c, d]).map((r) => r.work_order_id)).toEqual([
      b.workOrderId,
      c.workOrderId,
      d.workOrderId,
    ]);
    // the cursor's own row is closed: its entry time moved, so the walk after it can end early
    await close(a);
    expect(mine(await listed(cursor), [b, c, d])).toEqual([]);
    // the next poll starts from the first page (runbook) and lists every row still stranded
    expect(mine(await listed(), [a, b, c, d]).map((r) => r.work_order_id)).toEqual([
      b.workOrderId,
      c.workOrderId,
      d.workOrderId,
    ]);
    expect((await page(app, STAFF, randomUUID())).work_orders).toEqual([]);
  });

  test(`pages of at most ${String(LIST_LIMIT)}, oldest entry into the state first, a keyset cursor that reaches every candidate; each page is three statements and its audit row whatever its size`, async () => {
    fresh();
    const counter = { n: 0 };
    const counted = composeFor(counting(db(), counter), world, { outbox });
    const statements = async (after?: string) => {
      counter.n = 0;
      const got = await page(counted, STAFF, after);
      return { page: got, n: counter.n };
    };
    const staged: Staged[] = [await stranded()];
    // every CUSTOMER_REJECTED work order of the database is a candidate (shown or not)
    const candidates = async () =>
      Number(
        (
          await db().transaction((tx) =>
            tx.query<{ n: string }>(
              "SELECT count(*)::text AS n FROM service.work_orders WHERE state = 'CUSTOMER_REJECTED'",
            ),
          )
        ).rows[0]?.n,
      );
    const small = await statements();
    while ((await candidates()) <= LIST_LIMIT) {
      staged.push(await stranded(staged.length % 3 === 0 ? 'RESUME' : undefined));
    }
    const first = await statements();
    expect(first.page.next_after).not.toBeNull();
    // the candidates, their scope changes, their choices, then the audit row: none per row
    expect([small.n, first.n]).toEqual([4, 4]);
    const seen = await listed();
    expect(new Set(seen.map((r) => r.work_order_id)).size).toBe(seen.length);
    for (const s of staged) expect(seen.some((r) => r.work_order_id === s.workOrderId)).toBe(true);
    const order = mine(seen, staged).map((r) => r.work_order_id);
    expect(order).toEqual(staged.map((s) => s.workOrderId));
  }, 300_000);
});
