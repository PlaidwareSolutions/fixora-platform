import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import {
  SUPERSEDABLE_STATES,
  WORK_ORDER_TRANSITIONS,
} from '../../domain/state-machines/transitions.js';
import type { WorkOrderState } from '../../domain/value-objects/vocabulary.js';
import { createServiceExecutionFacade } from '../queries/facade.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';
import {
  type Party,
  type World,
  composeFor,
  endAssignment,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';
import { type Staged, stagesOf } from './proving.test-support.js';

/**
 * G-COM-004-1 step 1 (owner decision 2026-12-24): `WORK_ORDER_CANCELLED` on every path into
 * `CANCELLED`, against a real PostgreSQL and the REAL outbox over the registered contracts. The
 * cases are generated from the state table, so an arrow into `CANCELLED` that no path here drives
 * fails the suite.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const CANCELLED_TYPE = 'fixora.service_execution.work_order_cancelled';
const REASON = 'TEST_REASON_A';

type Path = 'CONFIRM' | 'SUPERSEDE' | 'STAFF_CLOSE';
const CAUSE_OF: Readonly<Record<Path, string>> = {
  CONFIRM: 'REJECTED_SCOPE_CHANGE',
  SUPERSEDE: 'SUPERSEDED',
  STAFF_CLOSE: 'ASSIGNMENT_ENDED',
};
/** The commands that take each operation of the table; the staff close takes all three. */
const PATHS_OF: Readonly<Record<string, readonly Path[]>> = {
  cancelAfterRejection: ['CONFIRM', 'STAFF_CLOSE'],
  supersedeWorkOrder: ['SUPERSEDE', 'STAFF_CLOSE'],
  cancelAfterAssignmentEnded: ['STAFF_CLOSE'],
};
const ARROWS = WORK_ORDER_TRANSITIONS.filter((t) => t.to === 'CANCELLED');
const CASES = ARROWS.flatMap(({ from, operation }) =>
  (PATHS_OF[operation] ?? []).map((path) => [path, from] as const),
);

describe('G-COM-004-1 step 1: a cancelled work order is announced once, on every path', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  const STAFF = op();
  let world: World;
  let app: ServiceApplication;
  beforeEach(() => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    world.closeReasons = { listName: 'test', listVersion: 'test-1', codes: [REASON] };
    app = composeFor(db(), world, { outbox });
  });
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });

  const cancelledEvents = async (workOrderId: string): Promise<readonly OutboxEventRow[]> =>
    (await readOutboxEvents(db(), { aggregateId: workOrderId })).filter(
      (row) => row.event_type === CANCELLED_TYPE,
    );
  const load = async (workOrderId: string) => {
    const found = await inTx((tx) => workOrderRepository.loadWorkOrder(tx, workOrderId));
    if (found === undefined) throw new Error('no such work order');
    return found;
  };

  /** A work order of a fresh party in `from`; a state no command rests in is saved directly. */
  async function inState(from: WorkOrderState): Promise<Staged> {
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    if (from === 'CUSTOMER_REJECTED') return stage(party, 'CUSTOMER_REJECTED');
    const staged = await stage(party, 'CREATED');
    if (from !== 'CREATED') {
      const { version } = await load(staged.workOrderId);
      await inTx((tx) =>
        workOrderRepository.saveWorkOrder(tx, { id: staged.workOrderId, state: from, version }),
      );
    }
    return staged;
  }

  /** Makes everything the path needs true, and returns the command, repeatable with one operation id. */
  async function ready(
    path: Path,
    s: Staged,
  ): Promise<(tx: Transaction, over?: ServiceApplication) => Promise<{ outcome: string }>> {
    const operationId = op();
    const input = { actor: user(STAFF), operationId, workOrderId: s.workOrderId };
    if (path === 'CONFIRM') {
      await inTx((tx) =>
        app.commands.recordRejectionPathChoice(
          tx,
          tech(s.party, s.workOrderId, { choice: 'CANCEL' }),
        ),
      );
      return (tx, over = app) => over.commands.confirmRejectionPath(tx, input);
    }
    if (path === 'STAFF_CLOSE') {
      endAssignment(world, s.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
      return (tx, over = app) =>
        over.commands.closeWorkOrderAfterAssignmentEnded(tx, { ...input, reasonCode: REASON });
    }
    endAssignment(world, s.party.assignmentId, new Date(), 'STAFF_TAKEOVER');
    const next: Party = seedAssignment(world, { requestId: s.party.requestId });
    const fact = world.assignments.get(next.assignmentId);
    if (fact === undefined) throw new Error('seed');
    world.assignments.set(next.assignmentId, {
      ...fact,
      assignedAt: new Date(Date.now() + 1000),
    });
    return (tx, over = app) =>
      over.commands.createWorkOrder(tx, {
        actor: user(STAFF),
        operationId,
        assignmentId: next.assignmentId,
      });
  }

  test('every arrow of the state table into CANCELLED is driven by a path here', () => {
    const driven = new Set(CASES.map(([, from]) => from));
    expect([...driven].sort()).toEqual([...new Set(ARROWS.map((t) => t.from))].sort());
    for (const { operation } of ARROWS) expect(PATHS_OF[operation], operation).toBeDefined();
    // 1 confirmation, 7 supersessions, 11 staff closes
    expect(CASES).toHaveLength(19);
  });

  test.each(CASES)(
    '%s from %s: one event with exactly the five fields, none twice on a replay',
    async (path, from) => {
      const s = await inState(from);
      const run = await ready(path, s);
      expect((await load(s.workOrderId)).state).toBe(from);
      expect(await cancelledEvents(s.workOrderId)).toEqual([]);

      await inTx((tx) => run(tx));
      const saved = await load(s.workOrderId);
      expect(saved.state).toBe('CANCELLED');
      // G-FUL-002-1 step 2: whether work had started is still known, and the facade answers it
      const start = SUPERSEDABLE_STATES.some((state) => state === from) ? 'NOT_STARTED' : 'STARTED';
      expect(saved.workStart).toBe(start);
      expect(
        await createServiceExecutionFacade({ database: db() }).getApprovedScopeVersion(
          s.workOrderId,
        ),
      ).toMatchObject({ workOrderState: 'CANCELLED', workStart: start });
      // and the homeowner's list says it, for whichever way the work order ended
      expect(
        (await app.queries.listWorkOrdersForHomeowner(s.party.requestId)).work_orders.find(
          (one) => one.id === s.workOrderId,
        ),
      ).toMatchObject({ state: 'CANCELLED', work_start: start });
      const events = await cancelledEvents(s.workOrderId);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event_version: 1,
        aggregate_type: 'WorkOrder',
        actor_type: 'user',
        actor_id: STAFF,
      });
      expect(events[0]?.payload_json).toEqual({
        work_order_id: s.workOrderId,
        service_request_id: s.party.requestId,
        state: 'CANCELLED',
        cause: CAUSE_OF[path],
        cancelled_at: saved.stateChangedAt.toISOString(),
      });
      // the staff reason and the people stay out of the event
      expect(JSON.stringify(events[0]?.payload_json)).not.toMatch(
        new RegExp([REASON, STAFF, s.party.technicianId, s.party.homeownerUserId].join('|')),
      );

      // the same operation again
      expect((await inTx((tx) => run(tx))).outcome).toBe('unchanged');
      expect(await cancelledEvents(s.workOrderId)).toHaveLength(1);
    },
  );

  test.each([
    ['CONFIRM', 'CUSTOMER_REJECTED'],
    ['SUPERSEDE', 'SCHEDULED'],
    ['STAFF_CLOSE', 'IN_PROGRESS'],
  ] as const)(
    '%s: a rollback after the append leaves no event, and a failing append leaves the state',
    async (path, from) => {
      const s = await inState(from);
      const run = await ready(path, s);
      const before = await load(s.workOrderId);
      await expect(
        inTx(async (tx) => {
          await run(tx);
          throw new Error('a later statement fails');
        }),
      ).rejects.toThrow('a later statement fails');
      const failing: Outbox = {
        ...outbox,
        append: () => Promise.reject(new Error('the outbox refused the event')),
      };
      const broken = composeFor(db(), world, { outbox: failing });
      await expect(inTx((tx) => run(tx, broken))).rejects.toThrow('the outbox refused the event');
      expect(await load(s.workOrderId)).toEqual(before);
      expect(await cancelledEvents(s.workOrderId)).toEqual([]);
      // and the path still works afterwards, once
      await inTx((tx) => run(tx));
      expect(await cancelledEvents(s.workOrderId)).toHaveLength(1);
    },
  );

  test('a refused cancellation announces nothing: no recorded path, a live assignment, a stale version, a completed job, an end that is no takeover', async () => {
    const close = (s: Staged, extra: Record<string, unknown> = {}) =>
      inTx((tx) =>
        app.commands.closeWorkOrderAfterAssignmentEnded(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: s.workOrderId,
          reasonCode: REASON,
          ...extra,
        }),
      );
    const rejected = await inState('CUSTOMER_REJECTED');
    await expect(
      inTx((tx) =>
        app.commands.confirmRejectionPath(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: rejected.workOrderId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'SERVICE_PRECONDITION_NOT_MET' });

    const live = await inState('IN_PROGRESS');
    await expect(close(live)).rejects.toMatchObject({ code: 'SERVICE_PRECONDITION_NOT_MET' });
    endAssignment(world, live.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
    await expect(close(live, { expectedVersion: 1 })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });

    const completed = await inState('COMPLETED');
    endAssignment(world, completed.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
    await expect(close(completed)).rejects.toMatchObject({
      code: 'SERVICE_INVALID_STATE_TRANSITION',
    });

    const notTakenOver = await inState('ACCEPTED');
    const supersede = await ready('SUPERSEDE', notTakenOver);
    endAssignment(world, notTakenOver.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
    await expect(inTx((tx) => supersede(tx))).rejects.toMatchObject({
      code: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
    });

    for (const s of [rejected, live, completed, notTakenOver]) {
      expect((await load(s.workOrderId)).state).not.toBe('CANCELLED');
      expect(await cancelledEvents(s.workOrderId)).toEqual([]);
    }
  });

  test('a confirmed RESUME is no cancellation, and two staff closes at once announce one', async () => {
    const resumed = await inState('CUSTOMER_REJECTED');
    await inTx((tx) =>
      app.commands.recordRejectionPathChoice(
        tx,
        tech(resumed.party, resumed.workOrderId, { choice: 'RESUME' }),
      ),
    );
    await inTx((tx) =>
      app.commands.confirmRejectionPath(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: resumed.workOrderId,
      }),
    );
    expect(await cancelledEvents(resumed.workOrderId)).toEqual([]);

    const s = await inState('IN_PROGRESS');
    const first = await ready('STAFF_CLOSE', s);
    const second = await ready('STAFF_CLOSE', s);
    const settled = await Promise.allSettled([inTx((tx) => first(tx)), inTx((tx) => second(tx))]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await cancelledEvents(s.workOrderId)).toHaveLength(1);
  });
});
