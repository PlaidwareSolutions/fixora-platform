import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { WorkOrder } from '../../domain/aggregates/model.js';
import { WORK_ORDER_STATES } from '../../domain/value-objects/vocabulary.js';
import { scopeChangeRepository } from '../../infrastructure/repositories/scope-change-repository.js';
import {
  createWorkOrder,
  createWorkOrderWithScope,
  later,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/service.test-support.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';
import { createServiceExecutionVisitWork } from './visit-work.js';

/**
 * G-FUL-002-1 step 1 against a real PostgreSQL: how far the work of a request is, for the staff who end
 * its visit. Only the states before `startWork` are "not started"; a cancelled work order says that its
 * stop was confirmed only when a person confirmed the technician's "cancel".
 */
describe('G-FUL-002-1: workOfRequests', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const read = () => createServiceExecutionVisitWork({ database: db() }).workOfRequests;
  const setState = (id: string, state: string) =>
    inTx((tx) => tx.query('UPDATE service.work_orders SET state = $2 WHERE id = $1', [id, state]));
  const workOf = async (order: WorkOrder) => (await read()([order.serviceRequestId]))[0]?.work;

  test('every state of the closed list: before the start, after it, and over', async () => {
    const answers: Record<string, string | undefined> = {};
    for (const state of WORK_ORDER_STATES) {
      const order = await inTx((tx) => createWorkOrder(tx));
      if (state !== 'CREATED') await setState(order.id, state);
      answers[state] = await workOf(order);
    }
    const all = (states: readonly string[], work: string) =>
      Object.fromEntries(states.map((state) => [state, work]));
    expect(answers).toEqual({
      ...all(['CREATED', 'ACCEPTED', 'TECH_REVIEW', 'SCOPE_CONFIRMED', 'SCHEDULED'], 'NOT_STARTED'),
      ...all(['EN_ROUTE', 'ARRIVED'], 'NOT_STARTED'),
      ...all(['IN_PROGRESS', 'SCOPE_CHANGE_PENDING', 'CUSTOMER_APPROVED'], 'STARTED'),
      CUSTOMER_REJECTED: 'STARTED',
      ...all(['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'], 'COMPLETED'),
      // cancelled before anything started: the stored fact says so
      CANCELLED: 'NOT_STARTED',
    });
  });

  test.each([
    ['CANCEL', true, 'STOP_CONFIRMED'],
    ['CANCEL', false, 'STARTED'],
    ['RESUME', true, 'STARTED'],
  ] as const)(
    'a cancelled work order with the choice %s, confirmed %s: %s',
    async (choice, confirmed, work) => {
      const order = await inTx(async (tx) => {
        const { workOrder, scope } = await createWorkOrderWithScope(tx);
        const next = await workOrderRepository.appendScopeVersion(
          tx,
          workOrder.id,
          workOrder.version,
          {
            basedOnScopeVersionId: scope.id,
            workDescription: 'Also replace the trap.',
            authoredByTechnicianId: workOrder.technicianId,
          },
        );
        const change = await scopeChangeRepository.createScopeChange(tx, {
          workOrderId: workOrder.id,
          baseScopeVersionId: scope.id,
          proposedScopeVersionId: next.scopeVersion.id,
          requestedByTechnicianId: workOrder.technicianId,
          requestedAt: later(20),
        });
        await tx.query(
          `INSERT INTO service.rejection_path_choices
             (work_order_id, scope_change_id, choice, chosen_by_technician_id, chosen_at, confirmed_by_user_id, confirmed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            workOrder.id,
            change.id,
            choice,
            workOrder.technicianId,
            later(30),
            confirmed ? newId() : null,
            confirmed ? later(40) : null,
          ],
        );
        return workOrder;
      });
      await setState(order.id, 'CUSTOMER_REJECTED');
      expect(await workOf(order)).toBe('STARTED');
      await setState(order.id, 'CANCELLED');
      expect(await workOf(order)).toBe(work);
    },
  );

  test('a cancelled work order whose start was never recorded stays unknown', async () => {
    const order = await inTx((tx) =>
      tx.query<{ service_request_id: string }>(
        `INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id, state)
         VALUES ($1, $2, $3, 'CANCELLED') RETURNING service_request_id`,
        [newId(), newId(), newId()],
      ),
    );
    const id = order.rows[0]?.service_request_id ?? '';
    expect((await read()([id]))[0]?.work).toBe('NOT_KNOWN');
  });

  test('one entry for each work order, by its assignment; a request without one has none', async () => {
    const one = await inTx((tx) => createWorkOrder(tx));
    const two = await inTx((tx) => createWorkOrder(tx));
    await setState(two.id, 'IN_PROGRESS');
    const answer = await read()([one.serviceRequestId, two.serviceRequestId, newId()]);
    expect([...answer].sort((x, y) => x.work.localeCompare(y.work))).toEqual([
      { assignmentId: one.assignmentId, work: 'NOT_STARTED', cancelled: false },
      { assignmentId: two.assignmentId, work: 'STARTED', cancelled: false },
    ]);
    expect(await read()([newId()])).toEqual([]);
    expect(await read()([])).toEqual([]);
  });

  test('a cancelled work order says so beside its word, from whatever state it was cancelled', async () => {
    for (const before of ['ACCEPTED', 'IN_PROGRESS', 'CUSTOMER_REJECTED']) {
      const order = await inTx((tx) => createWorkOrder(tx));
      await setState(order.id, before);
      const cancelled = async () => (await read()([order.serviceRequestId]))[0]?.cancelled;
      expect([before, await cancelled()]).toEqual([before, false]);
      await setState(order.id, 'CANCELLED');
      expect([before, await cancelled()]).toEqual([before, true]);
    }
  });

  test('a wrong id, more than 1,000 requests and a failed read reject: never "not started"', async () => {
    await expect(read()(['not-a-uuid'])).rejects.toThrow(TypeError);
    const many = Array.from({ length: 1001 }, () => newId());
    await expect(read()(many)).rejects.toThrow(TypeError);
    expect(await read()(many.slice(0, 1000))).toEqual([]);
    const broken = createServiceExecutionVisitWork({
      database: {
        ...db(),
        transaction: () => Promise.reject(new Error('pool exhausted')),
      } as never,
    });
    await expect(broken.workOfRequests([newId()])).rejects.toThrow('pool exhausted');
    expect(() => createServiceExecutionVisitWork({} as never)).toThrow(TypeError);
  });
});
