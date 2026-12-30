import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LIST_LIMIT, type ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  type Party,
  type World,
  composeFor,
  endAssignment,
  newWorld,
  op,
  seedAssignment,
  user,
  TEST_PRICE,
} from './application.test-support.js';
import { type Staged, codeOf, inTxOf, stagesOf } from './proving.test-support.js';

/**
 * G-TECH-009-1 (FIX-TECH-009 F8 and H-2; OD-W5-06 option A): the staff list of recorded rejection
 * paths awaiting a person's confirmation, over real PostgreSQL and the REAL commands. A path appears
 * once the technician records it and leaves when a person confirms it; a pending, approved or merely
 * rejected change never appears; oldest choice first; keyset pages across the bound; the cursor
 * survives the confirmation of its own row; liveness tells what the confirmation would do today;
 * the page is three statements whatever its size.
 */
type Row = Awaited<
  ReturnType<ServiceApplication['queries']['listUnconfirmedRejectionPaths']>
>['rejection_paths'][number];

/** A Database whose transactions count the statements sent through them (both are frozen: copies). */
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

describe('G-TECH-009-1: recorded rejection paths surface to the person who must confirm them', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  let world: World;
  let app: ServiceApplication;
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world);
  };
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });

  const party = (): Party => seedAssignment(world, { appointmentState: 'ARRIVED' });
  /** A work order of a fresh party, rejected, with the technician's recorded path. */
  const recorded = async (choice: 'RESUME' | 'CANCEL'): Promise<Staged> => {
    const s = await stage(party(), 'CUSTOMER_REJECTED');
    await inTx((tx) =>
      app.commands.recordRejectionPathChoice(tx, tech(s.party, s.workOrderId, { choice })),
    );
    return s;
  };
  const confirm = (s: Staged, by = STAFF, alsoDecidedBy?: readonly string[]) =>
    inTx((tx) =>
      app.commands.confirmRejectionPath(tx, {
        actor: user(by),
        operationId: op(),
        workOrderId: s.workOrderId,
        ...(alsoDecidedBy === undefined ? {} : { alsoDecidedBy }),
      }),
    );
  /** Every page, through the keyset cursor. */
  const listed = async (from?: string): Promise<Row[]> => {
    const rows: Row[] = [];
    let after = from;
    for (;;) {
      const page = await app.queries.listUnconfirmedRejectionPaths(after);
      rows.push(...page.rejection_paths);
      if (page.next_after === null) return rows;
      after = page.next_after;
    }
  };
  const mine = (rows: readonly Row[], staged: readonly Staged[]) =>
    rows.filter((r) => staged.some((s) => s.workOrderId === r.work_order_id));

  test('a path appears once recorded, with only what a person needs to act, oldest choice first; it leaves when a person confirms it (either path)', async () => {
    fresh();
    const a = await recorded('RESUME');
    const b = await recorded('CANCEL');
    const c = await recorded('RESUME');
    const rows = mine(await listed(), [a, b, c]);
    expect(rows.map((r) => [r.work_order_id, r.choice, r.liveness])).toEqual([
      [a.workOrderId, 'RESUME', 'AWAITING_PERSON'],
      [b.workOrderId, 'CANCEL', 'AWAITING_PERSON'],
      [c.workOrderId, 'RESUME', 'AWAITING_PERSON'],
    ]);
    for (const [row, s] of [
      [rows[0], a],
      [rows[1], b],
    ] as const) {
      expect(Object.keys(row ?? {}).sort()).toEqual([
        'choice',
        'chosen_at',
        'liveness',
        'scope_change_id',
        'service_request_id',
        'work_order_id',
        'work_order_version',
      ]);
      expect(row).toMatchObject({
        service_request_id: s.party.requestId,
        scope_change_id: s.change?.id,
      });
    }
    const times = rows.map((r) => r.chosen_at);
    expect([...times].sort()).toEqual(times);
    // the version is the one the confirmation compares
    const view = await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, a.workOrderId);
    expect(rows[0]?.work_order_version).toBe(view.version);
    expect(JSON.stringify(rows)).not.toMatch(
      new RegExp(
        [a.party.technicianId, a.party.homeownerUserId, a.party.assignmentId, 'drain'].join('|'),
      ),
    );
    // a person confirms a (RESUME -> IN_PROGRESS) and b (CANCEL -> CANCELLED): both leave the list
    const resumed = await inTx((tx) =>
      app.commands.confirmRejectionPath(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: a.workOrderId,
        expectedVersion: rows[0]?.work_order_version ?? 0,
      }),
    );
    expect((resumed.data.work_order as { state: string }).state).toBe('IN_PROGRESS');
    const cancelled = await confirm(b);
    expect((cancelled.data.work_order as { state: string }).state).toBe('CANCELLED');
    expect(mine(await listed(), [a, b, c]).map((r) => r.work_order_id)).toEqual([c.workOrderId]);
  });

  test('G-OPS-006-4: nobody with a tie to the job confirms a path, or proposed or approved that; another staff member does', async () => {
    fresh();
    const s = await recorded('CANCEL');
    const colleague = op();
    world.technicians.set(colleague, [
      { technicianId: op(), contractorId: s.party.contractorId, status: 'INACTIVE' },
    ]);
    const neighbour = op();
    world.propertyAccess.set(neighbour, [s.party.propertyId]);
    // the owner or office staff of the technician's company: a member without a technician row
    const office = op();
    world.memberships.set(office, [s.party.contractorId]);
    const tied = [s.party.technicianUserId, s.party.homeownerUserId, colleague, neighbour, office];
    for (const id of tied) {
      expect(await codeOf(confirm(s, id)), id).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      expect(await codeOf(confirm(s, STAFF, [op(), id])), id).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    }
    world.failPropertyAccess = true;
    try {
      expect(await codeOf(confirm(s))).toBe('SERVICE_PORT_UNAVAILABLE');
      // a known tie counts also when a fact about somebody else could not be read
      expect(await codeOf(confirm(s, STAFF, [s.party.homeownerUserId]))).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
      // and when another fact about the same person could not be read
      expect(await codeOf(confirm(s, office))).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    } finally {
      world.failPropertyAccess = false;
    }
    world.failMemberships = true;
    try {
      expect(await codeOf(confirm(s))).toBe('SERVICE_PORT_UNAVAILABLE');
      expect(await codeOf(confirm(s, neighbour))).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    } finally {
      world.failMemberships = false;
    }
    expect(mine(await listed(), [s])).toHaveLength(1);
    const done = await confirm(s, STAFF, [op(), op()]);
    expect((done.data.work_order as { state: string }).state).toBe('CANCELLED');
  });

  test('never listed: a pending change, an approved change, a rejection with no recorded path; a second rejection after a resume lists only its own path', async () => {
    fresh();
    const pending = await stage(party(), 'SCOPE_CHANGE_PENDING');
    const approved = await stage(party(), 'SCOPE_CHANGE_PENDING');
    await inTx((tx) =>
      app.commands.approveScopeChange(tx, {
        actor: user(approved.party.homeownerUserId),
        operationId: op(),
        workOrderId: approved.workOrderId,
        scopeChangeId: approved.change?.id,
        expectedChangeVersion: approved.change?.version,
        proposedScopeVersionId: approved.change?.proposed_scope_version_id,
      }),
    );
    const bare = await stage(party(), 'CUSTOMER_REJECTED');
    expect(mine(await listed(), [pending, approved, bare])).toEqual([]);

    // resumed, then a new change is rejected again: the new path is listed, never the confirmed one
    const again = await recorded('RESUME');
    await confirm(again);
    const next = await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        tech(again.party, again.workOrderId, {
          workDescription: 'Clear the drain, second try.',
          price: TEST_PRICE,
        }),
      ),
    );
    const change = next.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    await inTx((tx) =>
      app.commands.rejectScopeChange(tx, {
        actor: user(again.party.homeownerUserId),
        operationId: op(),
        workOrderId: again.workOrderId,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      }),
    );
    expect(mine(await listed(), [again])).toEqual([]);
    await inTx((tx) =>
      app.commands.recordRejectionPathChoice(
        tx,
        tech(again.party, again.workOrderId, { choice: 'CANCEL' }),
      ),
    );
    expect(mine(await listed(), [again]).map((r) => [r.scope_change_id, r.choice])).toEqual([
      [change.id, 'CANCEL'],
    ]);
  });

  test('liveness is what the confirmation would do today: a RESUME whose assignment ended is frozen (and refused), a CANCEL is not (and is accepted); an unreadable fact is UNKNOWN, never a guess', async () => {
    fresh();
    const resume = await recorded('RESUME');
    const cancel = await recorded('CANCEL');
    endAssignment(world, resume.party.assignmentId, new Date(), 'STAFF_TAKEOVER');
    endAssignment(world, cancel.party.assignmentId, new Date(), 'STAFF_TAKEOVER');
    const both = [resume, cancel];
    expect(mine(await listed(), both).map((r) => [r.choice, r.liveness])).toEqual([
      ['RESUME', 'FROZEN_ASSIGNMENT_ENDED'],
      ['CANCEL', 'AWAITING_PERSON'],
    ]);
    // the facts agree with the command: the frozen RESUME is refused and stays listed
    expect(await codeOf(confirm(resume))).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    world.failFulfillment = true;
    try {
      // a CANCEL reads no assignment; a RESUME cannot be told
      expect(mine(await listed(), both).map((r) => r.liveness)).toEqual([
        'UNKNOWN',
        'AWAITING_PERSON',
      ]);
    } finally {
      world.failFulfillment = false;
    }
    world.failTechnicians = true;
    try {
      expect(mine(await listed(), both).map((r) => r.liveness)).toEqual(['UNKNOWN', 'UNKNOWN']);
    } finally {
      world.failTechnicians = false;
    }
    // Supply does not know the technician row: nobody can be proved independent, nobody can confirm
    const rows = world.technicians.get(cancel.party.technicianUserId);
    world.technicians.delete(cancel.party.technicianUserId);
    try {
      expect(mine(await listed(), [cancel]).map((r) => r.liveness)).toEqual(['UNKNOWN']);
    } finally {
      if (rows !== undefined) world.technicians.set(cancel.party.technicianUserId, rows);
    }
    await confirm(cancel);
    expect(mine(await listed(), both).map((r) => r.work_order_id)).toEqual([resume.workOrderId]);
  });

  test('one rule for the list and the command: a choice confirmed out of band while the work order still waits (a state no command reaches) is neither listed nor confirmed again', async () => {
    fresh();
    const s = await recorded('CANCEL');
    expect(mine(await listed(), [s])).toHaveLength(1);
    // the confirmation is written once by the guard trigger's rule; the work order is left waiting
    // (its time comes from the choice itself: the clock of the database may be behind the one of the test)
    await db().transaction((tx) =>
      tx.query(
        "UPDATE service.rejection_path_choices SET confirmed_by_user_id = $2, confirmed_at = chosen_at + interval '1 second' WHERE work_order_id = $1",
        [s.workOrderId, randomUUID()],
      ),
    );
    expect(mine(await listed(), [s])).toEqual([]);
    const refused = await confirm(s).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'NO_REJECTION_PATH_CHOICE' },
    });
  });

  test('the cursor survives the confirmation of its own row; an unknown cursor is an empty page, a malformed one is refused', async () => {
    fresh();
    const a = await recorded('CANCEL');
    const b = await recorded('CANCEL');
    const c = await recorded('CANCEL');
    const cursor = mine(await listed(), [a]).at(0)?.scope_change_id;
    expect(cursor).toBe(a.change?.id);
    expect(mine(await listed(cursor), [a, b, c]).map((r) => r.work_order_id)).toEqual([
      b.workOrderId,
      c.workOrderId,
    ]);
    await confirm(a);
    expect(mine(await listed(cursor), [a, b, c]).map((r) => r.work_order_id)).toEqual([
      b.workOrderId,
      c.workOrderId,
    ]);
    expect((await app.queries.listUnconfirmedRejectionPaths(randomUUID())).rejection_paths).toEqual(
      [],
    );
    expect(await codeOf(app.queries.listUnconfirmedRejectionPaths('not-a-uuid'))).toBe(
      'SERVICE_REQUEST_INVALID',
    );
  });

  test(`pages of at most ${String(LIST_LIMIT)}, oldest first, with a keyset cursor that reaches every awaiting path; each page is three statements whatever its size`, async () => {
    fresh();
    const counter = { n: 0 };
    const counted = composeFor(counting(db(), counter), world);
    const statements = async (after?: string) => {
      counter.n = 0;
      const page = await counted.queries.listUnconfirmedRejectionPaths(after);
      return { page, n: counter.n };
    };
    const staged: Staged[] = [await recorded('CANCEL')];
    let total = (await listed()).length;
    const small = await statements();
    while (total <= LIST_LIMIT) {
      staged.push(await recorded(staged.length % 2 === 0 ? 'CANCEL' : 'RESUME'));
      total += 1;
    }
    const first = await statements();
    expect(first.page.rejection_paths).toHaveLength(LIST_LIMIT);
    expect(first.page.next_after).toBe(first.page.rejection_paths.at(-1)?.scope_change_id);
    // the candidates, their work orders, their scope changes: no statement per row
    expect([small.n, first.n]).toEqual([3, 3]);
    const second = await app.queries.listUnconfirmedRejectionPaths(
      first.page.next_after ?? undefined,
    );
    const seen = [...first.page.rejection_paths, ...second.rejection_paths];
    expect(new Set(seen.map((r) => r.scope_change_id)).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThanOrEqual(LIST_LIMIT + 1);
    const times = seen.map((r) => r.chosen_at);
    expect([...times].sort()).toEqual(times);
    for (const s of staged) expect(seen.some((r) => r.work_order_id === s.workOrderId)).toBe(true);
  }, 240_000);
});
