import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';
import {
  CONDITIONS,
  OUTCOME_CODES,
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
  TEST_PRICE,
} from './application.test-support.js';

/**
 * FIX-SVC-002 command and query integration on real PostgreSQL (plan section 8): every command of
 * specification section 7 through the composed application, the repositories and the audit table;
 * the ports are in-memory stand-ins.
 */

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-SVC-002: the commands and queries on real PostgreSQL', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  // a command runs in a request's unit of work: the audit row needs its correlation
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;

  const fresh = (options?: Parameters<typeof composeFor>[2]) => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world, options);
  };

  /** The person every staff call of the suite runs as, so the audit reader can find the rows. */
  const STAFF = op();
  /** The audit rows of one work order and action, read through the platform's test reader by actor. */
  const auditCount = async (
    workOrderId: string,
    action: string,
    actors: readonly string[] = [STAFF],
  ): Promise<number> => {
    const rows = (
      await Promise.all(actors.map((actorId) => readAuditEvents(db(), { actorId })))
    ).flat();
    return rows.filter(
      (row) =>
        row.resource_type === 'work_order' &&
        row.resource_id === workOrderId &&
        row.action === action,
    ).length;
  };

  const create = async (party: Party, staff = STAFF) =>
    inTx((tx) =>
      app.commands.createWorkOrder(tx, {
        actor: user(staff),
        operationId: op(),
        assignmentId: party.assignmentId,
      }),
    );

  // the extra fields are the command's own input: typed by the caller, unknown at the boundary
  const asTech = <E extends Record<string, unknown> = Record<string, never>>(
    party: Party,
    workOrderId: string,
    extra?: E,
  ) =>
    ({
      actor: user(party.technicianUserId),
      operationId: op(),
      workOrderId,
      ...(extra ?? {}),
    }) as {
      actor: ReturnType<typeof user>;
      operationId: string;
      workOrderId: string;
    } & E;

  /** Created, accepted, scope confirmed (visit caught up to ARRIVED), work started. */
  async function inProgress(party: Party): Promise<string> {
    const id = (await create(party)).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
    await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
      ),
    );
    await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
    return id;
  }

  async function pendingChange(party: Party, id: string) {
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, {
          workDescription: 'Clear the drain and replace the trap.',
          price: TEST_PRICE,
        }),
      ),
    );
    return requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
  }

  describe('CreateWorkOrder (D-3, D-4, D-6)', () => {
    test('creates the work order of a live assignment; a second call returns it unchanged', async () => {
      fresh();
      const party = seedAssignment(world);
      const first = await create(party);
      expect(first.outcome).toBe('created');
      expect(first.data.work_order).toMatchObject({
        service_request_id: party.requestId,
        state: 'CREATED',
        version: 1,
      });
      const again = await create(party);
      expect(again.outcome).toBe('unchanged');
      expect(again.aggregateId).toBe(first.aggregateId);
      expect(await auditCount(first.aggregateId, 'work-order.create')).toBe(1);
      expect(world.recorded.at(-1)?.records[0]).toMatchObject({ operation: 'createWorkOrder' });
    });

    test('an unknown assignment is 404, an ended one 409, an unreadable one 503; nothing is written', async () => {
      fresh();
      const party = seedAssignment(world);
      world.assignments.delete(party.assignmentId);
      expect(await codeOf(create(party))).toBe('SERVICE_ASSIGNMENT_NOT_FOUND');
      const ended = seedAssignment(world);
      const fact = world.assignments.get(ended.assignmentId);
      if (fact === undefined) throw new Error('seed');
      world.assignments.set(ended.assignmentId, {
        ...fact,
        endedAt: new Date(),
        endReason: 'STAFF_TAKEOVER',
      });
      expect(await codeOf(create(ended))).toBe('SERVICE_ASSIGNMENT_ENDED');
      const down = seedAssignment(world);
      world.failFulfillment = true;
      expect(await codeOf(create(down))).toBe('SERVICE_PORT_UNAVAILABLE');
      world.failFulfillment = false;
      const listed = await inTx((tx) =>
        workOrderRepository.listWorkOrdersForServiceRequest(tx, ended.requestId),
      );
      expect(listed).toEqual([]);
    });

    test('OD-SVC-003-01 option N: after Fulfillment ended the assignment and reassigned, the old work order (before IN_PROGRESS) is superseded and the new one created', async () => {
      fresh();
      const first = seedAssignment(world);
      const oldId = (await create(first)).aggregateId;
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(first, oldId)));
      // a second assignment while the first is live: refused, the first stays open
      const second = seedAssignment(world, { requestId: first.requestId });
      expect(await codeOf(create(second))).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');
      // the GAP-2 takeover ended the first assignment, then the request was reassigned (review M2:
      // the second assignment counts as the reassignment only when it was made after the end)
      const fact = world.assignments.get(first.assignmentId);
      const next = world.assignments.get(second.assignmentId);
      if (fact === undefined || next === undefined) throw new Error('seed');
      const endedAt = new Date();
      // FIX-FUL-008 D-11: an end that is not the takeover (a cancellation, an unrecorded end) never
      // supersedes, even when a later assignment exists: the new work order is refused
      world.assignments.set(second.assignmentId, {
        ...next,
        assignedAt: new Date(endedAt.getTime() + 1),
      });
      for (const endReason of ['REQUEST_CANCELLED', 'UNRECORDED']) {
        world.assignments.set(first.assignmentId, { ...fact, endedAt, endReason });
        expect(await codeOf(create(second)), endReason).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');
      }
      world.assignments.set(first.assignmentId, { ...fact, endedAt, endReason: 'STAFF_TAKEOVER' });
      const created = await create(second);
      expect(created.outcome).toBe('created');
      const all = await inTx((tx) =>
        workOrderRepository.listWorkOrdersForServiceRequest(tx, first.requestId),
      );
      expect(all.map((w) => [w.id === oldId, w.state])).toEqual([
        [true, 'CANCELLED'],
        [false, 'CREATED'],
      ]);
      expect(await auditCount(oldId, 'work-order.supersede')).toBe(1);
      const records = world.recorded.at(-1)?.records ?? [];
      expect(records.map((r) => r.operation)).toEqual(['supersedeWorkOrder', 'createWorkOrder']);
    });

    test('a work order IN_PROGRESS is never superseded: the new one is refused and the old one is unchanged', async () => {
      fresh();
      const first = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const oldId = await inProgress(first);
      const fact = world.assignments.get(first.assignmentId);
      if (fact === undefined) throw new Error('seed');
      world.assignments.set(first.assignmentId, {
        ...fact,
        endedAt: new Date(),
        endReason: 'STAFF_TAKEOVER',
      });
      const second = seedAssignment(world, { requestId: first.requestId });
      expect(await codeOf(create(second))).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');
      const old = await inTx((tx) => workOrderRepository.loadWorkOrder(tx, oldId));
      expect(old?.state).toBe('IN_PROGRESS');
    });
  });

  describe('the technician path: accept, finding, scope, visit catch-up, start, task, part', () => {
    test('accept runs beginTechnicianReview; confirm scope catches the visit up to the live appointment', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = (await create(party)).aggregateId;
      const accepted = await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      expect(accepted.data.work_order).toMatchObject({ state: 'TECH_REVIEW', version: 3 });
      expect(world.recorded.at(-1)?.records.map((r) => r.to)).toEqual(['ACCEPTED', 'TECH_REVIEW']);
      const finding = await inTx((tx) =>
        app.commands.recordTechnicianFinding(
          tx,
          asTech(party, id, { description: 'Blocked condensate line.', observedAt: new Date() }),
        ),
      );
      expect(finding.data.finding).toMatchObject({ source_type: 'TECHNICIAN_CONFIRMED' });
      const confirmed = await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, id, { workDescription: 'Clear the line.', price: TEST_PRICE }),
        ),
      );
      expect(confirmed.data.work_order).toMatchObject({ state: 'ARRIVED' });
      expect(world.recorded.at(-1)?.records.map((r) => r.operation)).toEqual([
        'confirmScope',
        'confirmScope',
        'recordVisitScheduled',
        'recordTechnicianEnRoute',
        'recordTechnicianArrived',
      ]);
      const started = await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
      expect(started.data.work_order).toMatchObject({ state: 'IN_PROGRESS' });
    });

    test('a visit that has not reached SCHEDULED leaves the work order at SCOPE_CONFIRMED; an unreadable fact refuses the confirmation', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'UNSCHEDULED' });
      const id = (await create(party)).aggregateId;
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      world.failFulfillment = true;
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.confirmScope(
              tx,
              asTech(party, id, { workDescription: 'x', price: TEST_PRICE }),
            ),
          ),
        ),
      ).toBe('SERVICE_PORT_UNAVAILABLE');
      world.failFulfillment = false;
      const confirmed = await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, id, { workDescription: 'Clear the line.', price: TEST_PRICE }),
        ),
      );
      expect(confirmed.data.work_order).toMatchObject({ state: 'SCOPE_CONFIRMED' });
    });

    test('tasks and parts only under the current authorised scope (invariant 3); a part task is optional', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const scope = await app.queries.getCurrentScope(
        { kind: 'TECHNICIAN', userId: party.technicianUserId },
        id,
      );
      const v1 = scope.current?.id;
      const task = await inTx((tx) =>
        app.commands.recordWorkTask(
          tx,
          asTech(party, id, {
            scopeVersionId: v1,
            description: 'Flushed.',
            completedAt: new Date(),
          }),
        ),
      );
      const taskId = (task.data.work_task as { id: string }).id;
      const part = await inTx((tx) =>
        app.commands.recordInstalledPart(
          tx,
          asTech(party, id, {
            description: 'P-trap',
            quantity: 1,
            installedAt: new Date(),
            workTaskId: taskId,
            serialNumber: 'SN-1',
          }),
        ),
      );
      expect(part.data.installed_part).toMatchObject({ work_task_id: taskId, quantity: 1 });
      const loose = await inTx((tx) =>
        app.commands.recordInstalledPart(
          tx,
          asTech(party, id, { description: 'Sealant', quantity: 1, installedAt: new Date() }),
        ),
      );
      expect(loose.data.installed_part).toMatchObject({ work_task_id: null });
      // a pending proposal stops all work (invariant 3)
      const change = await pendingChange(party, id);
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordWorkTask(
              tx,
              asTech(party, id, {
                scopeVersionId: change.proposed_scope_version_id,
                description: 'Replaced the trap.',
                completedAt: new Date(),
              }),
            ),
          ),
        ),
      ).toBe('SERVICE_WRITE_NOT_ALLOWED_IN_STATE');
      // a second request while one is pending (OD-W5-06)
      expect(await codeOf(pendingChange(party, id))).toBe('SERVICE_SCOPE_CHANGE_PENDING');
    });

    test('FIX-TECH-011 D-3: GetInstalledParts lists every part, superseded ones included, and states what RecordInstalledPart accepts now', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const tech = { kind: 'TECHNICIAN' as const, userId: party.technicianUserId };
      const staff = { kind: 'STAFF' as const, userId: STAFF };
      const id = (await create(party)).aggregateId;
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      // before work starts: nothing may be recorded, nothing is listed
      const early = await app.queries.getInstalledParts(tech, id);
      expect(early).toEqual({
        work_order_id: id,
        parts: [],
        work_order_version: (await app.queries.getWorkOrder(tech, id)).version,
        can_record_part: false,
        correctable_part_ids: [],
      });
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
        ),
      );
      await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
      const open = await app.queries.getInstalledParts(tech, id);
      expect(open).toMatchObject({ parts: [], can_record_part: true, correctable_part_ids: [] });
      const first = await inTx((tx) =>
        app.commands.recordInstalledPart(
          tx,
          asTech(party, id, { description: 'P-trap', quantity: 2, installedAt: new Date() }),
        ),
      );
      const a = first.data.installed_part as { id: string };
      const one = await app.queries.getInstalledParts(tech, id);
      expect(one.parts).toEqual([first.data.installed_part]);
      expect(one.correctable_part_ids).toEqual([a.id]);
      expect(one.work_order_version).toBe(first.data.work_order.version);
      // a correction is a new part naming the old one; the old one is listed unchanged
      const second = await inTx((tx) =>
        app.commands.recordInstalledPart(
          tx,
          asTech(party, id, {
            description: 'P-trap, 1.5 inch',
            quantity: 1,
            installedAt: new Date(),
            supersedesInstalledPartId: a.id,
          }),
        ),
      );
      const b = second.data.installed_part as { id: string };
      const two = await app.queries.getInstalledParts(tech, id);
      expect(two.parts).toEqual([first.data.installed_part, second.data.installed_part]);
      expect(two.correctable_part_ids).toEqual([b.id]);
      // the read offers exactly what the command accepts: the corrected part is refused again
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordInstalledPart(
              tx,
              asTech(party, id, {
                description: 'Again',
                quantity: 1,
                installedAt: new Date(),
                supersedesInstalledPartId: a.id,
              }),
            ),
          ),
        ),
      ).toBe('SERVICE_PRECONDITION_NOT_MET');
      // staff (no route reaches this query; the domain answers like the sibling reads): the parts, no offer
      expect(await app.queries.getInstalledParts(staff, id)).toMatchObject({
        parts: two.parts,
        can_record_part: false,
        correctable_part_ids: [],
      });
      // a pending change stops all work (invariant 3): listed, nothing offered
      await pendingChange(party, id);
      expect(await app.queries.getInstalledParts(tech, id)).toMatchObject({
        parts: two.parts,
        can_record_part: false,
        correctable_part_ids: [],
      });
    });

    test('FIX-TECH-022 D-3: GetWorkTasks lists every task and states what RecordWorkTask accepts now, under which version', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const tech = { kind: 'TECHNICIAN' as const, userId: party.technicianUserId };
      const staff = { kind: 'STAFF' as const, userId: STAFF };
      const household = { kind: 'HOMEOWNER' as const, userId: party.homeownerUserId };
      const id = (await create(party)).aggregateId;
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      // before work starts: nothing may be recorded, no version is named
      expect(await app.queries.getWorkTasks(tech, id)).toEqual({
        work_order_id: id,
        tasks: [],
        work_order_version: (await app.queries.getWorkOrder(tech, id)).version,
        can_record_task: false,
        scope_version_id: null,
      });
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
        ),
      );
      await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
      const open = await app.queries.getWorkTasks(tech, id);
      const current = await app.queries.getCurrentScope(tech, id);
      expect(open).toMatchObject({ tasks: [], can_record_task: true });
      // the version named is the one the command takes: recording under it is accepted
      expect(current.current).not.toBeNull();
      expect(open.scope_version_id).toBe(current.current?.id);
      const first = await inTx((tx) =>
        app.commands.recordWorkTask(
          tx,
          asTech(party, id, {
            scopeVersionId: open.scope_version_id,
            description: 'Cleared the trap.',
            completedAt: new Date(),
          }),
        ),
      );
      const one = await app.queries.getWorkTasks(tech, id);
      expect(one.tasks).toEqual([first.data.work_task]);
      expect(one.work_order_version).toBe(first.data.work_order.version);
      expect(one.scope_version_id).toBe(open.scope_version_id);
      // staff (no route reaches this query; the domain answers like the sibling reads): the tasks, no offer
      expect(await app.queries.getWorkTasks(staff, id)).toMatchObject({
        tasks: one.tasks,
        can_record_task: false,
        scope_version_id: null,
      });
      // a household viewer is refused as a non-participant (plan D-3)
      expect(await codeOf(app.queries.getWorkTasks(household, id))).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
      // a pending change stops all work (invariant 3): listed, nothing offered, no version named
      await pendingChange(party, id);
      expect(await app.queries.getWorkTasks(tech, id)).toMatchObject({
        tasks: one.tasks,
        can_record_task: false,
        scope_version_id: null,
      });
    });

    test('bad input is a 400 naming the field, never a 500 from the repository', async () => {
      fresh();
      const party = seedAssignment(world);
      const id = (await create(party)).aggregateId;
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordTechnicianFinding(
              tx,
              asTech(party, id, { description: '   ', observedAt: new Date() }),
            ),
          ),
        ),
      ).toBe('SERVICE_REQUEST_INVALID');
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.confirmScope(
              tx,
              asTech(party, id, { workDescription: 'x'.repeat(4001), price: TEST_PRICE }),
            ),
          ),
        ),
      ).toBe('SERVICE_REQUEST_INVALID');
    });
  });

  describe('the homeowner decision (OD-W5-05, invariant 4)', () => {
    test('the creator approves: the change and the work order move together and work resumes under the new scope', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const change = await pendingChange(party, id);
      const status = await app.queries.getCustomerApprovalStatus(
        { kind: 'HOMEOWNER', userId: party.homeownerUserId },
        id,
      );
      expect(status.pending).toMatchObject({
        scope_change_id: change.id,
        version: change.version,
        base_work_description: 'Clear the drain.',
        proposed_work_description: 'Clear the drain and replace the trap.',
      });
      const approved = await inTx((tx) =>
        app.commands.approveScopeChange(tx, {
          actor: user(party.homeownerUserId),
          operationId: op(),
          workOrderId: id,
          scopeChangeId: change.id,
          expectedChangeVersion: change.version,
          proposedScopeVersionId: change.proposed_scope_version_id,
        }),
      );
      expect(approved.data.work_order).toMatchObject({ state: 'IN_PROGRESS' });
      expect(approved.data.scope_change).toMatchObject({ status: 'APPROVED' });
      expect(world.recorded.at(-1)?.records.map((r) => `${r.aggregate}:${r.to}`)).toEqual([
        'WorkOrder:CUSTOMER_APPROVED',
        'ScopeChange:APPROVED',
        'WorkOrder:IN_PROGRESS',
      ]);
      const current = await app.queries.getCurrentScope(
        { kind: 'HOMEOWNER', userId: party.homeownerUserId },
        id,
      );
      expect(current.current?.id).toBe(change.proposed_scope_version_id);
      // work under the newly approved scope is now accepted (invariant 3)
      const task = await inTx((tx) =>
        app.commands.recordWorkTask(
          tx,
          asTech(party, id, {
            scopeVersionId: change.proposed_scope_version_id,
            description: 'Replaced the trap.',
            completedAt: new Date(),
          }),
        ),
      );
      expect(task.outcome).toBe('changed');
      expect(await auditCount(id, 'work-order.scope-change.approve', [party.homeownerUserId])).toBe(
        1,
      );
    });

    test('a stale change version or proposal is a conflict and writes nothing', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const change = await pendingChange(party, id);
      const decide = (extra: Record<string, unknown>) =>
        inTx((tx) =>
          app.commands.approveScopeChange(tx, {
            actor: user(party.homeownerUserId),
            operationId: op(),
            workOrderId: id,
            scopeChangeId: change.id,
            expectedChangeVersion: change.version,
            proposedScopeVersionId: change.proposed_scope_version_id,
            ...extra,
          }),
        );
      expect(await codeOf(decide({ expectedChangeVersion: change.version + 1 }))).toBe(
        'SERVICE_SCOPE_VERSION_STALE',
      );
      expect(await codeOf(decide({ proposedScopeVersionId: id }))).toBe(
        'SERVICE_SCOPE_VERSION_STALE',
      );
      const after = await app.queries.getCustomerApprovalStatus(
        { kind: 'HOMEOWNER', userId: party.homeownerUserId },
        id,
      );
      expect(after.work_order_state).toBe('SCOPE_CHANGE_PENDING');
      expect(after.pending?.version).toBe(change.version);
      expect(await auditCount(id, 'work-order.scope-change.approve', [party.homeownerUserId])).toBe(
        0,
      );
    });

    test('anyone but the creator gets the non-participant answer; a rejection waits in CUSTOMER_REJECTED', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const change = await pendingChange(party, id);
      const body = (actor: string) => ({
        actor: user(actor),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      });
      expect(await codeOf(inTx((tx) => app.commands.approveScopeChange(tx, body(op()))))).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
      expect(
        await codeOf(
          inTx((tx) => app.commands.approveScopeChange(tx, body(party.technicianUserId))),
        ),
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      const rejected = await inTx((tx) =>
        app.commands.rejectScopeChange(tx, body(party.homeownerUserId)),
      );
      expect(rejected.data.work_order).toMatchObject({ state: 'CUSTOMER_REJECTED' });
    });
  });

  describe('identity and idempotency', () => {
    test('another technician, a suspended assignee and an unknown work order answer alike (D-13, D-18)', async () => {
      fresh();
      const party = seedAssignment(world);
      const id = (await create(party)).aggregateId;
      const stranger = seedAssignment(world);
      const refusals = [
        await codeOf(inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(stranger, id)))),
        await codeOf(inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, op())))),
      ];
      world.technicians.set(party.technicianUserId, [
        { technicianId: party.technicianId, contractorId: party.contractorId, status: 'SUSPENDED' },
      ]);
      refusals.push(
        await codeOf(inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)))),
      );
      expect(refusals).toEqual(Array(3).fill('SERVICE_ACTOR_NOT_PERMITTED'));
      world.failTechnicians = true;
      expect(await codeOf(inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id))))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
    });

    test('the same operation id replays unchanged; for another command it is a mismatch; a stale expected version conflicts', async () => {
      fresh();
      const party = seedAssignment(world);
      const id = (await create(party)).aggregateId;
      const operationId = op();
      const first = await inTx((tx) =>
        app.commands.acceptWorkOrder(tx, { ...asTech(party, id), operationId }),
      );
      const replay = await inTx((tx) =>
        app.commands.acceptWorkOrder(tx, { ...asTech(party, id), operationId }),
      );
      expect(replay.outcome).toBe('unchanged');
      expect(replay.data.work_order).toEqual(first.data.work_order);
      expect(
        await codeOf(
          inTx((tx) => app.commands.startWork(tx, { ...asTech(party, id), operationId })),
        ),
      ).toBe('SERVICE_IDEMPOTENCY_MISMATCH');
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordTechnicianFinding(
              tx,
              asTech(party, id, {
                expectedVersion: 1,
                description: 'Late.',
                observedAt: new Date(),
              }),
            ),
          ),
        ),
      ).toBe('VERSION_CONFLICT');
    });
  });

  describe('evidence, completion, sign-off, outcome, closure', () => {
    test('FIX-TECH-010 D-3: GetCompletionEvidence states what the evidence commands accept now and the configured limits', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const tech = { kind: 'TECHNICIAN' as const, userId: party.technicianUserId };
      const staff = { kind: 'STAFF' as const, userId: STAFF };
      const id = (await create(party)).aggregateId;
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      const limits = {
        allowed_content_types: ['image/jpeg', 'image/png', 'image/heic'],
        max_size_bytes: 20_971_520,
      };
      // in the technician's review the state rule refuses a photo, and the read says so
      expect(await app.queries.getCompletionEvidence(tech, id)).toEqual({
        work_order_id: id,
        evidence: [],
        can_add_evidence: false,
        evidence_limits: limits,
        can_complete_work: false,
        work_order_version: expect.any(Number) as unknown,
        completion_check: { status: 'NOT_NOW', missing_kinds: [], required_evidence: [] },
      });
      const refused = () =>
        inTx((tx) =>
          app.commands.requestCompletionEvidenceUpload(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
            evidenceKind: 'BEFORE',
            contentType: 'image/jpeg',
            sizeBytes: 1000,
          }),
        );
      expect(await codeOf(refused())).toBe('SERVICE_WRITE_NOT_ALLOWED_IN_STATE');
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
        ),
      );
      await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
      // in progress: the read offers it and the command accepts it
      expect(await app.queries.getCompletionEvidence(tech, id)).toMatchObject({
        can_add_evidence: true,
        evidence_limits: limits,
      });
      const slot = await refused();
      const listed = await app.queries.getCompletionEvidence(tech, id);
      expect(listed.evidence).toEqual([slot.data.evidence]);
      expect(JSON.stringify(listed)).not.toMatch(/work-orders\/|memory-bucket|upload_url/);
      // staff never add evidence (prepareEvidence: the work order's own technician only)
      expect(await app.queries.getCompletionEvidence(staff, id)).toMatchObject({
        can_add_evidence: false,
        evidence_limits: limits,
      });
    });

    test('FIX-TECH-012 D-3: GetCompletionEvidence states what CompleteWork answers now, step by step, and records no decision', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const tech = { kind: 'TECHNICIAN' as const, userId: party.technicianUserId };
      const staff = { kind: 'STAFF' as const, userId: STAFF };
      const id = (await create(party)).aggregateId;
      const check = async () => {
        const read = await app.queries.getCompletionEvidence(tech, id);
        return { can: read.can_complete_work, ...read.completion_check };
      };
      const complete = () =>
        inTx((tx) =>
          app.commands.completeWork(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
          }),
        );
      // before work: the state rule refuses, the read says not now and asks no policy
      world.policyValues = CONDITIONS;
      expect(await check()).toEqual({
        can: false,
        status: 'NOT_NOW',
        missing_kinds: [],
        required_evidence: [],
      });
      expect(world.previews).toBe(0);
      expect(await codeOf(complete())).toBe('SERVICE_INVALID_STATE_TRANSITION');
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
        ),
      );
      await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
      // in progress, no active version: not configured, as the command answers
      world.policyValues = null;
      expect(await check()).toEqual({
        can: false,
        status: 'CONDITIONS_UNCONFIGURED',
        missing_kinds: [],
        required_evidence: [],
      });
      expect(await codeOf(complete())).toBe('SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED');
      // a version that requires nothing is not a list of conditions
      world.policyValues = { ...CONDITIONS, minimumAfterCount: 0 };
      expect((await check()).status).toBe('CONDITIONS_UNCONFIGURED');
      expect(await codeOf(complete())).toBe('SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED');
      // a version that needs one AFTER photo: short, with the minimum and the server's count
      world.policyValues = CONDITIONS;
      const decisionsBefore = world.decisions.length;
      expect(await check()).toEqual({
        can: false,
        status: 'CONDITIONS_NOT_MET',
        missing_kinds: ['AFTER'],
        required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 0 }],
      });
      // a read previews; it records no decision
      expect(world.decisions).toHaveLength(decisionsBefore);
      expect(world.previews).toBeGreaterThan(0);
      expect(await codeOf(complete())).toBe('SERVICE_COMPLETION_CONDITIONS_NOT_MET');
      // an open slot is not evidence: still short
      const slot = await inTx((tx) =>
        app.commands.requestCompletionEvidenceUpload(tx, {
          actor: user(party.technicianUserId),
          operationId: op(),
          workOrderId: id,
          evidenceKind: 'AFTER',
          contentType: 'image/jpeg',
          sizeBytes: 1000,
        }),
      );
      expect((await check()).status).toBe('CONDITIONS_NOT_MET');
      const evidenceId = (slot.data.evidence as { id: string }).id;
      world.store.put(world.store.issued().at(-1)?.key ?? '', {
        contentType: 'image/jpeg',
        sizeBytes: 1000,
      });
      await inTx((tx) =>
        app.commands.attachCompletionEvidence(tx, {
          actor: user(party.technicianUserId),
          operationId: op(),
          workOrderId: id,
          evidenceId,
        }),
      );
      // met: ready, and the command completes
      expect(await check()).toEqual({
        can: true,
        status: 'READY',
        missing_kinds: [],
        required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 1 }],
      });
      // staff never complete: not now, and no policy is asked for them
      const previews = world.previews;
      expect(await app.queries.getCompletionEvidence(staff, id)).toMatchObject({
        can_complete_work: false,
        work_order_version: expect.any(Number) as unknown,
        completion_check: { status: 'NOT_NOW', missing_kinds: [], required_evidence: [] },
      });
      expect(world.previews).toBe(previews);
      const done = await complete();
      expect(done.data.work_order).toMatchObject({ state: 'COMPLETED' });
      // completed: the state rule refuses again
      expect((await check()).status).toBe('NOT_NOW');
    });

    test('FIX-TECH-012 review m3: a policy allow whose decided minimums the evidence does not meet is CONDITIONS_NOT_MET by the domain rule, as the command answers', async () => {
      // a stand-in whose decision allows while the decided values ask for more than is held: the
      // domain rule (requireCompletionConditions) is the step that refuses, in the read and the command
      const allowAnswer = {
        policyName: 'service.completion-evidence',
        policyVersion: 'v1',
        outcome: 'allow' as const,
        reasonCodes: ['CONDITIONS_MET'],
      };
      fresh({
        policy: {
          evaluate: () => Promise.resolve({ ...allowAnswer, decisionId: op() }),
          preview: () => Promise.resolve(allowAnswer),
          valuesOf: () => Promise.resolve({ ...CONDITIONS, minimumAfterCount: 2 }),
        },
      });
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const read = await app.queries.getCompletionEvidence(
        { kind: 'TECHNICIAN', userId: party.technicianUserId },
        id,
      );
      expect([read.can_complete_work, read.completion_check]).toEqual([
        false,
        {
          status: 'CONDITIONS_NOT_MET',
          missing_kinds: ['AFTER'],
          required_evidence: [{ evidence_kind: 'AFTER', minimum: 2, verified_count: 0 }],
        },
      ]);
      try {
        await inTx((tx) =>
          app.commands.completeWork(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
          }),
        );
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({
          code: 'SERVICE_COMPLETION_CONDITIONS_NOT_MET',
          details: { missing_kinds: ['AFTER'] },
        });
      }
    });

    test('FIX-TECH-012 D-3: without a preview, or with a policy port that fails, the read states UNAVAILABLE, never READY', async () => {
      const failing = (preview: boolean, fails: boolean) => ({
        evaluate: () => Promise.reject(new Error('not used')),
        valuesOf: () => Promise.resolve({ ...CONDITIONS }),
        ...(preview
          ? {
              preview: () =>
                fails
                  ? Promise.reject(new Error('trust and risk down'))
                  : Promise.resolve({
                      policyName: 'service.another-policy',
                      policyVersion: 'v1',
                      outcome: 'allow' as const,
                      reasonCodes: ['CONDITIONS_MET'],
                    }),
            }
          : {}),
      });
      for (const [preview, fails] of [
        [false, false],
        [true, true],
        [true, false],
      ] as const) {
        fresh({ policy: failing(preview, fails) });
        const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
        const id = await inProgress(party);
        const read = await app.queries.getCompletionEvidence(
          { kind: 'TECHNICIAN', userId: party.technicianUserId },
          id,
        );
        expect([read.can_complete_work, read.completion_check.status]).toEqual([
          false,
          'UNAVAILABLE',
        ]);
      }
    });

    test('FIX-TECH-010 review m1: limits set but no object store: the read states no limits, as the command can issue no link', async () => {
      fresh({ store: false });
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const tech = { kind: 'TECHNICIAN' as const, userId: party.technicianUserId };
      expect(await app.queries.getCompletionEvidence(tech, id)).toEqual({
        work_order_id: id,
        evidence: [],
        can_add_evidence: true,
        evidence_limits: null,
        can_complete_work: false,
        work_order_version: expect.any(Number) as unknown,
        completion_check: {
          status: 'CONDITIONS_UNCONFIGURED',
          missing_kinds: [],
          required_evidence: [],
        },
      });
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.requestCompletionEvidenceUpload(tx, {
              actor: user(party.technicianUserId),
              operationId: op(),
              workOrderId: id,
              evidenceKind: 'BEFORE',
              contentType: 'image/jpeg',
              sizeBytes: 1000,
            }),
          ),
        ),
      ).toBe('SERVICE_STORAGE_UNAVAILABLE');
    });

    test('FIX-TECH-010 D-3: with no limits configured the read says so (null) and the command issues nothing', async () => {
      fresh({ limits: false });
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const tech = { kind: 'TECHNICIAN' as const, userId: party.technicianUserId };
      expect(await app.queries.getCompletionEvidence(tech, id)).toEqual({
        work_order_id: id,
        evidence: [],
        can_add_evidence: true,
        evidence_limits: null,
        can_complete_work: false,
        work_order_version: expect.any(Number) as unknown,
        completion_check: {
          status: 'CONDITIONS_UNCONFIGURED',
          missing_kinds: [],
          required_evidence: [],
        },
      });
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.requestCompletionEvidenceUpload(tx, {
              actor: user(party.technicianUserId),
              operationId: op(),
              workOrderId: id,
              evidenceKind: 'BEFORE',
              contentType: 'image/jpeg',
              sizeBytes: 1000,
            }),
          ),
        ),
      ).toBe('SERVICE_EVIDENCE_LIMITS_NOT_SET');
    });

    test('the decided limits gate the link; the server verifies the object before attaching; a new request abandons the unconfirmed one', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const ask = (extra: Record<string, unknown>) =>
        inTx((tx) =>
          app.commands.requestCompletionEvidenceUpload(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
            evidenceKind: 'AFTER',
            contentType: 'image/jpeg',
            sizeBytes: 1000,
            ...extra,
          }),
        );
      expect(await codeOf(ask({ contentType: 'video/mp4' }))).toBe(
        'SERVICE_EVIDENCE_LIMIT_EXCEEDED',
      );
      expect(await codeOf(ask({ sizeBytes: 20_971_521 }))).toBe('SERVICE_EVIDENCE_LIMIT_EXCEEDED');
      const first = await ask({});
      const firstEvidence = first.data.evidence as { id: string };
      expect(first.data.upload).toMatchObject({ method: 'PUT' });
      const second = await ask({ sizeBytes: 2000 });
      const evidence = second.data.evidence as { id: string };
      const list = await app.queries.getCompletionEvidence(
        { kind: 'TECHNICIAN', userId: party.technicianUserId },
        id,
      );
      expect(list.evidence.map((e) => [e.id, e.processing_status])).toEqual([
        [firstEvidence.id, 'REJECTED'],
        [evidence.id, 'PENDING_UPLOAD'],
      ]);
      expect(JSON.stringify(list)).not.toMatch(/work-orders\/|memory-bucket/);
      const attach = () =>
        inTx((tx) =>
          app.commands.attachCompletionEvidence(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
            evidenceId: evidence.id,
          }),
        );
      expect(await codeOf(attach())).toBe('SERVICE_EVIDENCE_NOT_UPLOADED');
      const key = world.store.issued().at(-1)?.key ?? '';
      expect(key).toBe(`work-orders/${id}/after/${evidence.id}`);
      world.store.put(key, { contentType: 'image/png', sizeBytes: 2000 });
      expect(await codeOf(attach())).toBe('SERVICE_EVIDENCE_MISMATCH');
      world.store.remove(key);
      world.store.put(key, { contentType: 'image/jpeg', sizeBytes: 2000 });
      const attached = await attach();
      expect(attached.data.evidence).toMatchObject({ processing_status: 'UPLOADED' });
      expect((await attach()).outcome).toBe('unchanged');

      // completion: no governed list refuses (OD-W5-08); a list met completes
      const complete = () =>
        inTx((tx) =>
          app.commands.completeWork(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
          }),
        );
      // review M4: no active version of service.completion-evidence: not configured, no decision
      expect(await codeOf(complete())).toBe('SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED');
      expect(world.decisions).toHaveLength(0);
      // a version that requires nothing is not a list of conditions
      world.policyValues = { ...CONDITIONS, minimumAfterCount: 0 };
      expect(await codeOf(complete())).toBe('SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED');
      world.policyValues = { ...CONDITIONS, minimumBeforeCount: 1 };
      try {
        await complete();
        expect.unreachable();
      } catch (error) {
        expect(error).toMatchObject({
          code: 'SERVICE_COMPLETION_CONDITIONS_NOT_MET',
          details: { missing_kinds: ['BEFORE'] },
        });
      }
      world.policyValues = CONDITIONS;
      const completed = await complete();
      expect(completed.data.work_order).toMatchObject({ state: 'COMPLETED' });
      // the decision that allowed it is stored with the completion (specification section 14)
      const stored = await inTx((tx) => workOrderRepository.loadTechnicianCompletion(tx, id));
      expect(stored?.policyDecisionId).toBe(world.decisions.at(-1)?.decisionId);
      expect(world.decisions.at(-1)).toMatchObject({
        outcome: 'allow',
        reasonCodes: ['CONDITIONS_MET'],
      });

      // sign-off by a person at the homeowner's instruction (OD-W5-09): review opened first
      const staff = op();
      const signed = await inTx((tx) =>
        app.commands.recordCustomerSignoff(tx, {
          actor: user(staff),
          operationId: op(),
          workOrderId: id,
          instructionReference: 'Homeowner asked by phone to sign off; call ref 123.',
          instructionReceivedAt: new Date(),
        }),
      );
      expect(signed.data.work_order).toMatchObject({ state: 'CUSTOMER_REVIEW' });
      const signoff = await inTx((tx) => workOrderRepository.loadCustomerSignoff(tx, id));
      expect(signoff).toMatchObject({
        signedOffByUserId: party.homeownerUserId,
        recordedByUserId: staff,
      });
      expect(await auditCount(id, 'work-order.signoff.recorded-for-homeowner', [staff])).toBe(1);

      // the outcome needs the governed list (OD-SVC-002-02)
      const outcome = () =>
        inTx((tx) =>
          app.commands.recordServiceOutcome(tx, {
            actor: user(staff),
            operationId: op(),
            workOrderId: id,
            outcomeCode: 'TEST_RESOLVED',
          }),
        );
      expect(await codeOf(outcome())).toBe('SERVICE_OUTCOME_CODES_UNCONFIGURED');
      world.outcomeCodes = OUTCOME_CODES;
      expect((await outcome()).data.outcome).toMatchObject({ outcome_code: 'TEST_RESOLVED' });
      const closed = await inTx((tx) =>
        app.commands.closeWorkOrder(tx, { actor: user(staff), operationId: op(), workOrderId: id }),
      );
      expect(closed.data.work_order).toMatchObject({ state: 'CLOSED' });
      const view = await app.queries.getServiceOutcome(
        { kind: 'HOMEOWNER', userId: party.homeownerUserId },
        id,
      );
      expect(view.outcome?.outcome_code).toBe('TEST_RESOLVED');
    });

    test('with no store or no limits, no link is issued (OD-SVC-001-01 placeholder)', async () => {
      fresh({ limits: false });
      let party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      let id = await inProgress(party);
      const ask = (p: Party, workOrderId: string) =>
        inTx((tx) =>
          app.commands.requestCompletionEvidenceUpload(tx, {
            actor: user(p.technicianUserId),
            operationId: op(),
            workOrderId,
            evidenceKind: 'BEFORE',
            contentType: 'image/jpeg',
            sizeBytes: 10,
          }),
        );
      expect(await codeOf(ask(party, id))).toBe('SERVICE_EVIDENCE_LIMITS_NOT_SET');
      fresh({ store: false });
      party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      id = await inProgress(party);
      expect(await codeOf(ask(party, id))).toBe('SERVICE_STORAGE_UNAVAILABLE');
      // review m3 (c): with neither, the stable configuration refusal comes first
      fresh({ store: false, limits: false });
      party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      id = await inProgress(party);
      expect(await codeOf(ask(party, id))).toBe('SERVICE_EVIDENCE_LIMITS_NOT_SET');
    });
  });

  describe('queries (section 8 and A-3)', () => {
    test('the homeowner reads no finding and no evidence; the lists return summaries', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await inProgress(party);
      const homeowner = { kind: 'HOMEOWNER' as const, userId: party.homeownerUserId };
      expect(await codeOf(app.queries.getTechnicianFindings(homeowner, id))).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
      expect(await codeOf(app.queries.getCompletionEvidence(homeowner, id))).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
      const history = await app.queries.getScopeHistory(homeowner, id);
      expect(history.versions).toHaveLength(1);
      const mine = await app.queries.listMyWorkOrders(party.technicianUserId, party.contractorId);
      expect(mine.work_orders.map((w) => w.id)).toEqual([id]);
      // review m2: the same user's rows in another contractor are not part of this list
      expect(
        (await app.queries.listMyWorkOrders(party.technicianUserId, op())).work_orders,
      ).toEqual([]);
      const ofRequest = await app.queries.listWorkOrdersForServiceRequest(party.requestId);
      expect(ofRequest.work_orders.map((w) => w.id)).toEqual([id]);
      expect(Object.keys(ofRequest.work_orders[0] ?? {}).sort()).toEqual([
        'id',
        'service_request_id',
        'state',
        'state_changed_at',
        'version',
      ]);
      // the homeowner's list says one thing more, and nothing else
      const [forThem] = (await app.queries.listWorkOrdersForHomeowner(party.requestId)).work_orders;
      expect(forThem).toEqual({ ...ofRequest.work_orders[0], work_start: 'STARTED' });
      expect(Object.keys(mine.work_orders[0] ?? {})).not.toContain('work_start');
      expect(await codeOf(app.queries.listWorkOrdersForHomeowner('no-uuid'))).toBe(
        'SERVICE_REQUEST_INVALID',
      );
      expect(await codeOf(app.queries.getWorkOrder({ kind: 'STAFF', userId: op() }, op()))).toBe(
        'SERVICE_WORK_ORDER_NOT_FOUND',
      );
    });
  });
});
