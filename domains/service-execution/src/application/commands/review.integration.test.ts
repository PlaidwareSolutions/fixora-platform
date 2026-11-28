import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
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
  TEST_PRICE,
} from './application.test-support.js';

/**
 * The rules the FIX-SVC-002 review round added (plan, review record): M1 the live assignment, M2 the
 * interim supersession predicate, M3 the path after a rejection, M5 the cited instruction of a
 * staff-recorded sign-off. Real PostgreSQL, repositories and audit; in-memory ports.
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

describe('FIX-SVC-002 review round: liveness, supersession, rejection path, instructed sign-off', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;
  const STAFF = op();
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(handle.db(), world);
  };
  const tech = (party: Party, workOrderId: string) => ({
    actor: user(party.technicianUserId),
    operationId: op(),
    workOrderId,
  });
  const create = (party: Party) =>
    inTx((tx) =>
      app.commands.createWorkOrder(tx, {
        actor: user(STAFF),
        operationId: op(),
        assignmentId: party.assignmentId,
      }),
    );
  const load = (id: string) => inTx((tx) => workOrderRepository.loadWorkOrder(tx, id));

  async function arrived(party: Party): Promise<string> {
    const id = (await create(party)).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, tech(party, id)));
    await inTx((tx) =>
      app.commands.confirmScope(tx, {
        ...tech(party, id),
        workDescription: 'Clear the drain.',
        price: TEST_PRICE,
      }),
    );
    return id;
  }

  async function rejected(party: Party): Promise<string> {
    const id = await arrived(party);
    await inTx((tx) => app.commands.startWork(tx, tech(party, id)));
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(tx, {
        ...tech(party, id),
        workDescription: 'Clear the drain and replace the trap.',
        price: TEST_PRICE,
      }),
    );
    const change = requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    await inTx((tx) =>
      app.commands.rejectScopeChange(tx, {
        actor: user(party.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      }),
    );
    return id;
  }

  describe('M1: nobody acts on a work order whose assignment Fulfillment has ended', () => {
    test('technician commands, uploads and reads are refused as a non-participant; the homeowner still reads', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await arrived(party);
      endAssignment(world, party.assignmentId);
      const refusals = [
        await codeOf(inTx((tx) => app.commands.startWork(tx, tech(party, id)))),
        await codeOf(
          inTx((tx) =>
            app.commands.recordTechnicianFinding(tx, {
              ...tech(party, id),
              description: 'Late note.',
              observedAt: new Date(),
            }),
          ),
        ),
        await codeOf(
          inTx((tx) =>
            app.commands.requestCompletionEvidenceUpload(tx, {
              ...tech(party, id),
              evidenceKind: 'AFTER',
              contentType: 'image/jpeg',
              sizeBytes: 10,
            }),
          ),
        ),
        await codeOf(
          app.queries.getWorkOrder({ kind: 'TECHNICIAN', userId: party.technicianUserId }, id),
        ),
      ];
      expect(refusals).toEqual(Array(4).fill('SERVICE_ACTOR_NOT_PERMITTED'));
      expect((await load(id))?.state).toBe('ARRIVED');
      const read = await app.queries.getWorkOrder(
        { kind: 'HOMEOWNER', userId: party.homeownerUserId },
        id,
      );
      expect(read.state).toBe('ARRIVED');
    });

    test('accept and confirm are refused once the assignment ended (a cancellation)', async () => {
      fresh();
      const party = seedAssignment(world);
      const id = (await create(party)).aggregateId;
      endAssignment(world, party.assignmentId);
      expect(await codeOf(inTx((tx) => app.commands.acceptWorkOrder(tx, tech(party, id))))).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
    });

    test('the homeowner cannot approve a change once the assignment ended', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await arrived(party);
      await inTx((tx) => app.commands.startWork(tx, tech(party, id)));
      const requested = await inTx((tx) =>
        app.commands.requestScopeChange(tx, {
          ...tech(party, id),
          workDescription: 'More.',
          price: TEST_PRICE,
        }),
      );
      const change = requested.data.scope_change as {
        id: string;
        version: number;
        proposed_scope_version_id: string;
      };
      endAssignment(world, party.assignmentId);
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.approveScopeChange(tx, {
              actor: user(party.homeownerUserId),
              operationId: op(),
              workOrderId: id,
              scopeChangeId: change.id,
              expectedChangeVersion: change.version,
              proposedScopeVersionId: change.proposed_scope_version_id,
            }),
          ),
        ),
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      expect((await load(id))?.state).toBe('SCOPE_CHANGE_PENDING');
    });

    test('after the takeover, the displaced technician racing StartWork against the new work order: StartWork never wins (five rounds)', async () => {
      for (let round = 0; round < 5; round += 1) {
        fresh();
        const first = seedAssignment(world, { appointmentState: 'ARRIVED' });
        const oldId = await arrived(first);
        endAssignment(world, first.assignmentId, new Date(Date.now() - 1000));
        const second = seedAssignment(world, { requestId: first.requestId });
        const [start, made] = await Promise.allSettled([
          inTx((tx) => app.commands.startWork(tx, tech(first, oldId))),
          create(second),
        ]);
        expect(start.status, `round ${String(round)}`).toBe('rejected');
        expect(made.status, `round ${String(round)}`).toBe('fulfilled');
        expect((await load(oldId))?.state).toBe('CANCELLED');
      }
    });
  });

  describe('M2: supersession only after a reassignment that followed the end', () => {
    test('an ended assignment and a live one made BEFORE the end supersede nothing', async () => {
      fresh();
      const first = seedAssignment(world);
      const oldId = (await create(first)).aggregateId;
      const second = seedAssignment(world, { requestId: first.requestId });
      // the second assignment was made before the first ended (not a reassignment after the end)
      const live = world.assignments.get(second.assignmentId);
      if (live === undefined) throw new Error('seed');
      world.assignments.set(second.assignmentId, {
        ...live,
        assignedAt: new Date(Date.now() - 60_000),
      });
      endAssignment(world, first.assignmentId);
      expect(await codeOf(create(second))).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');
      expect((await load(oldId))?.state).toBe('CREATED');
    });

    test('a closed request takes no work order', async () => {
      fresh();
      const party = seedAssignment(world);
      const fact = world.assignments.get(party.assignmentId);
      if (fact === undefined) throw new Error('seed');
      world.assignments.set(party.assignmentId, { ...fact, serviceRequestState: 'CANCELLED' });
      expect(await codeOf(create(party))).toBe('SERVICE_PRECONDITION_NOT_MET');
    });
  });

  describe('M3: after a rejection the technician records the path and a person confirms it', () => {
    test('RESUME: recorded once, confirmed by a person, work continues under the last authorised scope', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await rejected(party);
      // nothing to confirm yet
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.confirmRejectionPath(tx, {
              actor: user(STAFF),
              operationId: op(),
              workOrderId: id,
            }),
          ),
        ),
      ).toBe('SERVICE_PRECONDITION_NOT_MET');
      // only the technician records it
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordRejectionPathChoice(tx, {
              actor: user(party.homeownerUserId),
              operationId: op(),
              workOrderId: id,
              choice: 'RESUME',
            }),
          ),
        ),
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      const recorded = await inTx((tx) =>
        app.commands.recordRejectionPathChoice(tx, { ...tech(party, id), choice: 'RESUME' }),
      );
      expect(recorded.data.rejection_path).toMatchObject({ choice: 'RESUME', confirmed_at: null });
      expect(recorded.data.work_order).toMatchObject({ state: 'CUSTOMER_REJECTED' });
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordRejectionPathChoice(tx, { ...tech(party, id), choice: 'CANCEL' }),
          ),
        ),
      ).toBe('SERVICE_WRITE_CONFLICT');
      const view = await app.queries.getRejectionPath({ kind: 'STAFF', userId: STAFF }, id);
      expect(view.rejection_path).toMatchObject({ choice: 'RESUME' });
      const confirmed = await inTx((tx) =>
        app.commands.confirmRejectionPath(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: id,
        }),
      );
      expect(confirmed.data.work_order).toMatchObject({ state: 'IN_PROGRESS' });
      expect(confirmed.data.rejection_path).toMatchObject({ choice: 'RESUME' });
      expect(
        (await readAuditEvents(handle.db(), { actorId: STAFF })).filter(
          (row) => row.resource_id === id && row.action === 'work-order.rejection-path.confirm',
        ),
      ).toHaveLength(1);
      // the rejected proposal stays unauthorised: the current scope is still the first version
      const scope = await app.queries.getCurrentScope(
        { kind: 'HOMEOWNER', userId: party.homeownerUserId },
        id,
      );
      expect(scope.current?.version_number).toBe(1);
    });

    test('CANCEL: confirmed, the work order is CANCELLED; a RESUME needs the assignment live', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await rejected(party);
      await inTx((tx) =>
        app.commands.recordRejectionPathChoice(tx, { ...tech(party, id), choice: 'CANCEL' }),
      );
      const cancelled = await inTx((tx) =>
        app.commands.confirmRejectionPath(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: id,
        }),
      );
      expect(cancelled.data.work_order).toMatchObject({ state: 'CANCELLED' });

      const other = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const second = await rejected(other);
      await inTx((tx) =>
        app.commands.recordRejectionPathChoice(tx, { ...tech(other, second), choice: 'RESUME' }),
      );
      endAssignment(world, other.assignmentId);
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.confirmRejectionPath(tx, {
              actor: user(STAFF),
              operationId: op(),
              workOrderId: second,
            }),
          ),
        ),
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      expect((await load(second))?.state).toBe('CUSTOMER_REJECTED');
    });
  });

  describe('M5: a staff-recorded sign-off cites the instruction', () => {
    test('the reference is required, bounded and becomes the audit reason; the instant may not be in the future', async () => {
      fresh();
      world.policyValues = {
        minimumBeforeCount: 0,
        minimumAfterCount: 1,
        minimumScopeChangeCount: 0,
        minimumCompletionCount: 0,
      };
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const id = await arrived(party);
      await inTx((tx) => app.commands.startWork(tx, tech(party, id)));
      const asked = await inTx((tx) =>
        app.commands.requestCompletionEvidenceUpload(tx, {
          ...tech(party, id),
          evidenceKind: 'AFTER',
          contentType: 'image/jpeg',
          sizeBytes: 10,
        }),
      );
      const evidenceId = (asked.data.evidence as { id: string }).id;
      world.store.put(`work-orders/${id}/after/${evidenceId}`, {
        contentType: 'image/jpeg',
        sizeBytes: 10,
      });
      await inTx((tx) =>
        app.commands.attachCompletionEvidence(tx, { ...tech(party, id), evidenceId }),
      );
      await inTx((tx) => app.commands.completeWork(tx, tech(party, id)));
      const signoff = (extra: Record<string, unknown>) =>
        inTx((tx) =>
          app.commands.recordCustomerSignoff(tx, {
            actor: user(STAFF),
            operationId: op(),
            workOrderId: id,
            instructionReference: 'Homeowner emailed on 2026-11-24 asking to sign off.',
            instructionReceivedAt: new Date(),
            ...extra,
          }),
        );
      expect(await codeOf(signoff({ instructionReference: undefined }))).toBe(
        'SERVICE_REQUEST_INVALID',
      );
      expect(await codeOf(signoff({ instructionReference: '  ' }))).toBe('SERVICE_REQUEST_INVALID');
      expect(await codeOf(signoff({ instructionReference: 'x'.repeat(1001) }))).toBe(
        'SERVICE_REQUEST_INVALID',
      );
      expect(
        await codeOf(signoff({ instructionReceivedAt: new Date(Date.now() + 3_600_000) })),
      ).toBe('SERVICE_REQUEST_INVALID');
      await signoff({});
      const rows = (await readAuditEvents(handle.db(), { actorId: STAFF })).filter(
        (row) =>
          row.resource_id === id && row.action === 'work-order.signoff.recorded-for-homeowner',
      );
      expect(rows.map((row) => row.reason)).toEqual([
        'Homeowner emailed on 2026-11-24 asking to sign off.',
      ]);
    });
  });
});
